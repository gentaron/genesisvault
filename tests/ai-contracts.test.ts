import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildJudgeDecisionSpec,
  callTypeSafe,
  coerceList,
  coerceScore,
  coerceString,
  isTypeSafeAvailable,
  loadTypeSafeConfig,
} from '../src/lib/ai/typesafe';
import { SELECTION_CONFIG } from '../src/lib/pipeline/config';
import { activeCriteria, judgeArticle, reviewArticle } from '../src/lib/pipeline/review';
import { embed, semanticNearest } from '../src/lib/selection/semantic';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('judge decisions', () => {
  const cfg = { apiKey: 'fixture', model: 'jev', baseUrl: 'https://judge.invalid', timeoutMs: 500 };
  const specs = buildJudgeDecisionSpec(['accuracy', 'style']);

  it('requires credentials and normalizes the endpoint', () => {
    vi.stubEnv('TYPESAFE_API_KEY', undefined);
    expect(isTypeSafeAvailable()).toBe(false);
    vi.stubEnv('TYPESAFE_API_KEY', cfg.apiKey);
    vi.stubEnv('TYPESAFE_API_BASE_URL', `${cfg.baseUrl}/`);
    vi.stubEnv('TYPESAFE_MODEL', undefined);
    vi.stubEnv('TYPESAFE_TIMEOUT_MS', '500');
    expect(loadTypeSafeConfig()).toEqual(cfg);
    expect(isTypeSafeAvailable()).toBe(true);
  });

  it('requests bounded scores and separate evidence for every criterion', async () => {
    expect(specs.crit_accuracy_score.choices.value).toEqual({ type: 'number', min: 0, max: 100 });
    expect(specs.crit_style_evidence.choices.value.type).toBe('string');
    const result = {
      decisions: { crit_style_score: { value: 82, probability: 1 } },
      confidence: 1,
    };
    const send = vi.fn().mockResolvedValue(Response.json(result));
    vi.stubGlobal('fetch', send);
    expect(await callTypeSafe(cfg, 'article', specs)).toEqual(result);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe(`${cfg.baseUrl}/v1/decisions`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ model: 'jev', state: 'article', decisions: specs });
  });

  it('rejects broken responses and releases the timer on all error paths', async () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', send);
    await expect(callTypeSafe(cfg, '', specs)).rejects.toThrow('missing decisions');
    await expect(callTypeSafe(cfg, '', specs)).rejects.toThrow('503');
    await expect(callTypeSafe(cfg, '', specs)).rejects.toThrow('offline');
    expect(clear.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('bounds scores and normalizes mixed lists without inventing evidence', () => {
    expect(['bad', -3, 72.8, 130].map(coerceScore)).toEqual([0, 0, 73, 100]);
    expect(coerceList([' a ', '', 2])).toEqual(['a', '2']);
    expect(coerceList('a, b、c\n d')).toEqual(['a', 'b', 'c', 'd']);
    expect(coerceList(null)).toEqual([]);
    expect([null, undefined, ' ok '].map(coerceString)).toEqual(['', '', 'ok']);
  });
});

describe('semantic duplicate detection', () => {
  const env = {
    [SELECTION_CONFIG.jev.accountIdEnv]: 'fixture',
    [SELECTION_CONFIG.jev.tokenEnv]: 'test-only',
  };
  const items = [{ id: 'a', hook: 'today' }];

  it('deduplicates prior titles before comparing their vectors', async () => {
    const send = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          [1, 0],
          [0, 1],
          [1, 0],
        ],
      }),
    );
    vi.stubGlobal('fetch', send);
    const result = await semanticNearest(items, ['x', 'x', 'y'], [], env);
    expect(result?.a).toEqual({ nearest: 'y', similarity: 1 });
    expect(JSON.parse(send.mock.calls[0][1].body).text).toEqual(['today', 'x', 'y']);
  });

  it('returns no hit when a batch is incomplete, throttled or unavailable', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', send);
    const notes: string[] = [];
    expect(await semanticNearest(items, ['x'], notes, env)).toBeNull();
    expect(await embed(['x'], notes, env)).toBeNull();
    expect(await embed(['x'], notes, env)).toBeNull();
    expect(notes).toHaveLength(3);
    expect(notes[1]).toContain('429');
    expect(notes[2]).toContain('offline');
  });
});

describe('independent review', () => {
  const input = {
    article: 'a short draft',
    spec: 'describe a day',
    hasBrief: false,
    providers: [],
  };

  it('scores all rubric items and never reuses the excluded judge', async () => {
    vi.stubEnv('TYPESAFE_API_KEY', 'fixture');
    const decisions = Object.fromEntries(
      activeCriteria(false).map(({ id }) => [`crit_${id}_score`, { value: 100 }]),
    );
    const send = vi.fn().mockResolvedValue(Response.json({ decisions, confidence: 0.96 }));
    vi.stubGlobal('fetch', send);
    const result = await judgeArticle(input);
    expect(result.providerUsed).toBe('typesafe-jev');
    expect(result.confidence).toBe(0.96);
    expect(result.verdict.passed).toBe(true);
    const second = await judgeArticle({ ...input, skipProvider: result.providerUsed });
    expect(second.verdict.passed).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refuses an unreviewed draft on judge outage', async () => {
    vi.stubEnv('TYPESAFE_API_KEY', 'fixture');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await reviewArticle(input);
    expect(result.runs[0].providerUsed).toBe('none');
    expect(result.verdict.passed).toBe(false);
  });
});
