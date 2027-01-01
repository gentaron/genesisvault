/**
 * 何を売ってよいかを決める唯一の場所（ADR-0024 / INV-027）。
 *
 * 判断は deny-by-default。確認者・確認日・期限・証拠の4つが揃った項目だけを
 * 「確認済み」とみなし、1つでも欠けた商品は売らない。`cleared` にできるのは
 * 所有者（人間）だけで、AI やスクリプトは書き換えない。
 *
 * JSON ではなく TypeScript に置くのは、この設定がブラウザ・Netlify・Vercel・
 * テストの4か所から同じ書き方で読まれ、型で検査したいため。
 *
 * @module api/_lib/commerce
 */

export interface Clearance {
  status: 'unverified' | 'cleared' | 'blocked';
  reviewer: string | null;
  /** YYYY-MM-DD */
  reviewedAt: string | null;
  /** YYYY-MM-DD。期限の無い確認は認めない */
  expiresAt: string | null;
  /** 契約番号・規約の URL と確認日など。個人情報や原本は書かない（公開リポジトリ） */
  evidence: string[];
  note: string;
}

/** 有料で売る前に、運営者として済ませておくこと */
export const OPERATOR_CHECKS = [
  'work_authorization',
  'business_registration',
  'payments_regulation',
  'tax',
  'consumer_terms',
  'privacy',
  'sanctions',
  'hosting_terms',
] as const;
export type OperatorCheck = (typeof OPERATOR_CHECKS)[number];

export interface Product {
  id: string;
  /** testnet-sample は価値の無いテスト用トークンだけで動く見本 */
  kind: 'testnet-sample' | 'commercial';
  title: string;
  description: string;
  /** USDC の最小単位（1 USDC = 1000000） */
  amount: string;
  checks: Record<string, Clearance>;
}

export interface CommerceConfig {
  /** 全記事を無料で公開する。false に戻すと、最新2本だけ無料の形に戻る（ADR-0025） */
  articlesFree: boolean;
  /** 旧ペイウォール（Ethereum 本番の 3 USDC）の新規販売 */
  paywallSalesOpen: boolean;
  operator: Record<OperatorCheck, Clearance>;
  /** 販売を確認済みの国（ISO 3166-1 alpha-2）。空なら、どこにも売らない */
  salesRegions: string[];
  products: Product[];
}

function unverified(note: string): Clearance {
  return {
    status: 'unverified',
    reviewer: null,
    reviewedAt: null,
    expiresAt: null,
    evidence: [],
    note,
  };
}

export const commerce: CommerceConfig = {
  articlesFree: true,
  paywallSalesOpen: false,
  operator: {
    work_authorization: unverified('運営する国で、この副収入を得てよい資格があるか'),
    business_registration: unverified('事業登録が要るか。要るなら登録済みか'),
    payments_regulation: unverified('暗号資産での代金受け取りに許可・届出が要るか'),
    tax: unverified('所得の申告と、売り先の国の消費税・VAT'),
    consumer_terms: unverified('販売者情報・利用規約・返金方針の掲示'),
    privacy: unverified('購入記録の扱いと保存期間の告知'),
    sanctions: unverified('制裁対象に売らない手順'),
    hosting_terms: unverified('置き場所と決済事業者の規約が、この販売を許すか'),
  },
  salesRegions: [],
  products: [
    {
      id: 'testnet-sample',
      kind: 'testnet-sample',
      title: 'x402 testnet sample',
      description: 'Fixed sample data for testing x402 on Base Sepolia. No monetary value.',
      amount: '10000',
      checks: {},
    },
    {
      id: 'research-brief',
      kind: 'commercial',
      title: '独自研究ブリーフ',
      description: '選別した独自研究の要約と一次資料への参照。',
      amount: '2000000',
      checks: {
        source_rights: unverified('元情報の権利と引用の範囲'),
        model_output_rights: unverified('使ったモデルの規約が、出力の販売を許すか'),
        ai_disclosure: unverified('AI が書いたことの表示'),
        human_review: unverified('人間による内容の確認'),
      },
    },
    {
      id: 'article-digest',
      kind: 'commercial',
      title: '記事の構造化要約',
      description: '権利を確認した記事だけを、機械で読める形にしたもの。',
      amount: '50000',
      checks: {
        source_rights: unverified('記事ごとの権利。公開リポジトリの本文そのものは売らない'),
        model_output_rights: unverified('使ったモデルの規約が、出力の販売を許すか'),
        ai_disclosure: unverified('AI が書いたことの表示'),
      },
    },
  ],
};

const DAY_MS = 86_400_000;

/**
 * 1件の最低価格（0.01 USDC）。本番の決済代行は月1,000件を超えると1件 0.001 USDC なので、
 * 最安の商品でも手数料の10倍を受け取る。商品は作り置きだけで、買われるたびの計算費は無い。
 */
export const SETTLEMENT_FEE = 1_000n;
export const MIN_AMOUNT = 10_000n;

export const productAmount = (amount: string) => (/^\d{1,18}$/.test(amount) ? BigInt(amount) : 0n);

function parseDay(value: string | null): number {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : Number.NaN;
}

export function isCleared(clearance: Clearance, now: number): boolean {
  return (
    clearance.status === 'cleared' &&
    Boolean(clearance.reviewer?.trim()) &&
    clearance.evidence.some((item) => item.trim()) &&
    parseDay(clearance.reviewedAt) <= now &&
    // 期限日の終わりまで有効。NaN との比較は false なので、読めない日付は通らない
    parseDay(clearance.expiresAt) + DAY_MS > now
  );
}

export interface GateResult {
  ok: boolean;
  blockers: string[];
}

export function evaluateProduct(
  config: CommerceConfig,
  productId: string,
  now: number,
): GateResult {
  const product = config.products.find((item) => item.id === productId);
  if (!product) return { ok: false, blockers: ['unknown_product'] };
  if (product.kind === 'testnet-sample') return { ok: true, blockers: [] };

  const blockers = OPERATOR_CHECKS.filter((id) => !isCleared(config.operator[id], now)).map(
    (id) => `operator:${id}`,
  );
  const checks = Object.entries(product.checks);
  if (checks.length === 0) blockers.push('product:no_checks');
  for (const [id, clearance] of checks) {
    if (!isCleared(clearance, now)) blockers.push(`product:${id}`);
  }
  if (config.salesRegions.length === 0) blockers.push('no_sales_region');
  if (productAmount(product.amount) < MIN_AMOUNT) blockers.push('product:price_below_floor');
  return { ok: blockers.length === 0, blockers };
}

/** 買い手の国に売ってよいか。国が分からなければ売らない */
export function sellsTo(config: CommerceConfig, country: string | undefined): boolean {
  return Boolean(country) && config.salesRegions.includes(String(country).toUpperCase());
}

/** 鍵なしで読める記事か。index は新しい順（0 が最新）。画面と API の両方がこれで決める。 */
export function isFreeArticle(index: number): boolean {
  return commerce.articlesFree || index < 2;
}
