import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Facilitator,
  type Ledger,
  type LedgerRecord,
  paymentRequirements,
  processPayment,
} from '../api/_lib/x402';
import {
  isEvmAddress,
  isSolanaAddress,
  MAINNETS,
  SOLANA_PAY_TO,
  TESTNET,
  TESTNETS,
} from '../api/_lib/x402-networks';
import handler from '../api/x402/[product]';

const EVM = `0x${'a'.repeat(40)}`;
const SOL = SOLANA_PAY_TO;
const FEE_PAYER = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TX = '5'.repeat(88);
const DEVNET = TESTNETS[1];
const options = [
  paymentRequirements('10000', EVM, TESTNET),
  paymentRequirements('10000', SOL, DEVNET, FEE_PAYER),
];

/** 署名2つ（決済側はまだ空）と本文からなる、Solana の取引の形 */
const message = randomBytes(250);
const transaction = (body = message, empty = Buffer.alloc(64)) =>
  Buffer.concat([Buffer.from([2]), empty, Buffer.alloc(64, 7), body]).toString('base64');
const pay = (tx = transaction(), patch: object = {}) => ({
  x402Version: 2,
  accepted: { ...options[1], ...patch },
  payload: { transaction: tx },
});

let records: Map<string, LedgerRecord>;
let settled: number;
let seen: unknown;
beforeEach(() => {
  records = new Map();
  settled = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function run(payment: unknown, signature = TX) {
  const ledger: Ledger = {
    get: async (id) => records.get(id) ?? null,
    claim: async (id, record) => !records.has(id) && Boolean(records.set(id, record)),
    update: async (id, record) => void records.set(id, record),
    release: async (id) => void records.delete(id),
  };
  const facilitator: Facilitator = {
    feePayer: async () => FEE_PAYER,
    verify: async (_payment, requirements) => {
      seen = requirements;
      return { isValid: true };
    },
    settle: async () => {
      settled += 1;
      return { success: true, transaction: signature, network: DEVNET.network };
    },
  };
  return processPayment({
    header: Buffer.from(JSON.stringify(payment)).toString('base64'),
    productId: 'testnet-sample',
    resource: { url: 'https://x.test', description: '' },
    options,
    facilitator,
    ledger,
    now: Date.now,
    deliver: async () => 'data',
  });
}

describe('アドレスの形', () => {
  it('Solana と EVM を取り違えない', () => {
    expect(isSolanaAddress(SOL)).toBe(true);
    expect(isEvmAddress(SOL)).toBe(false);
    expect(isSolanaAddress(EVM)).toBe(false);
  });

  it.each([
    `${SOL}1`,
    SOL.replace('8', '0'),
    '1'.repeat(32),
    '',
  ])('壊れたアドレス %s を通さない', (value) => {
    expect(isSolanaAddress(value)).toBe(false);
  });

  it('一覧のトークンは、それぞれの系統の正しい形で、チェーンの重複が無い', () => {
    const all = [...TESTNETS, ...MAINNETS];
    for (const { family, asset } of all) {
      expect(family === 'evm' ? isEvmAddress(asset) : isSolanaAddress(asset)).toBe(true);
    }
    expect(new Set(all.map((item) => item.network)).size).toBe(all.length);
  });
});

describe('Solana の支払い', () => {
  it('決済して渡し、買い手が選んだ条件だけを決済代行へ送る', async () => {
    const result = await run(pay());
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ receipt: { transaction: TX, network: DEVNET.network } });
    expect(seen).toEqual(options[1]);
  });

  it('署名欄を書き換えた同じ取引で、2回買えない', async () => {
    expect((await run(pay())).status).toBe(200);
    const again = await run(pay(transaction(message, Buffer.alloc(64, 9))));
    expect(again.status).toBe(409);
    expect(settled).toBe(1);
    expect((await run(pay(transaction(randomBytes(250))))).status).toBe(200);
  });

  it.each([
    ['金額', { amount: '1' }],
    ['受取先', { payTo: FEE_PAYER }],
    ['大文字小文字だけ違う受取先', { payTo: SOL.toLowerCase() }],
    ['トークン', { asset: MAINNETS[1].asset }],
    ['本番のチェーン', { network: MAINNETS[1].network }],
    ['手数料を払う人が無い', { extra: {} }],
  ])('%s が条件と違えば、決済代行に送らない', async (_name, patch) => {
    const result = await run(pay(undefined, patch));
    expect(result.status).toBe(402);
    expect(result.body).toMatchObject({ error: 'accepted_mismatch' });
    expect(records.size).toBe(0);
  });

  it('EVM を選んで Solana の取引を付けても通らない', async () => {
    const result = await run({ ...pay(), accepted: options[0] });
    expect(result.body).toMatchObject({ error: 'invalid_payload' });
  });

  it('取引番号の形が違えば、支払い済みとも未払いとも決めつけない', async () => {
    const result = await run(pay(), `0x${'c'.repeat(64)}`);
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ charged: 'unknown' });
  });
});

describe('受け口が見せるチェーン', () => {
  async function accepts(supported: () => Response, address = SOL) {
    vi.stubEnv('X402_MODE', 'testnet');
    vi.stubEnv('X402_SOLANA_PAY_TO', address);
    vi.stubEnv('KV_REST_API_URL', 'https://kv.test');
    vi.stubEnv('KV_REST_API_TOKEN', 'fixture');
    vi.stubGlobal('fetch', async () => supported());
    let header = '';
    const res = {
      setHeader: (name: string, value: string) => {
        if (name === 'PAYMENT-REQUIRED') header = value;
      },
      status: () => res,
      json: () => res,
    };
    const req = { method: 'GET', query: { product: 'testnet-sample' }, headers: { host: 'x' } };
    await handler(req as never, res as never);
    if (!header) return null;
    return JSON.parse(Buffer.from(header, 'base64').toString()).accepts;
  }
  const kinds = [
    { x402Version: 2, scheme: 'exact', network: DEVNET.network, extra: { feePayer: FEE_PAYER } },
  ];

  it('両方のアドレスがあれば、両方のチェーンを見せる', async () => {
    vi.stubEnv('X402_TESTNET_PAY_TO', EVM);
    expect(await accepts(() => Response.json({ kinds }))).toEqual(options);
  });

  it('形は正しくても、登録した受取先と1文字でも違えば Solana を見せない', async () => {
    vi.stubEnv('X402_TESTNET_PAY_TO', EVM);
    const missing = SOL.slice(0, -1);
    expect(isSolanaAddress(missing)).toBe(true);
    expect(await accepts(() => Response.json({ kinds }), missing)).toEqual([options[0]]);
  });

  it('Solana の準備が取れなければ、Base だけで続ける', async () => {
    vi.stubEnv('X402_TESTNET_PAY_TO', EVM);
    expect(await accepts(() => new Response('', { status: 500 }))).toEqual([options[0]]);
  });

  it('Solana のアドレスだけでも動く。準備も取れなければ条件を見せない', async () => {
    vi.stubEnv('X402_TESTNET_PAY_TO', '');
    expect(await accepts(() => Response.json({ kinds }))).toEqual([options[1]]);
    expect(await accepts(() => Response.json({ kinds: [] }))).toBeNull();
  });
});
