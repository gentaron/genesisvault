import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCardPrompt,
  buildDiscoveryBrief,
  cardProblems,
  celintPaperIds,
  checkFacts,
  citedPapers,
  type DiscoveryCard,
  hasJargon,
  makeCards,
  mergePool,
  type Paper,
  parsePapers,
  promisesMissingReason,
  shortlist,
  sourceLine,
  surpriseScore,
  unsupportedNumbers,
} from '../src/lib/discovery/discovery';
import { editorialEvidenceIssues } from '../src/lib/pipeline/editorial-evidence';
import { discoveryCandidates, reviewCandidates } from '../src/lib/selection/candidates';
import { buildSelectionBrief, type SelectionResult } from '../src/lib/selection/select';

const generateObject = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/ai/generate.js', () => ({ generateWithFallback: generateObject }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// arXiv:2612.38654 の題名と要旨（CC0）から抜粋
const paper: Paper = {
  url: 'https://arxiv.org/abs/2612.38654',
  title: 'Replications and specification range analyses with selectively blinded AI agents',
  abstract:
    'Published scientific findings often reflect one of many defensible ways to analyse the same data. Here we use AI agents to reanalyse 166 studies in the social and behavioural sciences, providing only the hypothesis and the data. At the 5% level, 92% of published results were significant, against 68% of Neutral and 96% of Pro analyses. Contra analyses overturned the statistical significance of nearly all published findings. However, providing agents with the original article shifted their estimates towards those published.',
  published: '2026-12-23',
  theme: '社会・経済',
};
const card: DiscoveryCard = {
  paper,
  who: 'AI エージェントが、社会科学と行動科学の166本の研究のデータを分析し直した。',
  belief: '論文に「有意な差があった」と書いてあれば、確かな事実だと思いがち。',
  finding: '166本の研究を中立に分析し直すと、「有意」は92%から68%に下がった。',
  why: '同じデータでも、正当な分析の仕方がいくつもあるから。',
  use: 'ニュースで研究を見たら、別の人が分析し直した結果があるかを1つ探す。',
  limit: '社会科学と行動科学の研究だけが対象。',
  quote:
    'At the 5% level, 92% of published results were significant, against 68% of Neutral and 96% of Pro analyses.',
  whyQuote:
    'Published scientific findings often reflect one of many defensible ways to analyse the same data.',
};

const entry = (id: string, abstract = paper.abstract, category = 'econ.GN') =>
  `<entry><id>http://arxiv.org/abs/${id}v2</id><title>A &amp; B</title><published>2026-12-23T00:00:00Z</published><summary>${abstract}</summary><category term="${category}"/></entry>`;

describe('要旨を集めて絞る', () => {
  it('版番号を外し、分野からテーマを決め、短すぎる要旨は捨てる', () => {
    const [p, ...rest] = parsePapers(`<feed>${entry('2612.38654')}${entry('2612.00001', 'short')}`);
    expect(p).toMatchObject({ url: paper.url, title: 'A & B', theme: '社会・経済' });
    expect(rest).toHaveLength(0);
  });

  it('数字と意外さの両方がある要旨だけ残し、医療や攻撃手法は扱わない', () => {
    expect(surpriseScore(paper)).toBeGreaterThan(0);
    expect(surpriseScore({ ...paper, abstract: paper.abstract.replace(/\d+%/g, 'many') })).toBe(0);
    expect(surpriseScore({ ...paper, abstract: `${paper.abstract} patients` })).toBe(0);
    expect(surpriseScore({ ...paper, title: 'Jailbreaking models' })).toBe(0);
  });

  it('AI の話は1年、ほかは10年まで。暮らしとの接点が無い要旨は使わない', () => {
    const at = (published: string, theme: string) =>
      shortlist([{ ...paper, published, theme }], new Set(), '2026-12-30');
    expect(at('2025-01-01', 'AI・テクノロジー')).toHaveLength(0);
    expect(at('2018-01-01', '社会・経済')).toHaveLength(1);
    const dry = 'However, accuracy rose by 12% on the held-out set.';
    expect(surpriseScore({ ...paper, abstract: dry })).toBe(0);
  });

  it('使った論文を除き、1つのテーマに偏らせない', () => {
    const many = ['1', '2', '3'].map((n) => ({ ...paper, url: `${paper.url}${n}` }));
    const other = { ...paper, url: 'https://arxiv.org/abs/2612.11111', theme: '科学・発見' };
    expect(
      shortlist([...many, other], new Set([many[0].url]), '2026-12-30', 2)
        .map((p) => p.theme)
        .sort(),
    ).toEqual(['社会・経済', '科学・発見'].sort());
  });

  it('CELINT からは論文の番号だけを受け取り、鍵が無ければ通信しない', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        items: [
          { title: '秘密の見出し', url: 'https://arxiv.org/abs/2612.38654' },
          { url: 'https://example.com/news' },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    expect(await celintPaperIds({})).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    const env = { CELINT_FRONTIER_URL: 'https://celint.example/api/frontier', CELINT_KEY: 'k' };
    expect(await celintPaperIds(env)).toEqual(['2612.38654']);
  });
});

