import { describe, expect, it } from 'vitest';
import {
  chainPacket,
  createGenesisPacket,
  extractProvenance,
  sealPacket,
  verifyChain,
} from '../src/lib/pipeline/airlock';
import { buildGraphFromLedger, runSymbolicGuard } from '../src/lib/pipeline/symbolic-guard';

describe('packet integrity', () => {
  it('retains ordered, unique sources and detects tampering or spliced chains', () => {
    const root = createGenesisPacket('scout', 'writer', { count: BigInt(9) }, ['a']);
    const next = chainPacket(root, 'writer', 'editor', 'draft', ['a', 'b']);
    const other = createGenesisPacket('scout', 'writer', 42);
    expect(verifyChain([])).toBe(true);
    expect(extractProvenance([])).toEqual([]);
    expect(verifyChain([root, next])).toBe(true);
    expect(extractProvenance([root, next])).toEqual(['a', 'b']);
    expect(verifyChain([root, { ...next, payload: 'edited' }])).toBe(false);
    expect(verifyChain([other, next])).toBe(false);
    expect(verifyChain([next])).toBe(false);
    const emptyRoot = sealPacket({ ...root, prevSha256: '', timestamp: '' });
    expect(verifyChain([emptyRoot])).toBe(true);
    expect(emptyRoot.timestamp).toBeTruthy();
  });
});

describe('ledger validation', () => {
  it.each([
    [8, false],
    [9, true],
    [10, true],
  ] as const)('compares the latest value %i against its predecessor', (valueNum, passed) => {
    const graph = buildGraphFromLedger({
      facts: [
        { metric: 'walk', asOf: '2026-12-02', valueNum },
        { metric: 'walk', asOf: '2026-12-01', valueNum: 9 },
        { metric: 'other', value: 'unknown' },
      ],
    });
    expect(graph.edges).toHaveLength(1);
    const result = runSymbolicGuard(graph);
    expect(result.passed).toBe(passed);
    if (!passed) expect(result.violations[0].ruleId).toBe('monotonic_regression');
    graph.edges[0].from = 'metric_walk_2026-12-01';
    graph.edges[0].to = 'metric_walk_2026-12-02';
    expect(runSymbolicGuard(graph).violations.map((v) => v.ruleId)).toContain('causal_time');
  });

  it('keeps distinct metrics separate and allows non-monotonic values to dip', () => {
    const graph = buildGraphFromLedger({
      facts: [
        { metric: 'walk_time', asOf: '2026-12-01', valueNum: 9, monotonic: false },
        { metric: 'walk_time', asOf: '2026-12-02', valueNum: 4, monotonic: false },
        { metric: 'walk_count', asOf: '2026-12-02', valueNum: 10 },
        { metric: 'walk_count', asOf: '2026-12-03', valueNum: null },
      ],
    });
    expect(graph.edges).toHaveLength(2);
    expect(runSymbolicGuard(graph).passed).toBe(true);
  });

  it('traverses upstream sources once per node, even in a cycle', () => {
    const graph = buildGraphFromLedger({
      graph: {
        nodes: [
          { id: 'post', type: 'output' },
          { id: 'source', type: 'trend' },
        ],
        edges: [
          { from: 'source', to: 'post', relation: 'derived_from' },
          { from: 'post', to: 'source', relation: 'derived_from' },
        ],
      },
    });
    const context = {
      articleId: 'post',
      articleBody: '日記',
      articleTitle: '今日',
      recentTitles: '[]',
    };
    expect(runSymbolicGuard(graph, context).passed).toBe(true);
    graph.nodes.pop();
    const result = runSymbolicGuard(graph, {
      ...context,
      articleBody: '家計簿',
      recentTitles: '["今日"]',
    });
    expect(result.violations.map((v) => v.ruleId)).toEqual([
      'provenance_chain',
      'forbidden_topic_savings',
      'title_uniqueness',
    ]);
  });

  it('rejects broken history rather than silently accepting a title', () => {
    const graph = buildGraphFromLedger({});
    expect(runSymbolicGuard(graph, { articleId: 'new' }).passed).toBe(true);
    const result = runSymbolicGuard(graph, { articleTitle: 'A', recentTitles: '{' });
    expect(result.passed).toBe(false);
    expect(result.violations[0].ruleId).toBe('title_uniqueness');
  });
});
