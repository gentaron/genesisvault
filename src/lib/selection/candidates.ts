/**
 * テーマ候補の生成と、記号側（決定論）の審査。
 *
 * ニューロシンボリック選定の「シンボリック」半分。ここは LLM もネットワークも
 * 使わず、同じ入力なら同じ候補・同じ特徴量を返す。
 *
 *   1. 候補を作る … 財務パルスの記号の事実 / トレンド・レーダー / テーマ残高
 *   2. 硬い規則で落とす … 禁止語・テーマの冷却期間・既出タイトルとの類似
 *   3. 柔らかい特徴量を付ける … 不足度・顕著さ・新しさ（すべて 0〜1）
 *
 * Jev（神経側）に渡すのは 2 を通ったものだけ。Choice の選択肢に落ちた候補を
 * 入れないので、Jev は規則違反の候補を「型の上で」選べない。
 */

import { bigramSimilarity } from '../agents/continuity.js';
import { THEME_KEYWORDS, type ThemePriority } from '../agents/shared.js';
import type { TrendRadar } from '../agents/trends.js';
import type { DiscoveryCard } from '../discovery/discovery.js';
import type { FinancePulse } from '../finance/pulse.js';
import type { EditorialOrigin, EditorialPitch } from './editorial.js';

export type CandidateSource = 'discovery' | 'finance' | 'tech' | 'balance' | EditorialOrigin;

export interface TopicCandidate {
  id: string;
  theme: string;
  source: CandidateSource;
  /** 具体的な場面（企画の芯）。 */
  hook: string;
  /** なぜ今日この候補が出てきたか（記号の事実・出典）。 */
  why: string[];
  requiredSource?: string;
  /** 検算済みの発見カード（source: 'discovery' のとき必ずある）。 */
  card?: DiscoveryCard;
}

export interface Rejection {
  candidate: TopicCandidate;
  rule: string;
  detail: string;
}

export interface ScoredCandidate extends TopicCandidate {
  features: { deficit: number; salience: number; novelty: number };
  symbolic: number;
}

export interface SymbolicContext {
  priority: ThemePriority[];
  /** 新しい順の過去記事（日付・タイトル・テーマ判定に使う）。 */
  recentPosts: { date: string; title: string; theme?: string }[];
  /** 公開済みの他媒体の見出し（重複除け。無くてもよい）。 */
  publishedTitles?: string[];
  forbiddenTerms: string[];
  themeCooldownDays: number;
  maxTitleSimilarity: number;
  today: string;
  /**
   * EmbeddingGemma で測った、候補ごとの既出との意味の近さ（semantic.ts）。
   * 取れなかった日は undefined で、字面（bigram）の規則だけが効く。
   */
  semantic?: Record<string, { similarity: number; nearest: string }>;
  maxSemanticSimilarity?: number;
}

// ─── 1. Candidate generation ────────────────────────────────────

/**
 * 財務の記号 → 企画の芯。左辺の記号は finance/pulse.ts の derivePredicates が出す名前。
 * 1つの記号から出る候補は1つ。数字は書かず、場面だけを置く（数字は書き手がブリーフから拾う）。
 */
