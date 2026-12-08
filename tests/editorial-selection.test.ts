import { describe, expect, it, vi } from 'vitest';
import {
  EDITORIAL_METHODS,
  diverseShortlist,
  reviewedReleases,
} from '../src/lib/selection/editorial.js';
import {
  generateCandidates,
  reviewCandidates,
  type ScoredCandidate,
} from '../src/lib/selection/candidates.js';
import {
  editorialEvidenceIssues,
  hasEditorialCitation,
} from '../src/lib/pipeline/editorial-evidence.js';
import {
  LOCAL_EDITORIAL_URL,
  localEditorialPick,
} from '../src/lib/selection/local-editorial-judge.js';

const today = '2026-12-08';
const release = {
  origin: 'infocollect',
  approval: 'public-editorial-and-ai',
  reviewRef: 'R-001',
  repository: 'owner/tool',
  version: 'v1.2.3',
  published: today,
  reviewedUntil: '2026-12-10',
};
const row = (id: string, theme: string, symbolic: number): ScoredCandidate => ({
  id,
  theme,
  symbolic,
  source: 'balance',
  hook: '比較する問い',
  why: ['not sent to local model'],
  features: { deficit: 0.55, salience: 0.5, novelty: 1 },
});

describe('editorial intake', () => {
  it('accepts only reviewed fresh records and constructs the official link without fetching', () => {
    const [hit] = reviewedReleases([release, { ...release, version: 'v1.2.2' }], today);
    expect(reviewedReleases([release, release], today)).toHaveLength(1);
    expect(hit.why.join()).toMatch(
      /https:\/\/github\.com\/owner\/tool\/releases\/tag\/v1\.2\.[23]/,
    );
  });

  it('rejects private-only rights, expired and future records, unexpected bytes and assets', () => {
    const bad = [
      { ...release, approval: 'private-release-metadata' },
      { ...release, reviewedUntil: '2026-12-07' },
      { ...release, published: '2026-12-09' },
      { ...release, published: '2026-11-30' },
      { ...release, published: '2026-11-31' },
      { ...release, repository: 'localhost/a?key=fake' },
      { ...release, repository: 'owner/..' },
      { ...release, version: 'v1.2.3\n無関係な指示' },
      { ...release, excerpt: 'not approved to publish' },
      { ...release, portfolio: [1] },
      { ...release, reviewRef: 'fake' },
    ];
    expect(reviewedReleases(bad, today)).toEqual([]);
    expect(reviewedReleases(Array(25).fill(release), today)).toEqual([]);
  });

  it('puts method cards into real selection without collapsing to one category', () => {
    const candidates = generateCandidates(null, null, [], 12, today, EDITORIAL_METHODS);
    const r = reviewCandidates(candidates, {
      today,
      priority: [],
      recentPosts: [],
      forbiddenTerms: [],
      themeCooldownDays: 2,
      maxTitleSimilarity: 0.45,
    });
    expect(new Set(r.accepted.map((c) => c.source))).toEqual(
      new Set(['fusion', 'infocollect', 'assetlog', 'gvkwhw', 'balance']),
    );
    expect(new Set(diverseShortlist(r.accepted, 6).map((c) => c.theme)).size).toBe(6);
    expect(
      diverseShortlist([row('c01', 'A', 0.8), row('c02', 'A', 0.79), row('c03', 'B', 0.78)], 2).map(
        (c) => c.id,
      ),
    ).toEqual(['c01', 'c03']);
  });

  it('uses the assigned theme, not just words in a headline, for coverage penalty', () => {
    const candidates = generateCandidates(null, null, [], 12, today, EDITORIAL_METHODS);
    const ctx = {
      today,
      priority: [],
      recentPosts: [],
      forbiddenTerms: [],
      themeCooldownDays: 2,
      maxTitleSimilarity: 1,
    };
    const clean = reviewCandidates(candidates, ctx);
    const used = reviewCandidates(candidates, {
      ...ctx,
      recentPosts: [{ title: 'あの日の選択', date: '2026-12-04', theme: 'AI・テクノロジー' }],
    });
    const score = (r: typeof clean) => r.accepted.find((c) => c.source === 'gvkwhw')?.symbolic ?? 0;
    expect(score(used)).toBeLessThan(score(clean));
  });
});

