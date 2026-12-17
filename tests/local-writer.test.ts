import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const article = ['朝', '昼', '夜']
  .map((title) => `## ${title}\n${title}${'公園を散歩した。'.repeat(50)}`)
  .join('\n\n');

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('GV_LOCAL_WRITER', '1');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function serve(content: string, reason = 'stop') {
  const first = JSON.stringify({ message: { content: content.slice(0, 12) } });
  const last = JSON.stringify({
    message: { content: content.slice(12) },
    done: true,
    done_reason: reason,
  });
  const bytes = new TextEncoder().encode(`${first}\n${last}`);
  const fetcher = vi.fn(async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 33));
        controller.enqueue(bytes.slice(33));
        controller.close();
      },
    });
    return new Response(stream);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('only makes one loopback request and handles split Japanese characters', async () => {
  const { localDraft } = await import('../src/lib/ai/local-writer');
  const fetcher = serve(article);
  vi.stubEnv('GV_LOCAL_WRITER', '0');
  expect(await localDraft('test')).toBeNull();
  vi.stubEnv('GV_LOCAL_WRITER', '1');
  expect(await localDraft('test', AbortSignal.abort())).toBeNull();
  expect(await localDraft('test')).toBe(article);
  expect(await localDraft('second')).toBeNull();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    'http://127.0.0.1:11434/api/chat',
    expect.objectContaining({ redirect: 'error', method: 'POST' }),
  );
});

it('rejects malformed, short, repetitive and unsafe drafts', async () => {
  const { validDraft } = await import('../src/lib/ai/local-writer');
  expect(validDraft(article)).toBe(true);
  for (const bad of [null, '短文', 'a'.repeat(1100), '日'.repeat(1200), article + article]) {
    expect(validDraft(bad)).toBe(false);
  }
  const repeated = `\n## 朝\n${article.split('\n')[1]}`;
  for (const suffix of ['<a>', 'https://example.org', '\n---', repeated]) {
    expect(validDraft(article + suffix)).toBe(false);
  }
});

it('only retains complete paragraphs for an overlong draft', async () => {
  const { localDraft } = await import('../src/lib/ai/local-writer');
  serve(`${article}\n\n${'未完'.repeat(600)}`);
  expect(await localDraft('test')).toBe(article);
});

it('rejects token-budget truncation', async () => {
  const { localDraft } = await import('../src/lib/ai/local-writer');
  serve(article, 'length');
  expect(await localDraft('test')).toBeNull();
});

it.each(['invalid', 'empty', 'timeout', 'http', 'error'])('falls back on %s', async (kind) => {
  const { localDraft } = await import('../src/lib/ai/local-writer');
  vi.stubGlobal('fetch', async () => {
    if (kind === 'timeout') throw new DOMException('timeout', 'TimeoutError');
    if (kind === 'http') return new Response(null, { status: 503 });
    if (kind === 'empty') return new Response('');
    return new Response(kind === 'error' ? '{"error":"rejected"}' : 'invalid');
  });
  expect(await localDraft('test')).toBeNull();
});