describe('検算', () => {
  it('正しいカードは通る', () => {
    expect(cardProblems(card)).toEqual([]);
  });

  it('作った引用・作った数字・数字の無い発見を捨てる', () => {
    expect(cardProblems({ ...card, quote: `${card.quote} It changes everything.` })).toHaveLength(
      1,
    );
    expect(cardProblems({ ...card, finding: '「有意」は92%から41%に下がった。' })[0]).toContain(
      '41',
    );
    expect(
      cardProblems({ ...card, who: 'AI が分析した。', finding: '「有意」は大きく減った。' }),
    ).toEqual(['発見に数字が無い']);
  });

  it('丸め・差・残り・割は許し、資料に無い数字だけを返す', () => {
    const src = 'rose from 52.5% to 71.0% among 28,557 sessions';
    expect(
      unsupportedNumbers('約53%から71%へ、18.5ポイント増えた。残りは29%。7割だ。', src),
    ).toEqual([]);
    expect(unsupportedNumbers('28,557回のうち、約2万9千回', src)).toEqual([]);
    expect(unsupportedNumbers('3人に2人、84%が答えた', src)).toEqual(['84']);
    expect(unsupportedNumbers('たとえば1000人いたら、525人だ。', src)).toEqual([]);
    expect(unsupportedNumbers('出典: https://arxiv.org/abs/2612.38654', src)).toEqual([]);
  });

  it('LLM が返したカードのうち、検算を通ったものだけを使う', async () => {
    const { paper: _, ...body } = card;
    generateObject.mockResolvedValue({
      value: {
        cards: [
          { ...body, id: 'P1' },
          { ...body, id: 'P9' },
          { ...body, id: 'P2', finding: '99.9%が誤りだった。' },
        ],
      },
    });
    const notes: string[] = [];
    const second = { ...paper, url: 'https://arxiv.org/abs/2612.22222' };
    expect(await makeCards([paper, second], notes)).toEqual([card]);
    expect(notes.join()).toContain('99.9');
    generateObject.mockRejectedValue(new Error('down'));
    expect(await makeCards([paper], notes)).toEqual([]);
    expect(buildCardPrompt([paper])).toContain(paper.abstract);
  });

  it('根拠の文が要旨に無い「理由」は、理由として渡さない', async () => {
    const { paper: _, ...body } = card;
    generateObject.mockResolvedValue({
      value: {
        cards: [
          { ...body, id: 'P1', whyQuote: 'Because the brain takes shortcuts when answers appear.' },
        ],
      },
    });
    const [made] = await makeCards([paper], []);
    expect(made.why).toContain('示されていない');
  });

  it('統計の記号を見つけ、普通の英字や数字は通す', () => {
    for (const t of ['効果は小さい（g = 0.08）', '0.75標準偏差の差', 'p<0.05', '95%信頼区間'])
      expect(hasJargon(t)).toBe(true);
    for (const t of ['AIなら86%', '39件の研究、839人', 'GPT-5 は 3 回'])
      expect(hasJargon(t)).toBe(false);
  });

  it('在庫から、記事にしたもの・古いもの・重複を落とす', () => {
    const old = {
      ...card,
      paper: { ...paper, url: 'https://arxiv.org/abs/1501.00001', published: '2015-01-01' },
    };
    const next = { ...card, paper: { ...paper, url: 'https://arxiv.org/abs/2612.22222' } };
    expect(mergePool([card], [card, old, next], new Set(), '2026-12-30')).toEqual([card, next]);
    expect(mergePool([card], [next], new Set([paper.url]), '2026-12-30')).toEqual([next]);
  });
});