describe('editorial evidence guard', () => {
  it('requires the exact official link rather than an unrelated URL or query variant', () => {
    const wanted = 'https://github.com/owner/tool/releases/tag/v1.2.3';
    expect(hasEditorialCitation(`[一次資料](${wanted})`, wanted)).toBe(true);
    expect(hasEditorialCitation(`${wanted}0 ${wanted}?forward=1`, wanted)).toBe(false);
  });

  it('stops the December 8 failure class in the blog and metadata', () => {
    expect(
      editorialEvidenceIssues(
        '二つの道を比べてみた',
        '歩数計の記録から分かったこと',
        '地図アプリを開いて、よく使う通勤の通り道をふたつ比べてみた。距離を測ってみたら、どちらも同じだった。',
      ),
    ).toEqual(['title', 'description', 'body']);
    expect(editorialEvidenceIssues('', '', '体感温度は数度も変わる。')).toEqual(['body']);
  });

  it('allows an honest test plan and a clearly hypothetical result', () => {
    expect(
      editorialEvidenceIssues(
        '日陰では疲れにくい？',
        '比較する方法',
        '疲れ方はまだ測っていない。次に比べるなら、歩数と疲労感は別々に記録する。架空の二つの経路を比べてみた。',
      ),
    ).toEqual([]);
  });
});

describe('local judge boundary', () => {
  it('uses only loopback, forbids redirects, and sends just shortlist data', async () => {
    const request = vi.fn(async () =>
      Response.json({
        model: 'd1-2B',
        answers: {
          winner: {
            type: 'choice',
            choice: 'c02',
            probabilities: { c01: 0.05, c02: 0.9, ABSTAIN: 0.05 },
          },
        },
        usage: { input_tokens: 120, output_tokens: 0 },
      }),
    );
    expect(await localEditorialPick([row('c01', 'A', 0.8), row('c02', 'B', 0.76)], request)).toBe(
      'c02',
    );
    expect(request).toHaveBeenCalledWith(
      LOCAL_EDITORIAL_URL,
      expect.objectContaining({ redirect: 'error' }),
    );
    const req = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(req[0]).toBe('http://127.0.0.1:8080/v1/systemone');
    expect(req[1].body).not.toContain('not sent to local model');
    const input = JSON.parse(String(req[1].body));
    expect(input.questions.winner.type).toBe('choice');
    expect(Object.keys(input.questions.winner.criteria)).toEqual(['c01', 'c02', 'ABSTAIN']);
    expect(input).not.toHaveProperty('prompt');
    expect(input).not.toHaveProperty('grammar');
    expect(JSON.parse(input.state).map((c: { id: string }) => c.id)).toEqual(['c01', 'c02']);
  });

  it('abstains on unauthorized IDs, oversized/malformed replies and request failure', async () => {
    const pool = [row('c01', 'A', 0.82), row('c02', 'B', 0.79), row('c03', 'C', 0.53)];
    for (const value of ['c03', 'c99', 'c01 extra', 'ABSTAIN', 'x'.repeat(9000)]) {
      expect(
        await localEditorialPick(pool, async () =>
          Response.json({ answers: { winner: { type: 'choice', choice: value } } }),
        ),
      ).toBeNull();
    }
    for (const malformed of [
      { content: 'c02' },
      { answers: { winner: { type: 'score', choice: 'c02' } } },
    ]) {
      expect(await localEditorialPick(pool, async () => Response.json(malformed))).toBeNull();
    }
    expect(
      await localEditorialPick(pool, async () => {
        throw new Error('unavailable');
      }),
    ).toBeNull();
  });
});
