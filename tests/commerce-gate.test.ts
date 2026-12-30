import { describe, expect, it } from 'vitest';
import {
  type Clearance,
  type CommerceConfig,
  commerce,
  evaluateProduct,
  isCleared,
  MIN_AMOUNT,
  OPERATOR_CHECKS,
  SETTLEMENT_FEE,
  sellsTo,
} from '../api/_lib/commerce';

const NOW = Date.parse('2026-12-29T00:00:00Z');

const cleared: Clearance = {
  status: 'cleared',
  reviewer: 'owner',
  reviewedAt: '2026-12-01',
  expiresAt: '2027-06-01',
  evidence: ['contract-001'],
  note: '',
};

/** 所有者がすべて確認し終えた、という架空の状態。 */
function fullyCleared(): CommerceConfig {
  const operator = Object.fromEntries(OPERATOR_CHECKS.map((id) => [id, cleared]));
  return {
    articlesFree: true,
    paywallSalesOpen: false,
    operator: operator as CommerceConfig['operator'],
    salesRegions: ['XX'],
    products: [
      {
        id: 'brief',
        kind: 'commercial',
        title: 'brief',
        description: 'brief',
        amount: '1000000',
        checks: { rights: cleared },
      },
    ],
  };
}

describe('isCleared', () => {
  it('証拠・確認者・確認日・期限が揃ったときだけ通す', () => {
    expect(isCleared(cleared, NOW)).toBe(true);
  });

  it.each([
    ['状態が未確認', { status: 'unverified' }],
    ['確認者が無い', { reviewer: null }],
    ['証拠が無い', { evidence: [] }],
    ['証拠が空文字だけ', { evidence: [' '] }],
    ['確認日が読めない', { reviewedAt: 'きのう' }],
    ['確認日が未来', { reviewedAt: '2027-01-01' }],
    ['期限が無い', { expiresAt: null }],
    ['期限が切れている', { expiresAt: '2026-12-28' }],
  ])('%s なら通さない', (_name, patch) => {
    expect(isCleared({ ...cleared, ...patch } as Clearance, NOW)).toBe(false);
  });
});

describe('evaluateProduct', () => {
  it('テストネットの見本は、金銭価値が無いので販売許可を要求しない', () => {
    expect(evaluateProduct(commerce, 'testnet-sample', NOW)).toEqual({ ok: true, blockers: [] });
  });

  it('知らない商品は止める', () => {
    expect(evaluateProduct(commerce, 'nope', NOW)).toEqual({
      ok: false,
      blockers: ['unknown_product'],
    });
  });

  it('全部確認済みで、価格が下限以上のときだけ売れる', () => {
    expect(evaluateProduct(fullyCleared(), 'brief', NOW)).toEqual({ ok: true, blockers: [] });
  });

  it.each(['9999', '0', '-1', '0.5', ''])('価格 %s は下限を割るので売らない', (amount) => {
    const config = fullyCleared();
    config.products[0].amount = amount;
    expect(evaluateProduct(config, 'brief', NOW).blockers).toEqual(['product:price_below_floor']);
  });

  it('下限の価格でも、決済の手数料の10倍を受け取る', () => {
    expect(MIN_AMOUNT).toBe(SETTLEMENT_FEE * 10n);
  });

  it('国が分からない、または売り先に無ければ売らない', () => {
    const config = { ...fullyCleared(), salesRegions: ['JP'] };
    expect(sellsTo(config, 'jp')).toBe(true);
    expect(sellsTo(config, 'US')).toBe(false);
    expect(sellsTo(config, undefined)).toBe(false);
    expect(sellsTo(commerce, 'JP')).toBe(false);
  });

  it('運営側の確認が1つ欠けたら、その名前を理由に出す', () => {
    const config = fullyCleared();
    config.operator.work_authorization = { ...cleared, status: 'unverified' };
    expect(evaluateProduct(config, 'brief', NOW).blockers).toContain('operator:work_authorization');
  });

  it('商品側の確認が1つも無い販売商品は通さない', () => {
    const config = fullyCleared();
    config.products[0].checks = {};
    expect(evaluateProduct(config, 'brief', NOW).blockers).toContain('product:no_checks');
  });

  it('販売地域が空なら通さない', () => {
    const config = fullyCleared();
    config.salesRegions = [];
    expect(evaluateProduct(config, 'brief', NOW).blockers).toContain('no_sales_region');
  });
});

describe('出荷時の設定', () => {
  it('本番の暗号資産の新規販売は閉じている', () => {
    expect(commerce.paywallSalesOpen).toBe(false);
  });

  it('販売商品は1つも開いていない', () => {
    const open = commerce.products
      .filter((product) => product.kind === 'commercial')
      .filter((product) => evaluateProduct(commerce, product.id, NOW).ok);
    expect(open).toEqual([]);
  });
});