export const FINANCE_RULES: { when: string; theme: string; hook: string; weight: number }[] = [
  {
    when: 'portfolio.new_high',
    theme: '投資・資産形成',
    hook: '資産の記録がいちばん高いところに来た日に、あえて何も触らないでいられるか',
    weight: 0.9,
  },
  {
    when: 'portfolio.drawdown',
    theme: '瞑想・マインドフルネス',
    hook: '高値から離れたままの画面を毎朝見るときの、呼吸と心拍の変化',
    weight: 0.9,
  },
  {
    when: 'portfolio.big_down_day',
    theme: 'ジャーナリング',
    hook: '大きく下がった日の夜に、ノートの一行目に何を書いたか',
    weight: 1.0,
  },
  {
    when: 'portfolio.big_up_day',
    theme: '自己成長',
    hook: '大きく上がった日に浮かれた自分を、次の朝どう見たか',
    weight: 0.8,
  },
  {
    when: 'portfolio.down_streak',
    theme: '瞑想・マインドフルネス',
    hook: '何日も続けて下がっている間、アプリを開く回数をどう減らしたか',
    weight: 0.85,
  },
  {
    when: 'portfolio.up_streak',
    theme: '読書',
    hook: '上がり続ける週に、相場と関係ない本を1冊読み切ってみた',
    weight: 0.6,
  },
  {
    when: 'portfolio.quiet_day',
    theme: '散歩・日常',
    hook: '相場が何も起きなかった日の、いつもより長い散歩道',
    weight: 0.4,
  },
  {
    when: 'market.risk_off',
    theme: '投資・資産形成',
    hook: '世の中が守りに入った週に、自分で決めたルールを読み返した',
    weight: 0.75,
  },
  {
    when: 'market.vol_high',
    theme: '瞑想・マインドフルネス',
    hook: '値動きが荒い日ほど、画面を閉じて5分だけ座る',
    weight: 0.7,
  },
  {
    when: 'market.rotation_new_leader',
    theme: '投資・資産形成',
    hook: '先頭を走る業種が入れ替わった週に、自分の持ち物の偏りを眺めた',
    weight: 0.65,
  },
  {
    when: 'divergence.market_up_me_down',
    theme: '投資・資産形成',
    hook: 'みんな上がっているのに自分だけ下がっている1週間',
    weight: 1.0,
  },
  {
    when: 'divergence.market_down_me_up',
    theme: '自己成長',
    hook: '外は下がっているのに自分は上がっていた週、それを実力だと思いそうになった話',
    weight: 0.9,
  },
  {
    when: 'market.bear',
    theme: '暗号資産',
    hook: '下向きの相場で、暗号資産の画面をいちばん見なかった日',
    weight: 0.5,
  },
];

