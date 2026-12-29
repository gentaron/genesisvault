import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOWED_WALLET, buildUnlockCookie } from '../api/_lib/paywall';
import { httpFacilitator, paymentRequirements, redisLedger, TESTNET } from '../api/_lib/x402';
import handler from '../api/x402/[product]';
import { handler as netlify } from '../netlify/functions/reader';

const PAY_TO = `0x${'a'.repeat(40)}`;

beforeEach(() => {
  vi.stubEnv('X402_MODE', 'testnet');
  vi.stubEnv('X402_TESTNET_PAY_TO', PAY_TO);
  vi.stubEnv('KV_REST_API_URL', 'https://kv.test');
  vi.stubEnv('KV_REST_API_TOKEN', 'fixture');
  vi.stubEnv('PAYWALL_SECRET', 'fixture-only');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function call(product: string, method = 'GET', extra: Record<string, string> = {}) {
  const out = { status: 200, headers: {} as Record<string, string>, body: undefined as unknown };
  const res = {
    setHeader: (k: string, v: string) => {
      out.headers[k] = v;
    },
    status: (code: number) => {
      out.status = code;
      return res;
    },
    json: (value: unknown) => {
      out.body = value;
      return res;
    },
  };
  const req = { method, query: { product }, headers: { host: 'example.test', ...extra } };
  await handler(req as never, res as never);
  return out;
}

describe('/api/x402/[product]', () => {
  it('見本は 402 で条件を返し、応答をキャッシュさせない', async () => {
    const out = await call('testnet-sample');
    expect(out.status).toBe(402);
    expect(out.headers['PAYMENT-REQUIRED']).toBeTruthy();
    expect(out.headers['Cache-Control']).toContain('no-store');
  });

  it('販売商品は 451 と、足りない確認の一覧を返す', async () => {
    const out = await call('research-brief');
    expect(out.status).toBe(451);
    expect(out.body).toMatchObject({
      blockers: expect.arrayContaining(['operator:work_authorization', 'mainnet_not_implemented']),
    });
  });

  it('catalog は全商品の状態を見せる', async () => {
    const out = await call('catalog');
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      network: 'eip155:84532',
      products: expect.arrayContaining([
        expect.objectContaining({ id: 'testnet-sample', available: true }),
        expect.objectContaining({ id: 'research-brief', available: false }),
      ]),
    });
  });

  it('知らない商品は 404、GET 以外は 405', async () => {
    expect((await call('nope')).status).toBe(404);
    expect((await call('testnet-sample', 'POST')).status).toBe(405);
  });

  it.each([
    ['停止中', 'X402_MODE', ''],
    ['本番モードを指定', 'X402_MODE', 'mainnet'],
    ['受取先が無い', 'X402_TESTNET_PAY_TO', ''],
    ['受取先の形が違う', 'X402_TESTNET_PAY_TO', '0x1'],
    ['台帳が無い', 'KV_REST_API_URL', ''],
  ])('%s なら 503 で止まる', async (_name, key, value) => {
    vi.stubEnv(key, value);
    const out = await call('testnet-sample');
    expect(out.status).toBe(503);
    expect(out.headers['PAYMENT-REQUIRED']).toBeUndefined();
  });

  it('Netlify からも同じ受け口に届く', async () => {
    const out = (await netlify({
      httpMethod: 'GET',
      headers: { host: 'example.test' },
      queryStringParameters: { product: 'testnet-sample' },
    })) as unknown as { statusCode: number; headers: Record<string, string> };
    expect(out.statusCode).toBe(402);
    expect(out.headers['payment-required']).toBeTruthy();
  });
});

