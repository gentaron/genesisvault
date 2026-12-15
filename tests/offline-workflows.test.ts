import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderIndex } from '../scripts/build-almanac.mjs';
import { SELECTION_CONFIG } from '../src/lib/pipeline/config';
import {
  clearAllCheckpoints,
  deleteCheckpoint,
  loadCheckpoint,
  loadLatestCheckpoint,
  saveCheckpoint,
} from '../src/lib/pipeline/state';

// No external services, writes to real ledgers, or process exits during CLI tests.
const originalArgs = process.argv;
const writes = new Map<string, string>();

beforeEach(() => {
  vi.resetModules();
  writes.clear();
  process.argv = ['node', 'fixture'];
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected request')));
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});

afterEach(() => {
  process.argv = originalArgs;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('node:fs/promises');
});

function isolateFiles(files: Record<string, string> = {}) {
  const readFile = async (file: string) => {
    const name = path.basename(file);
    if (name === 'pipeline.json') return fs.readFile(file, 'utf8');
    const data = writes.get(name) ?? files[name];
    if (data === undefined) throw new Error(`missing ${name}`);
    return data;
  };
  const store = {
    readFile,
    readdir: async () => [...Object.keys(files), ...writes.keys()],
    mkdir: vi.fn(),
    rm: vi.fn(),
    writeFile: async (file: string, body: string) => {
      writes.set(path.basename(file), body);
    },
    appendFile: async (file: string, body: string) => {
      const name = path.basename(file);
      writes.set(name, (writes.get(name) ?? '') + body);
    },
  };
  vi.doMock('node:fs/promises', () => ({ ...store, default: store }));
}

it('reconstructs the committed ADR and runbook index', async () => {
  const index = await fs.readFile(new URL('../docs/almanac/INDEX.md', import.meta.url), 'utf8');
  expect(await renderIndex()).toBe(index);
});

it('round-trips checkpoints, tolerates corruption and only removes JSON', async () => {
  const state = { phase: 'nova-running', startedAt: '2026-12-01', runId: 'run-b' } as const;
  vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
  vi.spyOn(fs, 'writeFile').mockImplementation(async (file, data) => {
    writes.set(path.basename(String(file)), String(data));
  });
  // State reads names only. Narrow the overloaded API before mocking its return value.
  const listing: { readdir: (dir: string) => Promise<string[]> } = fs;
  vi.spyOn(listing, 'readdir').mockImplementation(async () => ['keep.txt', ...writes.keys()]);
  vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
    const name = path.basename(String(file));
    if (!writes.delete(name)) throw new Error(name);
  });
  vi.spyOn(fs, 'readFile').mockImplementation(async (file) => {
    return writes.get(path.basename(String(file))) ?? 'invalid';
  });
  expect(await loadLatestCheckpoint()).toBeNull();
  await saveCheckpoint(state);
  await saveCheckpoint({ ...state, runId: 'run-a' });
  expect(await loadCheckpoint('run-b')).toEqual(state);
  expect(await loadLatestCheckpoint()).toEqual(state);
  writes.set('run-c.json', '{');
  expect(await loadCheckpoint('run-c')).toBeNull();
  expect(await loadLatestCheckpoint()).toBeNull();
  await deleteCheckpoint('run-c');
  await deleteCheckpoint('run-c');
  await clearAllCheckpoints();
  expect(writes.size).toBe(0);
  expect(fs.unlink).not.toHaveBeenCalledWith(expect.stringContaining('keep.txt'));
});

it('preserves invalid or missing IDEAZ inputs and imports valid titles', async () => {
  isolateFiles();
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('/published.json')) {
      return Response.json({ titles: ['first', { title: 'second' }, null] });
    }
    if (url.pathname.endsWith('/voice.md')) throw new Error('offline');
    if (url.pathname.endsWith('/canon.md')) return new Response('partial');
    if (url.pathname.endsWith('/title.md')) return new Response('# タイトル');
    return new Response('', { status: 404 });
  });
  await import('../scripts/sync-ideaz.mjs');
  expect([...writes.keys()]).toEqual(['title.md', 'published-titles.json']);
  expect(JSON.parse(writes.get('published-titles.json') ?? '{}').titles).toEqual([
    'first',
    'second',
  ]);
});