/** 始めから問いと観察方法がある企画。未実施なら実験・体験の結果を創作しない。 */
const EDITORIAL_PITCHES: Record<string, [hook: string, evidence: string][]> = {
  '散歩・日常': [
    [
      '同じ距離でも日陰の道を短く感じるのはなぜか',
      '距離の近い二つの経路を地図で比べ、歩行時間と体感を区別する',
    ],
    [
      'いつもの道を逆向きにたどると、何が初めて目に入るか',
      '同じ区間の往路と復路で目印を三つずつ選び、違いを言葉にする',
    ],
    [
      '雨上がりに路面が鏡になるのはどの角度か',
      '濡れた路面を離れた位置から見比べ、光の反射で説明できる範囲を書く',
    ],
    [
      '月が地平線で大きく見えるとき、写真でも大きいのか',
      '同じ焦点距離で撮った写真の像の大きさと肉眼の印象を分ける',
    ],
  ],
  読書: [
    [
      '本の結論を先に知ると、途中で拾う反例は変わるか',
      '同じ一節について、結論を見た場合と見ない場合の読み方を場面として比較する',
    ],
    [
      '前の翻訳と新訳を一段落だけ並べると、語り手の距離はどう変わるか',
      '実在する二つの訳と該当ページを確認できる場合だけ具体例にする',
    ],
    [
      '引用したくなる一文と、章の主張を支える一文は同じか',
      '一つの章で二つの候補を選び、前後を読んで役割を分ける',
    ],
  ],
  ひとり旅: [
    [
      '駅を出る前に出口を選ぶだけで、街の印象はどう分かれるか',
      '実在する駅の公開地図で出口二つから最初の曲がり角までを比べる',
    ],
    [
      '初めての街で名所より市場を先に選ぶと、何を知れるか',
      '観光地と市場の公開案内を読み、開く時刻・来る人・道順から違いを示す',
    ],
    [
      '乗換案内の最短経路と、迷いにくい経路はなぜ違うか',
      '駅構内図で曲がる回数と案内が途切れる場所を比べ、所要時間と分ける',
    ],
  ],
  '瞑想・マインドフルネス': [
    [
      '通知に反応した瞬間と、内容を理解した瞬間は同じか',
      '音と画面を分けた身近な観察方法を示し、注意について医学的な結論は出さない',
    ],
    [
      '考えを消すことと、考えに名前を付けることはどう違うか',
      '同じ小さな心配事への二つの応答を具体例にし、効能は主張しない',
    ],
    [
      '目を閉じる前と後では、部屋の音をいくつ拾えるか',
      '短い観察で音源の数と印象を分け、未実施ならやり方のみ示す',
    ],
  ],
  ジャーナリング: [
    [
      '一行の日記を「見た事実」と「そう思った理由」に分けると何が残るか',
      '同じ出来事の二種類の記録を例示し、解釈を観察と区別する',
    ],
    [
      '一週間後に読み返すなら、感想と時刻のどちらが役に立つか',
      '同じ場面を二つの書式で記し、どんな問いに各書式が答えられるかを比べる',
    ],
    [
      '翌日の自分が読み違えないメモには、どんな前提が必要か',
      '代名詞の多い一行を対象・時刻・未確定事項が分かる書き方に直して比べる',
    ],
  ],
  自己成長: [
    [
      '素数の先頭はなぜ上限を倍にしただけで「1」に偏るのか',
      '100万以下と200万以下を同じ方法で数え、観測範囲と一般則を分ける',
    ],
    [
      '手順を覚えたことと、失敗箇所を見つけられることは同じか',
      '一つだけ条件を変えた身近な作業で、丸暗記と原因切り分けを比較する',
    ],
    [
      '道順を人に説明するつもりで歩くと、何を覚えておく必要があるか',
      '地図で距離・目印・分岐を分け、説明に必要な情報を確認する',
    ],
    [
      '抽選の見せ方を変えると、同じ確率でも選び方が違って見えるのはなぜか',
      '同じ確率を分数と具体例で示し、実際の行動についてはデータ無しに断定しない',
    ],
  ],
  'AI・テクノロジー': [
    [
      '同じ質問でも「分からなければそう言って」を足すと、AIの答えをどう検証できるか',
      '答えの分かる問いと分からない問いを用意し、正答・棄権・推測を分けて比べる',
    ],
    [
      'コピーした文章が長いとき、AIに全文を渡すより必要な節だけ渡す方が確かめやすいか',
      '一つの公開文書で同じ問いを比較し、引用箇所まで戻れるかを判定する',
    ],
    [
      '文字起こしで句読点が変わるだけで、発言の意味はどこまで変わるか',
      '自作の短い発言で二つの句読点を比較し、外部の個人データは使わない',
    ],
  ],
};

function datedWithin(today: string, date: string, maxDays: number): boolean {
  const age = daysBetween(today, date);
  return Number.isFinite(age) && age >= 0 && age <= maxDays;
}

