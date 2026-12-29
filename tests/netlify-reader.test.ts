import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commerce } from '../api/_lib/commerce';
import { ALLOWED_WALLET, buildUnlockCookie } from '../api/_lib/paywall';
import { handler } from '../netlify/functions/reader';

type Reply = { statusCode: number; body: string };

beforeEach(() => vi.stubEnv('PAYWALL_SECRET', 'fixture-only'));
afterEach(() => {
  commerce.articlesFree = true;
});

// Netlify の転送では、関数に届くのは元のパスで、転送先に書いた ?article= は届かない
async function get(path: string, headers: Record<string, string> = {}) {
  const event = { httpMethod: 'GET', path, headers: { host: 'x.test', ...headers } };
  return (await handler(event)) as unknown as Reply;
}

const OLD_POST = '/api/article/2026-05-04-post-6dva8d';

it('過去の記事は、誰でも本文を読める', async () => {
  const reply = await get(OLD_POST);
  expect(reply.statusCode).toBe(200);
  expect(reply.body.length).toBeGreaterThan(200);
});

it('鍵を戻した日は、元のパスのままでも記事の入口で止まる', async () => {
  commerce.articlesFree = false;
  expect((await get(OLD_POST)).statusCode).toBe(402);
});

it('鍵を戻した日でも、オーナーは本文を読める', async () => {
  commerce.articlesFree = false;
  const cookie = buildUnlockCookie(ALLOWED_WALLET).split(';')[0];
  const reply = await get(OLD_POST, { cookie });
  expect(reply.statusCode).toBe(200);
  expect(reply.body.length).toBeGreaterThan(200);
});

it('x402 の入口にも元のパスで届く', async () => {
  expect(JSON.parse((await get('/api/x402/catalog')).body).testnetOnly).toBe(true);
});

it('壊れたパスは記事にも決済にも進まない', async () => {
  expect((await get('/api/article/%E0%A4%A')).statusCode).toBe(400);
  expect((await get('/api/article/../../etc/passwd')).statusCode).not.toBe(200);
  expect((await get('/api/unlock')).statusCode).toBe(405);
});
