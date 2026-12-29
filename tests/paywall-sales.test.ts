import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commerce } from '../api/_lib/commerce';
import { RECEIVER } from '../api/_lib/paywall';
import article from '../api/article/[slug]';
import unlock from '../api/unlock';

beforeEach(() => vi.stubEnv('PAYWALL_SECRET', 'fixture-only'));
afterEach(() => {
  commerce.paywallSalesOpen = false;
  commerce.articlesFree = true;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function challenge() {
  const json = vi.fn();
  const res = { status: vi.fn(() => ({ json })), setHeader: vi.fn() };
  const body = { wallet: `0x${'1'.repeat(40)}`, txHash: `0x${'2'.repeat(64)}`, challenge: true };
  await unlock({ method: 'POST', headers: { host: 'x.test' }, body } as never, res as never);
  return json.mock.calls[0][0];
}

it('販売停止中は受取先を返さない。古い画面を開いたままの人の送金も、送る前に止まる', async () => {
  expect(await challenge()).not.toHaveProperty('receiver');
});

it('販売停止中でも、以前に買った人の確認は続けられる', async () => {
  expect((await challenge()).message).toContain('Genesis Vault sign-in');
});

it('販売中なら、これまでどおり受取先を返す', async () => {
  commerce.paywallSalesOpen = true;
  expect((await challenge()).receiver).toBe(RECEIVER);
});

it('販売停止中は、鍵つき記事の応答に値段を載せない', async () => {
  commerce.articlesFree = false;
  const fs = await import('node:fs/promises');
  const files = ['a.md', 'b.md', 'c.md'];
  vi.spyOn(fs.default, 'readdir').mockResolvedValue(files as never);
  vi.spyOn(fs.default, 'readFile').mockImplementation(
    async (file) =>
      `---\ndate: 2026-01-0${files.findIndex((n) => String(file).endsWith(n)) + 1}\n---\nx`,
  );
  const setHeader = vi.fn();
  const send = vi.fn();
  const res = { status: vi.fn(() => ({ send })), setHeader };
  const req = { method: 'GET', query: { slug: 'a' }, headers: {} };
  await article(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(402);
  expect(setHeader).not.toHaveBeenCalledWith('WWW-Authenticate', expect.anything());
});
