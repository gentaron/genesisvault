/**
 * Editorial trust boundary. Only checked-in methods, synthetic examples, and
 * explicitly reviewed public release records may enter this lane. No upstream
 * body, live account data, MCP token, market API or URL is fetched here.
 */
export type EditorialOrigin = 'infocollect' | 'assetlog' | 'gvkwhw' | 'fusion';
export type EditorialPitch = {
  source: EditorialOrigin;
  theme: string;
  hook: string;
  why: string[];
  requiredSource?: string;
};
type ApprovedRelease = {
  repository: string;
  version: string;
  published: string;
  reviewedUntil: string;
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;
function validDay(v: unknown): v is string {
  if (typeof v !== 'string' || !ISO.test(v)) return false;
  const date = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(+date) && date.toISOString().slice(0, 10) === v;
}
function isReviewedRelease(v: unknown, today: string): v is ApprovedRelease {
  if (!v || typeof v !== 'object' || !validDay(today)) return false;
  const r = v as Record<string, unknown>;
  return (
    Object.keys(r).length === 7 &&
    r.origin === 'infocollect' &&
    r.approval === 'public-editorial-and-ai' &&
    typeof r.reviewRef === 'string' &&
    /^R-[A-Z0-9-]{3,32}$/.test(r.reviewRef) &&
    typeof r.repository === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(r.repository) &&
    typeof r.version === 'string' &&
    /^v?\d{1,6}(?:\.\d{1,6}){1,3}(?:[-.][A-Za-z0-9]{1,12})?$/.test(r.version) &&
    validDay(r.published) &&
    validDay(r.reviewedUntil) &&
    r.published <= today &&
    r.reviewedUntil >= today &&
    Date.parse(today) - Date.parse(r.published) <= 7 * 86_400_000
  );
}
export function reviewedReleases(bundle: unknown, today: string): EditorialPitch[] {
  if (!Array.isArray(bundle) || bundle.length > 24) return [];
  const seen = new Set<string>();
  return bundle
    .filter((v) => isReviewedRelease(v, today))
    .sort(
      (a, b) =>
        b.published.localeCompare(a.published) ||
        a.repository.localeCompare(b.repository) ||
        a.version.localeCompare(b.version),
    )
    .flatMap((r): EditorialPitch[] => {
      const key = r.repository.toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      const official = `https://github.com/${r.repository}/releases/tag/${r.version}`;
      return [
        {
          source: 'fusion',
          requiredSource: official,
          theme: 'AI・テクノロジー',
          hook: `${r.repository} ${r.version}の公開は、実際に使えるようになったことまで示すのか`,
          why: [
            `InfoCollectの審査済みメタデータ: ${r.published} / ${official}`,
            'GVKWHWの検証方法: 発表・入手・実行確認は別。更新の存在から性能や利用可否を推定しない。',
          ],
        },
      ];
    })
    .slice(0, 2);
}
export const EDITORIAL_METHODS: readonly EditorialPitch[] = [
  {
    source: 'fusion',
    theme: 'AI・テクノロジー',
    hook: '日本語と英語のFAQで条件が食い違うとき、AIは流暢に答えるよりどこで止まるべきか',
    why: [
      'InfoCollect ORACLEの架空ケース: 回答可能・言語間の不一致・根拠なしの3状態。実顧客や実運用を扱わない。',
      'GVKWHWの確認方法: 答えの見た目でなく根拠に戻れるかを確かめる。一対の架空FAQと、答える／保留する条件を示す。',
    ],
  },
  {
    source: 'assetlog',
    theme: '投資・資産形成',
    hook: 'リスク表で未分類の資産をゼロ扱いすると、何を見誤るのか',
    why: [
      'Assetlogの方法: 未分類は推定値で埋めず、計算対象から外してカバー率を示す。',
      '架空の10件中8件だけ分類できる表を使い、残り2件が無リスクとは限らない理由を説明。実残高・銘柄・運用助言は扱わない。',
    ],
  },
  {
    source: 'infocollect',
    theme: '自己成長',
    hook: '答えが似ていても、根拠がない場合と二つの資料が食い違う場合は同じか',
    why: [
      'InfoCollect ORACLEの架空デモでは「根拠なし」と「日英の不一致」は別。',
      '自作の短い案内を例に、前者は確認先を示し、後者は両方の条件を示して保留する違いを書き分ける。',
    ],
  },
  {
    source: 'gvkwhw',
    theme: 'AI・テクノロジー',
    hook: 'AIモデルの発表日と、手元で試せる日はなぜ一致しないか',
    why: [
      'GVKWHW カード place-models-on-release-stages（CC BY 4.0、Genesis Vault / Mina Eureka）。出典: https://note.com/gensnotes/n/n685c31912508',
      '発表・提供開始・公開重み・手元での動作確認を分ける。既存記事の焼き直しにせず、段階ごとの確認手順を答えにする。',
    ],
  },
  {
    source: 'fusion',
    theme: 'ジャーナリング',
    hook: '観測メモで「何も起きなかった」と「今日は確認できなかった」を分けると何が残るか',
    why: [
      'InfoCollectの観測とAssetlogのカバー率の考え方を、実データなしの記録例に応用。',
      '測定できたゼロと欠測の二行を同じ書式で比べ、翌日どこを確認すべきかを示す。',
    ],
  },
];

/** A diverse jury sees one candidate per theme first, then fills remaining slots. */
export function diverseShortlist<T extends { theme: string }>(
  ranked: readonly T[],
  limit: number,
): T[] {
  const themes = new Set<string>();
  const primary: T[] = [];
  const rest: T[] = [];
  for (const candidate of ranked) {
    if (themes.has(candidate.theme)) rest.push(candidate);
    else {
      themes.add(candidate.theme);
      primary.push(candidate);
    }
  }
  return [...primary, ...rest].slice(0, limit);
}
