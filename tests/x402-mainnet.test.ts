import { type createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { recoverTypedDataAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cdpAuthorizer } from '../api/_lib/cdp-auth';
import { type Clearance, commerce, OPERATOR_CHECKS } from '../api/_lib/commerce';
import type { Ledger, LedgerRecord } from '../api/_lib/x402';
import { blobLedger, pruneLedger } from '../api/_lib/x402-blobs';
import { CDP, MAINNET, TESTNET, X402_ORG } from '../api/_lib/x402-networks';
import handler, { type Host } from '../api/x402/[product]';
import { buy, readOffer, type Wallet } from '../src/lib/web3/x402-client';

const PAY_TO = `0x${'a'.repeat(40)}`;
const TX = `0x${'c'.repeat(64)}`;
const buyer = privateKeyToAccount(`0x${'1'.repeat(64)}`);

function blobs() {
  const data = new Map<string, unknown>();
  const store = {
    get: async (key: string) => data.get(key) ?? null,
    setJSON: async (key: string, value: unknown, options?: { onlyIfNew?: boolean }) => {
      if (options?.onlyIfNew && data.has(key)) return { modified: false };
      data.set(key, value);
      return { modified: true };
    },
    delete: async (key: string) => void data.delete(key),
    list: async () => ({ blobs: [...data.keys()].map((key) => ({ key, etag: '' })) }),
  };
  return { data, store: store as unknown as Parameters<typeof blobLedger>[0] };
}

const ed = generateKeyPairSync('ed25519');
const jwk = ed.privateKey.export({ format: 'jwk' });
const edSecret = Buffer.concat([
  Buffer.from(String(jwk.d), 'base64url'),
  Buffer.from(String(jwk.x), 'base64url'),
]).toString('base64');

async function call(product: string, host: Host, extra: Record<string, string> = {}) {
  const headers = new Headers();
  let status = 200;
  const res = {
    setHeader: (k: string, v: string) => headers.set(k, v),
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (value: unknown) => Response.json(value, { status, headers }),
  };
  const req = { method: 'GET', query: { product }, headers: { host: 'x.test', ...extra } };
  return (await handler(req as never, res as never, host)) as unknown as Response;
}

beforeEach(() => {
  vi.stubEnv('X402_TESTNET_PAY_TO', PAY_TO);
  vi.stubEnv('X402_PAY_TO', PAY_TO);
  vi.stubEnv('CDP_API_KEY_ID', 'key-1');
  vi.stubEnv('CDP_API_KEY_SECRET', edSecret);
  vi.stubEnv('KV_REST_API_URL', '');
  vi.stubEnv('X402_MODE', 'mainnet');
});
const original = structuredClone(commerce);
afterEach(() => {
  Object.assign(commerce, structuredClone(original));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** 所有者がすべて確認し終えた、という架空の状態 */
function clearAll() {
  const ok: Clearance = {
    status: 'cleared',
    reviewer: 'owner',
    reviewedAt: '2026-01-01',
    expiresAt: '2099-01-01',
    evidence: ['fixture'],
    note: '',
  };
  for (const id of OPERATOR_CHECKS) commerce.operator[id] = ok;
  for (const product of commerce.products) {
    for (const id of Object.keys(product.checks)) product.checks[id] = ok;
  }
  commerce.salesRegions = ['JP'];
}

describe('本番の商品', () => {
  const host = (ledger: Ledger = blobLedger(blobs().store)): Host => ({
    ledger,
    country: 'JP',
    content: async () => ({ text: 'brief' }),
  });

  it('環境変数をすべて本番にしても、台帳の確認が無ければ売らない', async () => {
    expect((await call('research-brief', host())).status).toBe(451);
  });

  it('確認が揃えば、Base 本番の USDC を求める', async () => {
    clearAll();
    const reply = await call('research-brief', host());
    expect(reply.status).toBe(402);
    const offer = JSON.parse(
      Buffer.from(String(reply.headers.get('PAYMENT-REQUIRED')), 'base64').toString(),
    ).accepts[0];
    expect(offer).toMatchObject({
      network: MAINNET.network,
      asset: MAINNET.asset,
      amount: '2000000',
      payTo: PAY_TO,
      extra: { name: 'USD Coin', version: '2' },
    });
  });

  it.each<[string, () => Host, number]>([
    ['売り先でない国', () => ({ ...host(), country: 'US' }), 451],
    ['国が不明', () => ({ ...host(), country: undefined }), 451],
    ['中身が無い', () => ({ ...host(), content: async () => null }), 503],
    ['台帳が無い', () => ({ ...host(), ledger: undefined }), 503],
  ])('%sなら支払いを求めない', async (_name, build, status) => {
    clearAll();
    const reply = await call('research-brief', build());
    expect(reply.status).toBe(status);
    expect(reply.headers.get('PAYMENT-REQUIRED')).toBeNull();
  });

  it.each([
    ['テストのモード', 'X402_MODE', 'testnet'],
    ['受取先が無い', 'X402_PAY_TO', ''],
    ['受取先がゼロ', 'X402_PAY_TO', `0x${'0'.repeat(40)}`],
    ['決済代行の鍵が無い', 'CDP_API_KEY_SECRET', ''],
    ['決済代行の鍵が読めない', 'CDP_API_KEY_SECRET', 'broken'],
  ])('%sなら止まる', async (_name, key, value) => {
    clearAll();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv(key, value);
    expect((await call('research-brief', host())).status).toBe(503);
  });

  it('テストネットの支払いで、本番の商品は買えない', async () => {
    clearAll();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const now = Math.floor(Date.now() / 1000);
    const payment = {
      x402Version: 2,
      accepted: {
        scheme: 'exact',
        network: TESTNET.network,
        amount: '2000000',
        asset: MAINNET.asset,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
      },
      payload: {
        signature: '0x11',
        authorization: {
          from: buyer.address,
          to: PAY_TO,
          value: '2000000',
          validAfter: '0',
          validBefore: String(now + 60),
          nonce: `0x${'d'.repeat(64)}`,
        },
      },
    };
    const reply = await call('research-brief', host(), {
      'payment-signature': Buffer.from(JSON.stringify(payment)).toString('base64'),
    });
    expect(reply.status).toBe(402);
    expect(await reply.json()).toMatchObject({ error: 'accepted_mismatch', testnet: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('cdpAuthorizer', () => {
  it.each([
    ['Ed25519', edSecret, ed.publicKey, 'EdDSA'],
    (() => {
      const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const pem = ec.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
      return ['EC', pem.replaceAll('\n', '\\n'), ec.publicKey, 'ES256'];
    })(),
  ] as [
    string,
    string,
    ReturnType<typeof createPublicKey>,
    string,
  ][])('%s の鍵で、宛先を固定した短命のトークンを作る', (_name, secret, publicKey, alg) => {
    const env = { CDP_API_KEY_ID: 'key-1', CDP_API_KEY_SECRET: secret } as never;
    const token = cdpAuthorizer(env, () => 1_000_000)?.('POST', `${CDP}/verify`);
    const [head, body, signature] = String(token).replace('Bearer ', '').split('.');
    const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
    expect(read(head)).toMatchObject({ alg, kid: 'key-1', typ: 'JWT' });
    expect(read(body)).toEqual({
      sub: 'key-1',
      iss: 'cdp',
      uris: ['POST api.cdp.coinbase.com/platform/v2/x402/verify'],
      iat: 1000,
      nbf: 1000,
      exp: 1120,
    });
    const key = alg === 'EdDSA' ? publicKey : { key: publicKey, dsaEncoding: 'ieee-p1363' };
    const hash = alg === 'EdDSA' ? null : 'sha256';
    expect(
      verify(
        hash,
        Buffer.from(`${head}.${body}`),
        key as never,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });
});

describe('Blobs の台帳', () => {
  const record: LedgerRecord = {
    state: 'settled',
    productId: 'p',
    orderId: 'o',
    proof: 'x',
    at: 0,
  };

  it('同じ支払いは、先に取った1件だけが通る', async () => {
    const ledger = blobLedger(blobs().store);
    expect(await ledger.claim('1', record)).toBe(true);
    expect(await ledger.claim('1', record)).toBe(false);
    await ledger.release('1');
    expect(await ledger.get('1')).toBeNull();
  });

  it('30日を過ぎた記録だけを消す', async () => {
    const { data, store } = blobs();
    const now = 40 * 86_400_000;
    data.set('old', record);
    data.set('new', { ...record, at: now - 1000 });
    expect(await pruneLedger(store, now)).toBe(1);
    expect([...data.keys()]).toEqual(['new']);
  });
});

describe('ブラウザからの支払い', () => {
  const wallet: Wallet = {
    async request({ method, params }) {
      if (method === 'eth_requestAccounts') return [buyer.address];
      if (method !== 'eth_signTypedData_v4') return null;
      const { EIP712Domain: _, ...types } = JSON.parse(String(params?.[1])).types;
      return buyer.signTypedData({ ...JSON.parse(String(params?.[1])), types });
    },
  };

  it('402 → 署名 → 決済 → 受け取りが、実際の受け口とつながる', async () => {
    const { data, store } = blobs();
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push(url);
      const { paymentPayload: p } = JSON.parse(String(init.body));
      const a = p.payload.authorization;
      const signer = await recoverTypedDataAddress({
        domain: {
          name: 'USDC',
          version: '2',
          chainId: 84532,
          verifyingContract: TESTNET.asset as `0x${string}`,
        },
        types: {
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
        message: a,
        signature: p.payload.signature,
      });
      if (url.endsWith('/verify')) return Response.json({ isValid: signer === a.from });
      return Response.json({ success: true, transaction: TX, network: TESTNET.network });
    });
    const send = async (_url: unknown, init?: RequestInit) => {
      const extra = Object.fromEntries(new Headers(init?.headers));
      return call('testnet-sample', { ledger: blobLedger(store) }, extra);
    };
    const result = await buy('/api/x402/testnet-sample', wallet, send as typeof fetch);
    expect(result.status).toBe(200);
    expect(result.body.receipt?.transaction).toBe(TX);
    expect(sent).toEqual([`${X402_ORG}/verify`, `${X402_ORG}/settle`]);
    // 支払いの記録と、注文の番号の記録
    expect(data.size).toBe(2);
    expect(JSON.stringify([...data.values()]).toLowerCase()).not.toContain(
      buyer.address.toLowerCase(),
    );
  });

  it.each([
    ['本番のネットワーク', { network: MAINNET.network }],
    ['別のトークン', { asset: MAINNET.asset }],
    ['高い金額', { amount: '10001' }],
  ])('%sを求められたら、署名の前に止める', (_name, patch) => {
    const offer = {
      scheme: 'exact',
      network: TESTNET.network,
      amount: '10000',
      asset: TESTNET.asset,
      payTo: PAY_TO,
      maxTimeoutSeconds: 60,
      ...patch,
    };
    const header = Buffer.from(JSON.stringify({ accepts: [offer] })).toString('base64');
    expect(() => readOffer(header)).toThrow('unexpected_offer');
  });
});
