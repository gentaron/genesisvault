import { beforeEach, describe, expect, it } from 'vitest';
import {
  type Facilitator,
  type Ledger,
  type LedgerRecord,
  paymentRequirements,
  processPayment,
} from '../api/_lib/x402';
import { TESTNET } from '../api/_lib/x402-networks';

const NOW = 1_800_000_000_000;
const NOW_SEC = NOW / 1000;
const PAY_TO = `0x${'a'.repeat(40)}`;
const PAYER = `0x${'b'.repeat(40)}`;
const TX = `0x${'c'.repeat(64)}`;
const requirements = paymentRequirements('10000', PAY_TO);

class MemoryLedger implements Ledger {
  records = new Map<string, LedgerRecord>();
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async claim(id: string, record: LedgerRecord) {
    if (this.records.has(id)) return false;
    this.records.set(id, record);
    return true;
  }
  async update(id: string, record: LedgerRecord) {
    this.records.set(id, record);
  }
  async release(id: string) {
    this.records.delete(id);
  }
}

function payload() {
  return {
    x402Version: 2 as number,
    accepted: structuredClone(requirements),
    payload: {
      signature: `0x${'1'.repeat(130)}`,
      authorization: {
        from: PAYER,
        to: PAY_TO,
        value: '10000',
        validAfter: String(NOW_SEC - 600),
        validBefore: String(NOW_SEC + 60),
        nonce: `0x${'d'.repeat(64)}`,
      },
    },
  };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64').toString('utf8'));

let ledger: MemoryLedger;
let calls: string[];
let facilitator: Facilitator;

beforeEach(() => {
  ledger = new MemoryLedger();
  calls = [];
  facilitator = {
    feePayer: async () => null,
    async verify() {
      calls.push('verify');
      return { isValid: true, payer: PAYER };
    },
    async settle() {
      calls.push('settle');
      return { success: true, payer: PAYER, transaction: TX, network: TESTNET.network };
    },
  };
});

function run(
  header: string | undefined,
  overrides: Partial<Parameters<typeof processPayment>[0]> = {},
) {
  return processPayment({
    header,
    productId: 'testnet-sample',
    resource: { url: 'https://example.test/api/x402/testnet-sample', description: 'sample' },
    options: [requirements],
    facilitator,
    ledger,
    now: () => NOW,
    deliver: async () => {
      calls.push('deliver');
      return { hello: 'world' };
    },
    ...overrides,
  });
}

describe('402 の提示', () => {
  it('支払いが無ければ、x402 v2 の形で条件を返す', async () => {
    const result = await run(undefined);
    expect(result.status).toBe(402);
    const offer = decode(result.headers['PAYMENT-REQUIRED']);
    expect(offer).toMatchObject({
      x402Version: 2,
      resource: { url: 'https://example.test/api/x402/testnet-sample' },
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:84532',
          amount: '10000',
          asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
          payTo: PAY_TO,
        },
      ],
    });
    expect(calls).toEqual([]);
  });
});

describe('支払いの順番', () => {
  it('検証 → 商品の用意 → 決済 の順に進み、決済後に渡す', async () => {
    const result = await run(encode(payload()));
    expect(calls).toEqual(['verify', 'deliver', 'settle']);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ data: { hello: 'world' }, receipt: { transaction: TX } });
    expect(decode(result.headers['PAYMENT-RESPONSE'])).toMatchObject({
      success: true,
      transaction: TX,
      network: 'eip155:84532',
    });
  });

  it('商品を用意できなければ決済せず、台帳も空に戻す', async () => {
    const result = await run(encode(payload()), {
      deliver: async () => {
        throw new Error('broken');
      },
    });
    expect(result.status).toBe(500);
    expect(result.body).toMatchObject({ charged: false });
    expect(calls).toEqual(['verify']);
    expect(ledger.records.size).toBe(0);
  });

  it('検証で落ちたら渡さない', async () => {
    facilitator.verify = async () => ({ isValid: false, invalidReason: 'insufficient_funds' });
    const result = await run(encode(payload()));
    expect(result.status).toBe(402);
    expect(calls).toEqual([]);
  });

  it('検証サービスに届かなければ 503 で止め、請求しない', async () => {
    facilitator.verify = async () => {
      throw new Error('down');
    };
    const result = await run(encode(payload()));
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ charged: false });
  });
});