export function generateCandidates(
  pulse: FinancePulse | null,
  radar: TrendRadar | null,
  priority: ThemePriority[],
  limit = 12,
  today = radar?.capturedAt ?? pulse?.capturedAt ?? new Date().toISOString().slice(0, 10),
  editorial: readonly EditorialPitch[] = [],
): TopicCandidate[] {
  const timely: Omit<TopicCandidate, 'id'>[] = [];
  const predicates = new Set(pulse?.capturedAt === today ? pulse.predicates : []);
  const marketRule = FINANCE_RULES.find((r) => predicates.has(r.when));
  if (marketRule && pulse) {
    timely.push({
      theme: marketRule.theme,
      source: 'finance',
      hook: marketRule.hook,
      why: [
        marketRule.when,
        ...(pulse.portfolio ? [`assetlog ${pulse.portfolio.asOf}`] : []),
        ...(pulse.market
          ? [`QAIZ ${pulse.market.generatedAt ?? pulse.capturedAt}（取得日と観測日は区別）`]
          : []),
      ],
    });
  }
  const seenTitles = new Set<string>();
  const seenUrls = new Set<string>();
  for (const signal of radar?.tech ?? []) {
    const title = signal.title.trim().replace(/\s+/g, ' ');
    const titleKey = title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
    let url: URL;
    try {
      url = new URL(signal.url);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || !titleKey || !datedWithin(today, signal.date, 3)) continue;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const urlKey = url.origin + url.pathname.replace(/\/$/, '') + url.search;
    if (seenTitles.has(titleKey) || seenUrls.has(urlKey)) continue;
    seenTitles.add(titleKey);
    seenUrls.add(urlKey);
    timely.push({
      theme: 'AI・テクノロジー',
      source: 'tech',
      hook: `「${title}」は何を示したのか。従来との差を一次資料で切り分ける`,
      why: [
        `${signal.date} / ${signal.source}`,
        url.href,
        '検証: 一次資料で主張、比較対象、限界を確認する。裏付けられない効果は書かない',
      ],
    });
    if (seenTitles.size === 2) break;
  }

  // 一巡目は各テーマ1件。候補枠が少ない日でも時事ネタで埋め切らない。
  const themes = Object.keys(EDITORIAL_PITCHES).sort(
    (a, b) =>
      (priority.find((p) => p.theme === a)?.score ?? 0) -
      (priority.find((p) => p.theme === b)?.score ?? 0),
  );
  const day = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000) || 0;
  const evergreen = [0, 1, 2, 3].flatMap((round) =>
    themes.flatMap((theme) => {
      const pitches = EDITORIAL_PITCHES[theme];
      if (round >= pitches.length) return [];
      const [hook, evidence] =
        pitches[(((day + round) % pitches.length) + pitches.length) % pitches.length];
      return [{ theme, source: 'balance' as const, hook, why: [`検証: ${evidence}`] }];
    }),
  );
  const reserve = Math.min(4, limit);
  return [
    ...evergreen.slice(0, reserve),
    ...editorial.slice(0, 5),
    ...timely,
    ...evergreen.slice(reserve),
  ]
    .slice(0, limit)
    .map((c, i) => ({ ...c, id: `c${String(i + 1).padStart(2, '0')}` }));
}

/** 発見カードを候補にする。日記の題材と競わせず、これだけで候補を作る（ADR-0026）。 */
export function discoveryCandidates(cards: readonly DiscoveryCard[], limit = 12): TopicCandidate[] {
  return cards.slice(0, limit).map((card, i) => ({
    id: `c${String(i + 1).padStart(2, '0')}`,
    theme: card.paper.theme,
    source: 'discovery',
    hook: `${card.belief.replace(/。$/, '')}。ところが、${card.finding}`,
    why: [`使い方: ${card.use}`, `限界: ${card.limit}`, card.paper.url],
    requiredSource: card.paper.url,
    card,
  }));
}

// ─── 2 + 3. Symbolic review ─────────────────────────────────────

const THEME_NAMES = new Set(Object.keys(THEME_KEYWORDS));

