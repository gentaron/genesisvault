import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('node:fs/promises');
  vi.doUnmock('fs/promises');
  vi.resetModules();
});

it('builds a stable almanac from the checked-in sources', async () => {
  const { renderIndex } = await import('../scripts/build-almanac.mjs');
  expect(await renderIndex()).toBe(await fs.readFile('docs/almanac/INDEX.md', 'utf8'));
});

it('adds missing thumbnail decisions only once', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'gv-thumb-'));
  try {
    const dir = path.join(root, 'src/content/posts');
    await fs.mkdir(dir, { recursive: true });
    await fs.mkdir(path.join(root, 'data'));
    const { fillMissingDecisions } = await import('../scripts/decide-thumbnails.mjs');
    await fs.writeFile(path.join(dir, 'empty.md'), 'empty');
    const article = '---\ntitle: "朝の散歩"\ntags: ["散歩"]\n---\n公園を歩く。';
    for (const day of ['01', '02']) {
      await fs.writeFile(path.join(dir, `2026-01-${day}-walk.md`), article);
    }
    expect((await fillMissingDecisions(root)).added).toBe(2);
    expect((await fillMissingDecisions(root)).added).toBe(0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('saves, recovers and clears only JSON checkpoints using an in-memory filesystem', async () => {
  const files = new Map<string, string>([['keep.txt', 'untouched']]);
  const disk = {
    mkdir: vi.fn(),
    readdir: () => [...files.keys()],
    readFile: (file: string) => files.get(path.basename(file)),
    writeFile: (file: string, body: string) => files.set(path.basename(file), body),
    unlink: (file: string) => files.delete(path.basename(file)),
  };
  vi.doMock('fs/promises', () => ({ default: disk }));
  const state = await import('../src/lib/pipeline/state');
  expect(await state.loadLatestCheckpoint()).toBeNull();
  const step = { phase: 'nova-running', runId: 'run-1', startedAt: '2026-01-01' } as const;
  await state.saveCheckpoint(step);
  expect(await state.loadCheckpoint('run-1')).toEqual(step);
  expect(await state.loadLatestCheckpoint()).toEqual(step);
  await state.deleteCheckpoint('run-1');
  expect(await state.loadCheckpoint('run-1')).toBeNull();
  await state.saveCheckpoint(step);
  await state.clearAllCheckpoints();
  expect([...files.keys()]).toEqual(['keep.txt']);
});

it('checks the quality audit without writing any ledger', async () => {
  vi.stubGlobal('process', Object.assign(Object.create(process), { argv: ['node', '--no-write'] }));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await import('../scripts/checker-audit.mjs');
  expect(log).toHaveBeenCalledWith('silent failure : 0');
});

it('exercises the live judge diagnostic with offline model responses', async () => {
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'fixture');
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'fixture');
  vi.stubEnv('GITHUB_STEP_SUMMARY', '');
  const fetcher = vi.fn(async () => Response.json({ result: [{ name: 'fixture' }] }));
  vi.stubGlobal('fetch', fetcher);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('unanswered');
  });
  await expect(import('../scripts/judge-smoke.mjs')).rejects.toThrow('unanswered');
  expect(fetcher.mock.calls.length).toBeGreaterThan(5);
});

it('syncs only validated editorial files and normalizes past titles offline', async () => {
  const writeFile = vi.fn();
  const readFile = vi.fn(async (file: string) => {
    if (file.endsWith('pipeline.json')) {
      return JSON.stringify({ format: { dir: 'memory', upstream: 'https://example.invalid/' } });
    }
    if (file.endsWith('published.json')) return '{"titles":["first",{"title":"second"}]}';
    return '';
  });
  const disk = { writeFile, readFile, mkdir: vi.fn() };
  vi.doMock('node:fs/promises', () => ({ default: disk }));
  vi.stubGlobal('process', Object.assign(Object.create(process), { argv: ['node', 'sync'] }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('published.json')) {
      return Response.json({ titles: ['first', { title: 'second' }] });
    }
    if (url.pathname.endsWith('title.md')) return new Response('# タイトル');
    return new Response(null, { status: 404 });
  });
  await import('../scripts/sync-ideaz.mjs');
  expect(writeFile).toHaveBeenCalledTimes(2);
  expect(writeFile.mock.calls[0][1]).toBe('# タイトル');
  expect(JSON.parse(writeFile.mock.calls[1][1]).titles).toEqual(['first', 'second']);
});
