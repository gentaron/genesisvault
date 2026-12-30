import { beforeEach, describe, expect, it } from 'vitest';
import {
  type Facilitator,
  type Ledger,
  type LedgerRecord,
  paymentRequirements,
  processPayment,
} from '../api/_lib/x402';
import { TESTNET } from '../api/_lib/x402-networks';
import { withOrderId } from '../src/lib/web3/x402-client';

const NOW = 1_800_000_000_000;
const PAY_TO = `0x${'a'.repeat(40)}`;
const PAYER = `0x${'b'.repeat(40)}`;
const TX = `0x${'c'.repeat(64)}`;
const ORDER = 'pay_7d5d747be160e280504c099d984bcfe0';
const requirements = paymentRequirements('10000', PAY_TO);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64').toString('utf8'));

function memoryLedger(): Ledger & { records: Map<string, LedgerRecord> } {
  const records = new Map<string, LedgerRecord>();
  return {
    records,
    get: async (id) => records.get(id) ?? null,
    claim: async (id, record) => !records.has(id) && Boolean(records.set(id, record)),
    update: async (id, record) => void records.set(id, record),
    release: async (id) => void records.delete(id),
  };
}

/** 同じ人が署名し直した支払い。nonce が違うので、番号が無ければ別の支払いに見える */
const signed = (nonce: string, id: unknown = ORDER, from = PAYER) =>
  encode({
    x402Version: 2,
    accepted: requirements,
    payload: {
      signature: `0x${'1'.repeat(130)}`,
      authorization: {
        from,
        to: PAY_TO,
        value: '10000',
        validAfter: String(NOW / 1000 - 600),
        validBefore: String(NOW / 1000 + 60),
        nonce: `0x${nonce.repeat(64)}`,
      },
    },
    extensions: { 'payment-identifier': { info: { required: false, id } } },
  });

let ledger: ReturnType<typeof memoryLedger>;
let settles: number;
let valid: boolean;
let outcome: () => Awaited<ReturnType<Facilitator['settle']>>;

const run = (header?: string, now = NOW, url = 'https://example.test/api/x402/a') =>
  processPayment({
    header,
    productId: 'testnet-sample',
    resource: { url, description: 'sample' },
    options: [requirements],
    facilitator: {
      feePayer: async () => null,
      verify: async () => ({ isValid: valid, invalidReason: valid ? undefined : 'bad_signature' }),
      settle: async () => {
        settles += 1;
        return outcome();
      },
    },
    ledger,
    now: () => now,
    deliver: async () => 'goods',
  });

beforeEach(() => {
  ledger = memoryLedger();
  settles = 0;
  valid = true;
  outcome = () => ({ success: true, transaction: TX, network: TESTNET.network });
});

describe('注文の番号（payment-identifier）', () => {
  it('対応していることを提示し、買い手はそれに番号を付けて返せる', async () => {
    const header = (await run()).headers['PAYMENT-REQUIRED'];
    expect(decode(header).extensions['payment-identifier'].info).toEqual({ required: false });
    const echoed = withOrderId(header, ORDER).extensions?.['payment-identifier'];
    expect(echoed?.info).toEqual({ required: false, id: ORDER });
    expect(withOrderId(encode({ accepts: [] }), ORDER)).toEqual({});
    expect(header.length).toBeLessThan(8190);
  });

  it('同じ注文を署名し直しても、送金は1回で同じ品を渡す', async () => {
    expect((await run(signed('1'))).status).toBe(200);
    const again = await run(signed('2'));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ data: 'goods', receipt: { transaction: TX } });
    expect(settles).toBe(1);
  });

  it('署名が正しくない人には、番号を知っていても渡さない', async () => {
    await run(signed('1'));
    valid = false;
    expect((await run(signed('2'))).status).toBe(402);
  });

  it('同じ番号で払う人か買う物が違えば 409', async () => {
    await run(signed('1'));
    for (const result of [
      await run(signed('2', ORDER, `0x${'e'.repeat(40)}`)),
      await run(signed('3'), NOW, 'https://example.test/api/x402/b'),
    ]) {
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({ error: 'payment_identifier_conflict' });
    }
    expect(settles).toBe(1);
  });

  it('結果の分からない注文は、署名し直しても二度目の送金をしない', async () => {
    outcome = () => {
      throw new Error('timeout');
    };
    expect((await run(signed('1'))).status).toBe(503);
    expect((await run(signed('2'))).body).toMatchObject({ error: 'settlement_unconfirmed' });
    expect(settles).toBe(1);
  });

  it('同時に届いた同じ注文は、片方だけ送金する', async () => {
    const results = await Promise.all([run(signed('1')), run(signed('2'))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(settles).toBe(1);
  });

  it('送金されなかった注文は、同じ番号でやり直せる', async () => {
    const good = outcome;
    outcome = () => ({
      success: false,
      errorReason: 'insufficient_funds',
      transaction: '',
      network: TESTNET.network,
    });
    expect((await run(signed('1'))).status).toBe(402);
    expect(ledger.records.size).toBe(0);
    outcome = good;
    expect((await run(signed('2'))).status).toBe(200);
  });

  it('10分を過ぎた注文は渡し直さず、形の悪い番号は 400', async () => {
    await run(signed('1'));
    const late = signed('2');
    ledger.records.forEach((r) => {
      r.at -= 11 * 60_000;
    });
    expect((await run(late)).status).toBe(409);
    for (const bad of ['short', 'x'.repeat(129), 'has space in it 123', 7]) {
      expect((await run(signed('4', bad))).status).toBe(400);
    }
    expect(settles).toBe(1);
  });
});
