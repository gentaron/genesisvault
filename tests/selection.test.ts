/**
 * VE-012 Juno — ニューロシンボリック選定と Jev クライアント
 *
 * 守りたいのは:
 *   1. 記号の規則で落ちた候補は、Jev の選択肢に存在しない（型の上で選べない）
 *   2. Jev の応答を受け取る側で型検査する（宣言外の選択肢・範囲外の確率は捨てる）
 *   3. 確信度が低い Jev は棄権扱い → 記号側の順位で決まる
 *   4. 鍵が1本も無くても選定は止まらない
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRequestBody,
  type JevQuestion,
  normalizeAnswers,
  resolveEndpoints,
} from '../src/lib/ai/jev';
import type { FinancePulse } from '../src/lib/finance/pulse';
import {
  generateCandidates,
  reviewCandidates,
  type SymbolicContext,
} from '../src/lib/selection/candidates';
import {
  buildQuestions,
  buildSelectionBrief,
  fuse,
  neuralScores,
  runJuno,
} from '../src/lib/selection/select';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const priority = [
  { theme: '読書', score: 0 },
  { theme: 'ひとり旅', score: 2 },
  { theme: '投資・資産形成', score: 5 },
  { theme: '貯金・節約', score: 1 },
  { theme: '瞑想・マインドフルネス', score: 9 },
];

const pulse: FinancePulse = {
  capturedAt: '2026-10-10',
  portfolio: null,
  market: null,
  predicates: ['divergence.market_up_me_down', 'portfolio.drawdown'],
  degraded: true,
  notes: [],
};

const ctx = (over: Partial<SymbolicContext> = {}): SymbolicContext => ({
  priority,
  recentPosts: [{ date: '2026-10-09', title: '瞑想をサボった週に起きたこと' }],
  publishedTitles: [],
  forbiddenTerms: ['貯金', '貯蓄', '家計簿'],
  themeCooldownDays: 2,
  maxTitleSimilarity: 0.6,
  today: '2026-10-10',
  ...over,
});

describe('symbolic layer', () => {
  it('keeps stable ids and lets one relevant finance pitch compete with evergreen topics', () => {
    const cands = generateCandidates(pulse, null, priority, 12);
    expect(cands).toHaveLength(12);
    expect(cands[0].id).toBe('c01');
    expect(cands.filter((c) => c.source === 'finance').map((c) => c.why[0])).toEqual([
      'portfolio.drawdown',
    ]);
  });

  it('rejects forbidden themes, cooled themes and near-duplicates with a reason', () => {
    const cands = generateCandidates(pulse, null, priority, 12);
    const { accepted, rejected } = reviewCandidates(
      [
        ...cands,
        {
          id: 'forbidden-control',
          theme: '貯金・節約',
          hook: '禁止テーマの対照',
          source: 'balance',
          why: [],
        },
      ],
      ctx(),
    );
    const rules = Object.fromEntries(rejected.map((r) => [r.candidate.theme, r.rule]));
    expect(rules['貯金・節約']).toBe('forbidden_term');
    expect(rules['瞑想・マインドフルネス']).toBe('theme_cooldown');
    expect(accepted.every((c) => c.theme !== '貯金・節約')).toBe(true);
    expect(accepted.every((c) => c.symbolic >= 0 && c.symbolic <= 1)).toBe(true);
  });

  it('rejects a hook too close to an already-published title', () => {
    const cands = generateCandidates(pulse, null, priority, 12);
    const target = cands.find((c) => c.theme === '読書') ?? cands[0];
    const { rejected } = reviewCandidates(cands, ctx({ publishedTitles: [target.hook] }));
    expect(rejected.find((r) => r.candidate.id === target.id)?.rule).toBe('too_similar');
  });

  it('is deterministic', () => {
    const run = () =>
      reviewCandidates(generateCandidates(pulse, null, priority, 12), ctx()).accepted.map(
        (c) => c.id,
      );
    expect(run()).toEqual(run());
  });
});

describe('Jev client — type checking on our side', () => {
  const questions: JevQuestion[] = [
    { name: 'pick', type: 'choice', prompt: 'p', options: ['c01', 'c02'] },
    { name: 'gate_c01', type: 'noul', prompt: 'g' },
    { name: 'fit', type: 'score', prompt: 's' },
  ];

  it('accepts the Workers AI envelope with a probability map', () => {
    const answers = normalizeAnswers(
      {
        result: {
          answers: {
            pick: { choice: 'c02', probabilities: { c01: 0.2, c02: 0.8 } },
            gate_c01: { probability: 0.7 },
            fit: { score: 64 },
          },
        },
        success: true,
      },
      questions,
    );
    expect(answers.pick).toEqual({
      type: 'choice',
      value: 'c02',
      probability: 0.8,
      distribution: { c01: 0.2, c02: 0.8 },
    });
    expect(answers.gate_c01).toEqual({ type: 'noul', probability: 0.7 });
    expect(answers.fit).toEqual({ type: 'score', value: 0.64 });
  });

  it('accepts an array of named answers', () => {
    const answers = normalizeAnswers(
      { answers: [{ name: 'pick', value: 'c01', probability: 0.9 }] },
      questions,
    );
    expect(answers.pick?.type === 'choice' && answers.pick.value).toBe('c01');
  });

  it('drops a choice outside the declared options', () => {
    const answers = normalizeAnswers(
      { answers: { pick: { choice: 'c99', probability: 0.99 } } },
      questions,
    );
    expect(answers.pick).toBeUndefined();
  });

  it('drops out-of-range probabilities', () => {
    const answers = normalizeAnswers(
      { answers: { gate_c01: { probability: 150 }, fit: { score: -1 } } },
      questions,
    );
    expect(answers).toEqual({});
  });

  it('defaults to Clef on Workers AI only (no paid TypeSafe path), nothing without keys', () => {
    expect(resolveEndpoints({})).toEqual([]);
    const eps = resolveEndpoints({
      CLOUDFLARE_ACCOUNT_ID: 'acc',
      CLOUDFLARE_API_TOKEN: 'tok',
      TYPESAFE_API_KEY: 'k',
    });
    expect(eps.map((e) => `${e.transport}:${e.model}`)).toEqual([
      'workers-ai:@cf/cloudflare/clef',
      'workers-ai:@cf/cloudflare/clef-flash',
    ]);
    expect(eps[0].url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/cloudflare/clef',
    );
  });

  it('lets JEV_WORKERS_AI_MODEL pin a single model (e.g. Jev itself)', () => {
    const eps = resolveEndpoints({
      CLOUDFLARE_ACCOUNT_ID: 'acc',
      CLOUDFLARE_API_TOKEN: 'tok',
      JEV_WORKERS_AI_MODEL: 'typesafe/jev',
    });
    expect(eps.map((e) => e.model)).toEqual(['typesafe/jev']);
  });

  it('builds the System One body: keyed questions, instructions, criteria map', () => {
    const body = buildRequestBody('@cf/cloudflare/clef', 'state', [
      {
        name: 'pick',
        type: 'choice',
        prompt: 'p',
        options: ['c01', 'c02'],
        descriptions: { c01: '[読書] a' },
      },
      { name: 'gate_c01', type: 'noul', prompt: 'g' },
    ]);
    expect(body).toEqual({
      model: 'clef',
      state: 'state',
      questions: {
        pick: { type: 'choice', instructions: 'p', criteria: { c01: '[読書] a', c02: 'c02' } },
        gate_c01: { type: 'noul', instructions: 'g' },
      },
    });
  });

  it('reads the Workers AI answer shape (answers.x.noul / answers.x.choice map)', () => {
    const answers = normalizeAnswers(
      {
        result: {
          answers: {
            pick: { choice: { c01: 0.25, c02: 0.75 } },
            gate_c01: { noul: 0.62 },
          },
        },
        success: true,
      },
      questions,
    );
    expect(answers.pick).toEqual({
      type: 'choice',
      value: 'c02',
      probability: 0.75,
      distribution: { c01: 0.25, c02: 0.75 },
    });
    expect(answers.gate_c01).toEqual({ type: 'noul', probability: 0.62 });
  });
});

describe('fusion', () => {
  const { accepted } = reviewCandidates(generateCandidates(pulse, null, priority, 12), ctx());

  it('only offers surviving candidates to Jev', () => {
    const q = buildQuestions(accepted)[0];
    expect(q.type === 'choice' && q.options).toEqual(accepted.map((c) => c.id));
  });

  it('lets a confident neural pick overturn the symbolic order', () => {
    const last = accepted[accepted.length - 1];
    const dist = Object.fromEntries(accepted.map((c) => [c.id, c.id === last.id ? 0.9 : 0.02]));
    const neural = neuralScores(
      accepted,
      { value: last.id, probability: 0.9, distribution: dist },
      {},
    );
    const ranked = fuse(accepted, neural, { symbolic: 0.45, neural: 0.55 });
    expect(ranked[0].id).toBe(last.id);
  });

  it('falls back to the symbolic order without a neural signal', () => {
    const ranked = fuse(accepted, null, { symbolic: 0.45, neural: 0.55 });
    expect(ranked[0].id).toBe(accepted[0].id);
    expect(ranked[0].final).toBe(accepted[0].symbolic);
  });
});

describe('runJuno', () => {
  const { accepted, rejected } = reviewCandidates(
    generateCandidates(pulse, null, priority, 12),
    ctx(),
  );

  function stubJev(payload: unknown) {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acc');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok');
    vi.stubEnv('TYPESAFE_API_KEY', '');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('uses Jev when it is confident', async () => {
    const pickId = accepted[1].id;
    const fetchMock = stubJev({
      result: { answers: { pick: { choice: pickId, probability: 0.9 } } },
    });
    const result = await runJuno('2026-10-10', accepted, rejected, '');
    // 陪審: Clef と Clef-flash を同時に呼ぶ
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Workers AI の既定は Clef。Jev 本体と区別して記録する
    expect(result?.method).toBe('clef');
    expect(result?.winner.id).toBe(pickId);
  });

  it('treats a low-confidence Jev answer as an abstention', async () => {
    stubJev({ result: { answers: { pick: { choice: accepted[1].id, probability: 0.3 } } } });
    vi.stubEnv('GEMINI_API_KEY', '');
    const result = await runJuno('2026-10-10', accepted, rejected, '');
    expect(result?.abstained).toBe(true);
    expect(result?.method).toBe('symbolic');
    expect(result?.winner.id).toBe(accepted[0].id);
  });

  it('still decides with no keys at all', async () => {
    for (const k of [
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'TYPESAFE_API_KEY',
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'CEREBRAS_API_KEY',
      'OPENROUTER_API_KEY',
      'HF_TOKEN',
      'GITHUB_TOKEN',
    ]) {
      vi.stubEnv(k, '');
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 })),
    );
    const result = await runJuno('2026-10-10', accepted, rejected, '');
    expect(result?.method).toBe('symbolic');
    expect(buildSelectionBrief(result)).toContain('今日の題材（選定済み・変更不可）');
  });

  it('returns null when the symbolic layer rejected everything', async () => {
    expect(await runJuno('2026-10-10', [], rejected, '')).toBeNull();
  });
});

describe('appendSelectionLog / buildState', () => {
  it('records the winner, the losers and the rejected candidates', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { appendSelectionLog, buildState } = await import('../src/lib/selection/select');
    const { accepted, rejected } = reviewCandidates(
      generateCandidates(pulse, null, priority, 12),
      ctx(),
    );
    for (const k of [
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'TYPESAFE_API_KEY',
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'CEREBRAS_API_KEY',
      'OPENROUTER_API_KEY',
      'HF_TOKEN',
      'GITHUB_TOKEN',
    ]) {
      vi.stubEnv(k, '');
    }
    const result = await runJuno('2026-10-10', accepted, rejected, '');
    if (!result) throw new Error('expected a selection');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gv-sel-'));
    await appendSelectionLog(dir, '2026-10-10', result);
    await appendSelectionLog(dir, '2026-10-11', result);
    const log = await fs.readFile(path.join(dir, 'docs/selection-runs/2026-10.md'), 'utf-8');
    expect(log.match(/^# テーマ選定ログ/gm)).toHaveLength(1);
    expect(log).toContain('## 2026-10-10 — symbolic');
    expect(log).toContain('落とした候補:');
    expect(log).toContain('theme_cooldown');

    const state = buildState('2026-10-10', accepted, '【今日のお金の景色】');
    expect(state).toContain(accepted[0].id);
    expect(state).toContain('【今日のお金の景色】');
  });

  it('returns no brief without a selection', () => {
    expect(buildSelectionBrief(null)).toBe('');
  });
});

describe('method label', () => {
  it('records Jev itself and Clef separately', async () => {
    const { systemOneMethod } = await import('../src/lib/selection/select');
    expect(systemOneMethod('jev-latest')).toBe('jev');
    expect(systemOneMethod('typesafe/jev')).toBe('jev');
    expect(systemOneMethod('@cf/cloudflare/clef')).toBe('clef');
  });
});

describe('semantic duplicate (EmbeddingGemma)', () => {
  it('cosine and embedding parsing', async () => {
    const { cosine, parseEmbeddings } = await import('../src/lib/selection/semantic');
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(
      parseEmbeddings(
        {
          result: {
            shape: [2, 2],
            data: [
              [1, 0],
              [0, 1],
            ],
          },
        },
        2,
      ),
    ).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(parseEmbeddings({ result: { data: [[1, 0]] } }, 2)).toBeNull();
  });

  it('rejects a paraphrase the bigram rule cannot see', () => {
    const cands = generateCandidates(pulse, null, priority, 12);
    const target = cands.find((c) => c.theme === '読書') ?? cands[0];
    const { rejected } = reviewCandidates(
      cands,
      ctx({
        semantic: { [target.id]: { similarity: 0.93, nearest: '連騰中に読書した' } },
        maxSemanticSimilarity: 0.9,
      }),
    );
    expect(rejected.find((r) => r.candidate.id === target.id)?.rule).toBe('semantic_duplicate');
  });

  it('skips the embedding call without Cloudflare keys', async () => {
    const { semanticNearest } = await import('../src/lib/selection/semantic');
    const notes: string[] = [];
    expect(await semanticNearest([{ id: 'c01', hook: 'x' }], ['y'], notes, {})).toBeNull();
    expect(notes.join()).toContain('Cloudflare');
  });
});

describe('editorial selection', () => {
  it('starts with concrete, diverse editorial pitches even when financial and technology feeds are down', () => {
    const picks = generateCandidates(null, null, priority, 6, '2026-12-03');
    expect(new Set(picks.map((c) => c.theme)).size).toBeGreaterThanOrEqual(5);
    expect(
      picks.every((c) => c.source === 'balance' && c.why.some((w) => w.startsWith('検証:'))),
    ).toBe(true);
    expect(picks.some((c) => c.hook.includes('今日この日にしか'))).toBe(false);
  });

  it('limits a flood of technology headlines and excludes stale or unlinked items', () => {
    const radar = {
      capturedAt: '2026-12-03',
      market: [],
      degraded: false,
      notes: [],
      tech: [
        {
          source: 'arXiv',
          title: '古い論文',
          url: 'https://arxiv.org/abs/1234',
          score: null,
          date: '2026-11-01',
        },
        { source: 'arXiv', title: 'リンクなし', url: '', score: null, date: '2026-12-03' },
        ...Array.from({ length: 10 }, (_, i) => ({
          source: 'arXiv',
          title: `論文 ${i}`,
          url: `https://arxiv.org/abs/${i}`,
          score: null,
          date: '2026-12-03',
        })),
      ],
    };
    const picks = generateCandidates(pulse, radar, priority, 12, '2026-12-03');
    expect(picks.filter((c) => c.source === 'tech')).toHaveLength(2);
    expect(picks.some((c) => c.source === 'finance' || /古い論文|リンクなし/.test(c.hook))).toBe(
      false,
    );
  });
});

it('treats prior selected pitches as repeats even if the published headline was rewritten', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readRecentSelectionHooks } = await import('../src/lib/selection/select');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gv-sel-history-'));
  try {
    const log = path.join(dir, 'docs/selection-runs');
    await fs.mkdir(log, { recursive: true });
    const cards = generateCandidates(null, null, priority, 12, '2026-12-03');
    const card = cards.find((c) => c.theme === '読書');
    if (!card) throw new Error('expected a reading pitch');
    await fs.writeFile(
      path.join(log, '2026-11.md'),
      `
## 2026-11-30 — symbolic
- 採用: ${card.id} [${card.theme}] ${card.hook}
## 2026-11-29 — symbolic [観測のみ（記事は既にあり）]
- 採用: c99 [読書] 未公開の企画
## 2026-11-01 — symbolic
- 採用: c98 [読書] 期間外
`,
    );
    const prior = await readRecentSelectionHooks(dir, '2026-12-03');
    expect(prior).toEqual([card.hook]);
    const { rejected } = reviewCandidates(
      cards,
      ctx({ today: '2026-12-03', publishedTitles: prior }),
    );
    expect(rejected.find((r) => r.candidate.id === card.id)?.rule).toBe('too_similar');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
