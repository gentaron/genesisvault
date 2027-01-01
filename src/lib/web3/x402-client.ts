/**
 * ブラウザから x402 で払うための、画面に依存しない部分。
 *
 * 扱うのは Base Sepolia の見本だけ。サーバーが別のネットワークやトークン、
 * 高い金額を求めてきたら、署名を求める前に止める。
 */

/** ブラウザが署名してよい、ただ1つの条件。サーバーの言い値を信じないための固定値 */
export const TESTNET_OFFER = {
  chainId: 84532,
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  maxAmount: '10000',
} as const;

export interface Offer {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface Wallet {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

const fromHeader = (value: string) =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0))));
const toHeader = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface Extension {
  info?: Record<string, unknown>;
  schema?: unknown;
}

/** 注文の番号を付ける。サーバーが対応を示していなければ何も付けない */
export function withOrderId(header: string, orderId: string) {
  const offered: Extension | undefined = fromHeader(header).extensions?.['payment-identifier'];
  if (!offered) return {};
  const info = { ...offered.info, id: orderId };
  return { extensions: { 'payment-identifier': { ...offered, info } } };
}

export function readOffer(header: string): Offer {
  const accepts: Offer[] = fromHeader(header).accepts ?? [];
  const offer = accepts.find((item) => item.network === TESTNET_OFFER.network);
  if (
    offer?.scheme !== 'exact' ||
    offer.network !== TESTNET_OFFER.network ||
    !same(offer.asset, TESTNET_OFFER.asset) ||
    BigInt(offer.amount) > BigInt(TESTNET_OFFER.maxAmount) ||
    !/^0x[0-9a-fA-F]{40}$/.test(offer.payTo)
  ) {
    throw new Error('unexpected_offer');
  }
  return offer;
}

export function typedData(offer: Offer, from: string, nowSeconds: number, nonce: string) {
  return {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    domain: {
      name: 'USDC',
      version: '2',
      chainId: TESTNET_OFFER.chainId,
      verifyingContract: offer.asset,
    },
    message: {
      from,
      to: offer.payTo,
      value: offer.amount,
      validAfter: String(nowSeconds - 600),
      validBefore: String(nowSeconds + offer.maxTimeoutSeconds),
      nonce,
    },
  };
}

async function useTestnet(wallet: Wallet): Promise<void> {
  const chainId = `0x${TESTNET_OFFER.chainId.toString(16)}`;
  try {
    await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (err) {
    // 4902 = 財布がこのネットワークを知らない。それ以外（拒否など）はそのまま伝える
    const known = err as { code?: number; data?: { originalError?: { code?: number } } };
    if (known.code !== 4902 && known.data?.originalError?.code !== 4902) throw err;
    await wallet.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: 'Base Sepolia',
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: ['https://sepolia.base.org'],
          blockExplorerUrls: ['https://sepolia.basescan.org'],
        },
      ],
    });
    await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  }
}

export interface Purchase {
  status: number;
  body: { data?: unknown; receipt?: { transaction: string; orderId: string }; error?: string };
}

export async function buy(
  url: string,
  wallet: Wallet,
  send: typeof fetch = (...args) => fetch(...args),
  /** 同じ注文のやり直しでは同じ番号を渡す。二重の支払いにならない */
  orderId = `pay_${crypto.randomUUID()}`,
): Promise<Purchase> {
  const first = await send(url);
  const header = first.headers.get('PAYMENT-REQUIRED');
  if (first.status !== 402 || !header) return { status: first.status, body: await first.json() };
  const offer = readOffer(header);

  const [from] = (await wallet.request({ method: 'eth_requestAccounts' })) as string[];
  await useTestnet(wallet);

  // 期限は60秒しかない。財布の準備に時間がかかっても切れないよう、署名の直前に作る
  const random = crypto.getRandomValues(new Uint8Array(32));
  const nonce = `0x${Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  const data = typedData(offer, from, Math.floor(Date.now() / 1000), nonce);
  const signature = await wallet.request({
    method: 'eth_signTypedData_v4',
    params: [from, JSON.stringify(data)],
  });
  const payment = toHeader({
    x402Version: 2,
    accepted: offer,
    payload: { signature, authorization: data.message },
    ...withOrderId(header, orderId),
  });
  const paid = await send(url, { headers: { 'PAYMENT-SIGNATURE': payment } });
  return { status: paid.status, body: await paid.json() };
}
