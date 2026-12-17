import { afterEach, expect, it, vi } from 'vitest';
import * as judge from '../src/lib/ai/typesafe';
import { buildGraphFromLedger, runSymbolicGuard } from '../src/lib/pipeline/symbolic-guard';
import { embed, semanticNearest } from '../src/lib/selection/semantic';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('normalizes judge answers without trusting nonnumeric values', () => {
  expect([null, 'bad', -1, 4.8, 130].map(judge.coerceScore)).toEqual([0, 0, 0, 5, 100]);
  expect(judge.coerceList('a、 b,\nc')).toEqual(['a', 'b', 'c']);
  expect(judge.coerceList([' a ', '', 3])).toEqual(['a', '3']);
  expect(judge.coerceList(false)).toEqual([]);
  expect([null, undefined, ' a '].map(judge.coerceString)).toEqual(['', '', 'a']);
  const spec = judge.buildJudgeDecisionSpec(['accuracy', 'style']);
  expect(Object.keys(spec)).toHaveLength(10);
  expect(spec.crit_style_score.choices.value).toEqual({ type: 'number', min: 0, max: 100 });
});

it('supports offline judging and validates the HTTP response shape', async () => {
  vi.stubEnv('TYPESAFE_API_KEY', '');
  expect(judge.isTypeSafeAvailable()).toBe(false);
  vi.stubEnv('TYPESAFE_API_KEY', 'fixture');
  vi.stubEnv('TYPESAFE_API_BASE_URL', 'https://example.invalid/');
  const cfg = judge.loadTypeSafeConfig();
  if (!cfg) throw new Error('missing fixture');
  expect(cfg.baseUrl).toBe('https://example.invalid');
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockResolvedValueOnce(Response.json({ decisions: {}, confidence: 1 }));
  const result = await judge.callTypeSafe(cfg, 'article', {});
  expect(result.confidence).toBe(1);
  fetcher.mockResolvedValueOnce(Response.json({}));
  await expect(judge.callTypeSafe(cfg, '', {})).rejects.toThrow('malformed');
  fetcher.mockResolvedValueOnce(new Response('busy', { status: 429 }));
  await expect(judge.callTypeSafe(cfg, '', {})).rejects.toThrow('429');
  fetcher.mockResolvedValueOnce(new Response('', { status: 500 }));
  await expect(judge.callTypeSafe(cfg, '', {})).rejects.toThrow('500');
});

it('checks article constraints and detects missing upstream facts', () => {
  const graph = buildGraphFromLedger({});
  expect(runSymbolicGuard(graph).passed).toBe(true);
  const ctx = { articleId: 'a', articleTitle: '朝', recentTitles: '["朝"]', articleBody: '貯金' };
  graph.edges.push({ from: 'source', to: 'a', relation: 'derived_from' });
  expect(runSymbolicGuard(graph, ctx).violations.map((v) => v.ruleId)).toEqual([
    'provenance_chain',
    'forbidden_topic_savings',
    'title_uniqueness',
  ]);
  graph.nodes.push({ id: 'source', type: 'trend' });
  expect(runSymbolicGuard(graph, { articleId: 'a' }).passed).toBe(true);
});

it('builds dated chains and rejects reversed dates', () => {
  const graph = buildGraphFromLedger({
    facts: [
      { metric: 'steps', asOf: '2026-01-03', valueNum: 12 },
      { metric: 'steps', asOf: '2026-01-02', valueNum: 12 },
      { metric: 'books' },
    ],
    graph: { nodes: [{ id: 'extra', type: 'trend' }], edges: [] },
  });
  expect(graph.nodes).toHaveLength(4);
  expect(runSymbolicGuard(graph).passed).toBe(true);
  const edge = graph.edges[0];
  graph.edges.push({ ...edge, from: edge.to, to: edge.from });
  expect(runSymbolicGuard(graph).violations[0].ruleId).toBe('causal_time');
  graph.edges.push({ ...edge, to: 'unknown' });
  graph.nodes[0].valueNum = 14;
  expect(runSymbolicGuard(graph).violations).toHaveLength(2);
});

it('deduplicates titles before embedding and handles invalid or offline providers', async () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: 'fixture', CLOUDFLARE_API_TOKEN: 'fixture' };
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const data = [
    [1, 0],
    [0, 1],
    [1, 0],
  ];
  fetcher.mockResolvedValueOnce(Response.json({ result: { data } }));
  const inputs = [{ id: 'topic', hook: '朝' }];
  const hits = await semanticNearest(inputs, ['雨', '朝', '朝'], [], env);
  expect(hits?.topic).toEqual({ similarity: 1, nearest: '朝' });
  fetcher.mockResolvedValueOnce(new Response('busy', { status: 429 }));
  fetcher.mockResolvedValueOnce(Response.json({ data: [] }));
  fetcher.mockRejectedValueOnce(new Error('offline'));
  const notes: string[] = [];
  for (let i = 0; i < 3; i++) expect(await embed(['a'], notes, env)).toBeNull();
  expect(notes).toHaveLength(3);
  expect(await semanticNearest(inputs, [], notes, env)).toBeNull();
});
