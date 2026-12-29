import { afterEach, expect, it, vi } from 'vitest';
import { commerce } from '../api/_lib/commerce';
import { buildUnlockCookie } from '../api/_lib/paywall';
import article from '../api/article/[slug]';

afterEach(() => {
  commerce.articlesFree = true;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  [true, 200],
  [false, 402],
])('articlesFree=%s なら、3番目以降の記事は Cookie なしで %i', async (free, locked) => {
  commerce.articlesFree = free;
  const fs = await import('node:fs/promises');
  const files = ['a.md', 'b.md', 'c.md', 'd.md'];
  vi.spyOn(fs.default, 'readdir').mockResolvedValue(files as never);
  vi.spyOn(fs.default, 'readFile').mockImplementation(async (file) => {
    const index = files.findIndex((name) => String(file).endsWith(name));
    return `---\ndate: 2026-01-0${index + 1}\ndraft: ${index === 3}\n---\n## Article\n\n<script>`;
  });
  vi.stubEnv('PAYWALL_SECRET', 'fixture-only');
  const send = vi.fn();
  const status = vi.fn();
  const res = { status, send, setHeader: vi.fn() };
  status.mockReturnValue(res);
  async function check(slug: string, code: number, cookie = '') {
    const req = { method: 'GET', query: { slug }, headers: { cookie } };
    await article(req as never, res as never);
    expect(status).toHaveBeenLastCalledWith(code);
  }
  await check('d', 404);
  await check('c', 200);
  await check('b', 200);
  await check('a', locked);
  await check('a', locked, 'gv_unlock=bad');
  await check('a', 200, buildUnlockCookie(`0x${'1'.repeat(40)}`));
  expect(send).toHaveBeenLastCalledWith(expect.stringContaining('&lt;script&gt;'));
});