it('supports a local IDEAZ checkout without replacing titles with corrupted JSON', async () => {
  isolateFiles({ 'published.json': '{', 'title.md': '# タイトル' });
  process.argv.push('fixture');
  await import('../scripts/sync-ideaz.mjs');
  expect(fetch).not.toHaveBeenCalled();
  expect(writes.size).toBe(0);
});

it('syncs a new note, using the excerpt when its detail is gone', async () => {
  isolateFiles({ 'readme.txt': '', 'invalid.md': 'not a note' });
  const note = { key: 'n123', name: '散歩', publishAt: '2026-12-01', body: '抜粋' };
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { contents: [note] } }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', send);
  await import('../scripts/sync-note.mjs');
  await vi.waitFor(() => expect(writes.has('MOC.md')).toBe(true), { timeout: 3000 });
  expect(writes.get('2026-12-01-n123.md')).toContain('抜粋');
  expect(writes.get('MOC.md')).toContain('1 記事');
});

it('does not mutate the checker ledger in reporting mode', async () => {
  isolateFiles();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  process.argv.push('--json', '--no-write');
  await import('../scripts/checker-audit.mjs');
  expect(writes.size).toBe(0);
  expect(JSON.parse(log.mock.calls.at(-1)?.[0]).metrics.phantomSuccess).toBe(0);
});

it('persists a clean checker audit when writes are enabled', async () => {
  isolateFiles();
  await import('../scripts/checker-audit.mjs');
  const metrics = JSON.parse(writes.get('checker-audit-ledger.json') ?? '{}');
  expect(metrics).toMatchObject({ phantomSuccess: 0, silentFailure: 0 });
});

function prepareSmoke() {
  isolateFiles();
  vi.stubEnv(SELECTION_CONFIG.jev.accountIdEnv, 'fixture');
  vi.stubEnv(SELECTION_CONFIG.jev.tokenEnv, 'fixture');
  vi.stubEnv('GITHUB_STEP_SUMMARY', 'summary.md');
}

it('exits before contacting any provider when the judge is unconfigured', async () => {
  prepareSmoke();
  vi.stubEnv(SELECTION_CONFIG.jev.tokenEnv, undefined);
  await expect(import('../scripts/judge-smoke.mjs')).rejects.toThrow('exit 1');
  expect(fetch).not.toHaveBeenCalled();
  expect(writes.get('summary.md')).toContain('渡っていない');
});

it('reports model responses, embeddings and image status without live keys', async () => {
  prepareSmoke();
  process.argv.push('--with-image');
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.includes('/models/search')) return Response.json({ result: [{ name: 'fixture' }] });
    if (url.includes('/models/schema')) return Response.json({ result: {} });
    const body = JSON.parse(String(init?.body));
    if (body.text) return Response.json({ result: { data: body.text.map(() => [1, 0]) } });
    if (body.prompt) return Response.json({ result: { image: 'iVBORw0KGgoAAAANSUhEUg==' } });
    const answers = { pick: { choice: 'c01', probability: 1 }, is_personal: { noul: 0.9 } };
    return Response.json({ result: { answers } });
  });
  await import('../scripts/judge-smoke.mjs');
  const summary = writes.get('summary.md');
  expect(summary).toContain('型どおりの答え');
  expect(summary).toContain('3本 × 2次元');
  expect(summary).toContain('FLUX.1 schnell');
});

it('fails the smoke check if no provider returns a typed answer', async () => {
  prepareSmoke();
  vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }));
  await expect(import('../scripts/judge-smoke.mjs')).rejects.toThrow('exit 1');
  expect(writes.get('summary.md')).toContain('HTTP 503');
});