describe('オーナーの利用', () => {
  const token = 'o'.repeat(48);
  const bearer = (value: string) => ({ authorization: `Bearer ${value}` });
  const cookie = (wallet: string) => ({ cookie: buildUnlockCookie(wallet).split(';')[0] });

  beforeEach(() => vi.stubEnv('OWNER_ACCESS_TOKEN', token));

  it.each([
    ['トークン', () => bearer(token)],
    ['オーナーの財布で署名した後の Cookie', () => cookie(ALLOWED_WALLET)],
  ])('%sがあれば、支払いなしで受け取れる', async (_name, headers) => {
    const out = await call('testnet-sample', 'GET', headers());
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ data: { sequence: expect.any(Array) }, access: 'owner' });
  });

  it('決済が止まっていても、オーナーは使える', async () => {
    vi.stubEnv('X402_MODE', '');
    vi.stubEnv('KV_REST_API_URL', '');
    expect((await call('testnet-sample', 'GET', bearer(token))).status).toBe(200);
  });

  it.each([
    ['違うトークン', () => bearer('x'.repeat(48))],
    ['空のトークン', () => bearer('')],
    ['ほかの購入者の Cookie', () => cookie(`0x${'1'.repeat(40)}`)],
    ['改ざんした Cookie', () => ({ cookie: `gv_unlock=${ALLOWED_WALLET}.9999999999999.bad` })],
  ])('%sでは素通りできない', async (_name, headers) => {
    expect((await call('testnet-sample', 'GET', headers())).status).toBe(402);
  });

  it.each([
    ['未設定', ''],
    ['短すぎる', 'short'],
  ])('サーバー側のトークンが%sなら、誰も通さない', async (_n, value) => {
    vi.stubEnv('OWNER_ACCESS_TOKEN', value);
    expect((await call('testnet-sample', 'GET', bearer(value))).status).toBe(402);
  });
});

describe('httpFacilitator', () => {
  const requirements = paymentRequirements('10000', PAY_TO);

  it('仕様どおりの本文を、テストネットの facilitator に送る', async () => {
    const fetchMock = vi.fn(async () => Response.json({ isValid: true }));
    vi.stubGlobal('fetch', fetchMock);
    await httpFacilitator().verify({ a: 1 }, requirements);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TESTNET.facilitator}/verify`);
    expect(JSON.parse(String(init.body))).toEqual({
      x402Version: 2,
      paymentPayload: { a: 1 },
      paymentRequirements: requirements,
    });
  });

  it('壊れた応答や 5xx を成功と扱わない', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ success: 'yes' }));
    await expect(httpFacilitator().settle({}, requirements)).rejects.toThrow();
    vi.stubGlobal('fetch', async () => new Response('', { status: 502 }));
    await expect(httpFacilitator().settle({}, requirements)).rejects.toThrow('502');
  });
});

describe('redisLedger', () => {
  const record = { state: 'pending', productId: 'p', orderId: 'o', proof: 'x', at: 1 } as const;
  const config = { url: 'https://kv.test', token: 't' };

  function redis() {
    const store = new Map<string, string>();
    const commands: string[][] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)) as string[];
      commands.push(args);
      const [name, key, value] = args;
      if (name === 'GET') return Response.json({ result: store.get(key) ?? null });
      if (name === 'DEL') return Response.json({ result: Number(store.delete(key)) });
      if (args.includes('NX') && store.has(key)) return Response.json({ result: null });
      store.set(key, value);
      return Response.json({ result: 'OK' });
    });
    return commands;
  }

  it('先に取った1件だけが勝ち、期限つきで保存する', async () => {
    const commands = redis();
    const ledger = redisLedger(config);
    expect(await ledger.claim('1', record)).toBe(true);
    expect(await ledger.claim('1', record)).toBe(false);
    expect(await ledger.get('1')).toEqual(record);
    await ledger.update('1', { ...record, state: 'settled' });
    expect((await ledger.get('1'))?.state).toBe('settled');
    await ledger.release('1');
    expect(await ledger.get('1')).toBeNull();
    for (const args of commands.filter(([name]) => name === 'SET')) expect(args).toContain('EX');
  });

  it('台帳のエラーを「記録なし」と取り違えない', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: 'WRONGPASS' }));
    await expect(redisLedger(config).get('1')).rejects.toThrow();
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    await expect(redisLedger(config).get('1')).rejects.toThrow('500');
  });
});