describe('条件の改ざん', () => {
  const cases: [string, (p: ReturnType<typeof payload>) => void][] = [
    ['金額を下げる', (p) => (p.accepted.amount = '1')],
    ['署名側の金額だけ下げる', (p) => (p.payload.authorization.value = '1')],
    ['受取先を変える', (p) => (p.payload.authorization.to = PAYER)],
    ['本番ネットワークにする', (p) => (p.accepted.network = 'eip155:8453' as never)],
    ['別のトークンにする', (p) => (p.accepted.asset = PAYER as never)],
    ['期限切れ', (p) => (p.payload.authorization.validBefore = String(NOW_SEC))],
    ['まだ有効でない', (p) => (p.payload.authorization.validAfter = String(NOW_SEC + 5))],
    ['期限が長すぎる', (p) => (p.payload.authorization.validBefore = String(NOW_SEC + 86400))],
    ['nonce の形が違う', (p) => (p.payload.authorization.nonce = '0x01')],
    ['旧バージョン', (p) => (p.x402Version = 1 as never)],
  ];
  it.each(cases)('%s → 外部に問い合わせる前に断る', async (_name, tamper) => {
    const value = payload();
    tamper(value);
    const result = await run(encode(value));
    expect(result.status).toBe(402);
    expect(calls).toEqual([]);
  });

  it.each([
    ['base64 でも JSON でもない', '%%%'],
    ['大きすぎる', 'A'.repeat(9000)],
  ])('%s → 400', async (_name, header) => {
    expect((await run(header)).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('二重払いと再送', () => {
  it('決済後に同じ支払いで取り直しても、二重に決済しない', async () => {
    const header = encode(payload());
    await run(header);
    const again = await run(header);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ receipt: { transaction: TX } });
    expect(calls.filter((c) => c === 'settle')).toHaveLength(1);
  });

  it('同じ支払いを別の商品に使い回せない', async () => {
    const header = encode(payload());
    await run(header);
    expect((await run(header, { productId: 'other' })).status).toBe(409);
  });

  it('取り直しの時間を過ぎたら渡さない（署名は公開台帳に載るため）', async () => {
    const header = encode(payload());
    await run(header);
    expect((await run(header, { now: () => NOW + 11 * 60_000 })).status).toBe(409);
  });

  it('同時に2回来ても、決済は1回だけ', async () => {
    const header = encode(payload());
    const results = await Promise.all([run(header), run(header)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(calls.filter((c) => c === 'settle')).toHaveLength(1);
  });
});

describe('決済の結果が分からないとき', () => {
  const unclear: [string, () => ReturnType<Facilitator['settle']>][] = [
    ['通信が切れた', async () => Promise.reject(new Error('timeout'))],
    [
      '確認待ち',
      async () => ({
        success: false,
        errorReason: 'settlement_pending',
        transaction: TX,
        network: TESTNET.network,
      }),
    ],
    ['別ネットワークの成功', async () => ({ success: true, transaction: TX, network: 'eip155:1' })],
    [
      '取引番号の無い成功',
      async () => ({ success: true, transaction: '', network: TESTNET.network }),
    ],
  ];
  it.each(unclear)('%s → 渡さず、再請求もせず、照合待ちにする', async (_name, settle) => {
    facilitator.settle = settle;
    const header = encode(payload());
    const result = await run(header);
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ charged: 'unknown', orderId: expect.any(String) });
    facilitator.settle = async () => {
      throw new Error('二度目の決済を呼んではいけない');
    };
    expect((await run(header)).body).toMatchObject({ charged: 'unknown' });
  });

  it('はっきり失敗したら、請求なしで払い直せる', async () => {
    facilitator.settle = async () => ({
      success: false,
      errorReason: 'invalid_transaction_state',
      transaction: '',
      network: TESTNET.network,
    });
    const result = await run(encode(payload()));
    expect(result.status).toBe(402);
    expect(ledger.records.size).toBe(0);
  });

  it('決済後に台帳へ書けなくても、払った人には渡す', async () => {
    ledger.update = async () => {
      throw new Error('kv down');
    };
    expect((await run(encode(payload()))).status).toBe(200);
  });
});

it('台帳に財布の住所を残さない', async () => {
  await run(encode(payload()));
  expect(JSON.stringify([...ledger.records])).not.toContain('b'.repeat(40));
});