function themeOfTitle(title: string): string | null {
  for (const [theme, keywords] of Object.entries(THEME_KEYWORDS)) {
    if (keywords.some((kw) => title.includes(kw))) return theme;
  }
  return null;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

const SOURCE_SALIENCE: Record<CandidateSource, number> = {
  discovery: 0.9,
  finance: 0.0,
  tech: 0.55,
  balance: 0.48,
  infocollect: 0.7,
  assetlog: 0.7,
  gvkwhw: 0.7,
  fusion: 0.78,
};

export function reviewCandidates(
  candidates: TopicCandidate[],
  ctx: SymbolicContext,
): { accepted: ScoredCandidate[]; rejected: Rejection[] } {
  const accepted: ScoredCandidate[] = [];
  const rejected: Rejection[] = [];

  const scores = ctx.priority.map((p) => p.score);
  const lo = Math.min(...scores, 0);
  const hi = Math.max(...scores, 1);
  const deficitOf = (theme: string): number => {
    const p = ctx.priority.find((x) => x.theme === theme);
    if (!p || hi === lo) return 0.5;
    return 1 - (p.score - lo) / (hi - lo);
  };

  const cooled = new Set(
    ctx.recentPosts
      .filter((p) => {
        const age = daysBetween(ctx.today, p.date);
        return age >= 0 && age <= ctx.themeCooldownDays;
      })
      .map((p) => (p.theme && THEME_NAMES.has(p.theme) ? p.theme : themeOfTitle(p.title)))
      .filter(Boolean) as string[],
  );

  const pastTitles = [...ctx.recentPosts.map((p) => p.title), ...(ctx.publishedTitles ?? [])];
  // Coverage is based on observed prior publication, not on the order of seed ideas.
  const recentThemeCount = new Map<string, number>();
  for (const post of ctx.recentPosts) {
    if (!datedWithin(ctx.today, post.date, 14)) continue;
    const theme = post.theme && THEME_NAMES.has(post.theme) ? post.theme : themeOfTitle(post.title);
    if (theme) recentThemeCount.set(theme, (recentThemeCount.get(theme) ?? 0) + 1);
  }
  const seenHooks = new Set<string>();

  for (const c of candidates) {
    if (!THEME_NAMES.has(c.theme)) {
      rejected.push({ candidate: c, rule: 'unknown_theme', detail: c.theme });
      continue;
    }
    const banned = ctx.forbiddenTerms.find((t) => c.theme.includes(t) || c.hook.includes(t));
    if (banned) {
      rejected.push({ candidate: c, rule: 'forbidden_term', detail: banned });
      continue;
    }
    if (cooled.has(c.theme)) {
      rejected.push({
        candidate: c,
        rule: 'theme_cooldown',
        detail: `${ctx.themeCooldownDays}日以内に使ったテーマ`,
      });
      continue;
    }
    if (seenHooks.has(c.hook)) {
      rejected.push({ candidate: c, rule: 'duplicate_hook', detail: c.hook });
      continue;
    }
    seenHooks.add(c.hook);

    let maxSim = 0;
    let nearest = '';
    for (const t of pastTitles) {
      const s = bigramSimilarity(c.hook, t);
      if (s > maxSim) {
        maxSim = s;
        nearest = t;
      }
    }
    const sem = ctx.semantic?.[c.id];
    if (sem && ctx.maxSemanticSimilarity != null && sem.similarity >= ctx.maxSemanticSimilarity) {
      rejected.push({
        candidate: c,
        rule: 'semantic_duplicate',
        detail: `「${sem.nearest}」と意味の近さ ${Math.round(sem.similarity * 100)}%（EmbeddingGemma）`,
      });
      continue;
    }
    if (maxSim >= ctx.maxTitleSimilarity) {
      rejected.push({
        candidate: c,
        rule: 'too_similar',
        detail: `「${nearest}」と ${Math.round(maxSim * 100)}%`,
      });
      continue;
    }

    const rule = FINANCE_RULES.find((r) => c.source === 'finance' && r.hook === c.hook);
    const salience = rule ? Math.min(rule.weight, 0.55) : SOURCE_SALIENCE[c.source];
    const features = {
      // 発見カードは良い順に並んでいる。テーマの偏りは冷却期間が見るので、不足度では入れ替えない
      deficit: c.card ? 0.5 : round3(deficitOf(c.theme)),
      salience: round3(c.card ? Math.max(0, 1 - 0.15 * candidates.indexOf(c)) : salience),
      novelty: round3(1 - Math.max(maxSim, sem?.similarity ?? 0)),
    };
    accepted.push({
      ...c,
      features,
      symbolic: round3(
        0.4 * features.deficit +
          0.35 * features.salience +
          0.25 * features.novelty -
          Math.min(0.18, 0.06 * (recentThemeCount.get(c.theme) ?? 0)),
      ),
    });
  }

  accepted.sort((a, b) => b.symbolic - a.symbolic || a.id.localeCompare(b.id));
  return { accepted, rejected };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