describe('校閲', () => {
  const body =
    '人間の分析者が調べ直すと、68%に下がった。ここからはわたしの読みだけど、油断だと思う。';

  it('記事に実在する箇所の指摘だけを数える', async () => {
    generateObject.mockResolvedValue({
      value: {
        issues: [
          { quote: '人間の分析者が調べ直す', problem: '調べたのは AI' },
          { quote: '記事に無い文を指摘した', problem: '捏造' },
          { quote: 'ここからはわたしの読みだけど、', problem: '資料に無い' },
        ],
      },
    });
    expect(await checkFacts('題名', body, card)).toEqual([
      { quote: '人間の分析者が調べ直す', problem: '調べたのは AI' },
    ]);
  });

  it('突き合わせができなければ、合格ではなく null を返す', async () => {
    generateObject.mockRejectedValue(new Error('down'));
    expect(await checkFacts('題名', body, card)).toBeNull();
  });

  it('資料に無い「理由」を題名で約束させない', () => {
    const noReason = { ...card, why: '理由は要旨では示されていない' };
    expect(promisesMissingReason('68%が96%に跳ね上がる理由', noReason)).toBe(true);
    expect(promisesMissingReason('68%が96%に跳ね上がる', noReason)).toBe(false);
    expect(promisesMissingReason('68%が96%に跳ね上がる理由', card)).toBe(false);
  });
});

describe('選定と執筆への受け渡し', () => {
  const candidate = discoveryCandidates([card])[0];

  it('候補は思い込みと結果の差を見出しにし、一次資料を必ず持つ', () => {
    expect(candidate.hook).toContain('ところが');
    expect(candidate.requiredSource).toBe(paper.url);
    const { accepted } = reviewCandidates([candidate], {
      priority: [],
      recentPosts: [],
      forbiddenTerms: ['貯金'],
      themeCooldownDays: 2,
      maxTitleSimilarity: 0.6,
      today: '2026-12-30',
    });
    expect(accepted).toHaveLength(1);
    const brief = buildSelectionBrief({
      winner: { ...accepted[0], neural: null, final: 1 },
    } as SelectionResult);
    expect(brief).toContain(buildDiscoveryBrief(card));
  });

  it('良い順に並んだカードの順番を、テーマの偏りで入れ替えない', () => {
    const second = {
      ...card,
      paper: { ...paper, url: 'https://arxiv.org/abs/2612.22222', theme: '科学・発見' },
      finding: '別の研究では68%だった。',
    };
    const { accepted } = reviewCandidates(discoveryCandidates([card, second]), {
      priority: [
        { theme: '社会・経済', score: 90 },
        { theme: '科学・発見', score: 0 },
      ],
      recentPosts: [],
      forbiddenTerms: [],
      themeCooldownDays: 2,
      maxTitleSimilarity: 0.6,
      today: '2026-12-30',
    });
    expect(accepted.map((c) => c.id)).toEqual(['c01', 'c02']);
  });

  it('研究した人の行為は書けるが、自分がやったとは書けない', () => {
    const theirs = '研究チームは166本を分析し、結果を比較した。';
    expect(editorialEvidenceIssues('', '', theirs, true)).toEqual([]);
    expect(editorialEvidenceIssues('', '', theirs)).toEqual(['body']);
    for (const mine of ['わたしは研究を自分で検証した。', '手元で試した。', '私が比べてみた。']) {
      expect(editorialEvidenceIssues('', '', mine, true)).toEqual(['body']);
    }
    const general = '367人を3つに分けて比較した。わたしたちが前に調べたことも同じだ。';
    expect(editorialEvidenceIssues('', '', general, true)).toEqual([]);
  });

  it('出典の行に、査読前かもしれないことを書く', () => {
    expect(sourceLine(card)).toContain(paper.url);
    expect(sourceLine(card)).toContain('査読前');
    expect(citedPapers([`本文。${sourceLine(card)}`, 'https://arxiv.org/abs/x'])).toEqual(
      new Set([paper.url]),
    );
  });
});
