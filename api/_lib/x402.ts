/**
 * x402 v2（exact / EIP-3009）の受け口。
 *
 * ネットワークとトークンの組は定数で、環境変数からは差し替えられない。どちらを使うかは
 * 商品の種類で決まり、本番は `commerce.ts` の確認が揃った商品だけが届く（INV-027）。
 * 秘密鍵は持たない。署名の検証と送金は外部の facilitator が行う。
 *
 * 順番は仕様の authorization フロー: 検証 → 商品の用意 → 決済 → 引き渡し。
 * 用意に失敗した人へ請求しないために、決済は必ず最後にする。
 *
 * 仕様: https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md
 *
 * @module api/_lib/x402
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CounterConfig } from './views';

export interface Network {
  network: string;
  /** そのネットワークの USDC */
  asset: string;
  /** USDC の EIP-712 ドメイン名。テストネットと本番で違う */
  assetName: string;
  facilitator: string;
  maxTimeoutSeconds: number;
  testnet: boolean;
}

/** Base Sepolia。トークンに金銭価値は無い */
export const TESTNET: Network = {
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  assetName: 'USDC',
  facilitator: 'https://x402.org/facilitator',
  maxTimeoutSeconds: 60,
  testnet: true,
};

/** Base 本番。facilitator は CDP で、鍵による認証が要る（cdp-auth.ts） */
export const MAINNET: Network = {
  network: 'eip155:8453',
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  assetName: 'USD Coin',
  facilitator: 'https://api.cdp.coinbase.com/platform/v2/x402',
  maxTimeoutSeconds: 60,
  testnet: false,
};

/** HTTP トランスポート仕様が勧めるヘッダー1本の上限 */
const MAX_HEADER_BYTES = 8190;
const CLOCK_SKEW_SECONDS = 30;
/** 決済後に応答だけ失われた人が、同じ支払いで取り直せる時間 */
const REDELIVERY_MS = 10 * 60_000;
/** 台帳の保存期間。過ぎると Redis が自動で消す */
export const LEDGER_TTL_SECONDS = 30 * 86_400;

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Uint = z.string().regex(/^\d{1,78}$/);

const PayloadSchema = z.object({
  x402Version: z.literal(2),
  accepted: z.object({
    scheme: z.literal('exact'),
    network: z.string(),
    amount: Uint,
    asset: Address,
    payTo: Address,
    maxTimeoutSeconds: z.number().int(),
    extra: z.record(z.string(), z.unknown()).optional(),
  }),
  payload: z.object({
    signature: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
    authorization: z.object({
      from: Address,
      to: Address,
      value: Uint,
      validAfter: Uint,
      validBefore: Uint,
      nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    }),
  }),
});
export type PaymentPayload = z.infer<typeof PayloadSchema>;
export type PaymentRequirements = PaymentPayload['accepted'];

export function paymentRequirements(
  amount: string,
  payTo: string,
  on: Network = TESTNET,
): PaymentRequirements {
  return {
    scheme: 'exact',
    network: on.network,
    amount,
    asset: on.asset,
    payTo,
    maxTimeoutSeconds: on.maxTimeoutSeconds,
    extra: { name: on.assetName, version: '2' },
  };
}

// ─── Facilitator ───────────────────────────────────────────────

const VerifySchema = z.object({
  isValid: z.boolean(),
  invalidReason: z.string().optional(),
  payer: z.string().optional(),
});
const SettleSchema = z.object({
  success: z.boolean(),
  errorReason: z.string().optional(),
  payer: z.string().optional(),
  transaction: z.string(),
  network: z.string(),
});

export interface Facilitator {
  verify(
    payment: unknown,
    requirements: PaymentRequirements,
  ): Promise<z.infer<typeof VerifySchema>>;
  settle(
    payment: unknown,
    requirements: PaymentRequirements,
  ): Promise<z.infer<typeof SettleSchema>>;
}

export function httpFacilitator(
  url: string = TESTNET.facilitator,
  authorize?: (method: string, url: string) => string,
): Facilitator {
  async function call(path: string, payment: unknown, requirements: PaymentRequirements) {
    const target = `${url}/${path}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authorize) headers.Authorization = authorize('POST', target);
    const response = await fetch(target, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        x402Version: 2,
        paymentPayload: payment,
        paymentRequirements: requirements,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(path === 'settle' ? 20_000 : 8_000),
    });
    // 失敗の理由は 4xx の本文に入って届くことがある。形はスキーマで検査する
    // 認証と回数制限の失敗は支払いの良し悪しではないので、5xx と同じく例外にする
    if (response.status >= 500 || [401, 403, 429].includes(response.status))
      throw new Error(`facilitator ${path}: ${response.status}`);
    return response.json();
  }
  return {
    verify: async (payment, req) => VerifySchema.parse(await call('verify', payment, req)),
    settle: async (payment, req) => SettleSchema.parse(await call('settle', payment, req)),
  };
}

// ─── 台帳 ──────────────────────────────────────────────────────

export interface LedgerRecord {
  state: 'pending' | 'settled' | 'unknown';
  productId: string;
  orderId: string;
  /** 支払いヘッダーのハッシュ。財布の住所は保存しない */
  proof: string;
  at: number;
  transaction?: string;
}

export interface Ledger {
  get(id: string): Promise<LedgerRecord | null>;
  /** 早い者勝ちで1件だけ記録する。先客がいれば false */
  claim(id: string, record: LedgerRecord): Promise<boolean>;
  update(id: string, record: LedgerRecord): Promise<void>;
  release(id: string): Promise<void>;
}

export const RecordSchema = z.object({
  state: z.enum(['pending', 'settled', 'unknown']),
  productId: z.string(),
  orderId: z.string(),
  proof: z.string(),
  at: z.number(),
  transaction: z.string().optional(),
});

/** Upstash / Vercel KV の REST API に置く台帳。接続情報はアクセスカウンタと共用。 */
export function redisLedger(config: CounterConfig): Ledger {
  async function command(...args: string[]): Promise<unknown> {
    const response = await fetch(config.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`ledger responded ${response.status}`);
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (body.error || body.result === undefined) throw new Error('ledger command failed');
    return body.result;
  }
  const key = (id: string) => `gv:x402:${id}`;
  const ttl = String(LEDGER_TTL_SECONDS);
  return {
    async get(id) {
      const value = await command('GET', key(id));
      return value === null ? null : RecordSchema.parse(JSON.parse(String(value)));
    },
    async claim(id, record) {
      const result = await command('SET', key(id), JSON.stringify(record), 'NX', 'EX', ttl);
      return result === 'OK';
    },
    async update(id, record) {
      await command('SET', key(id), JSON.stringify(record), 'EX', ttl);
    },
    async release(id) {
      await command('DEL', key(id));
    },
  };
}

// ─── 支払いの処理 ──────────────────────────────────────────────

export interface PaymentResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface PaymentRequest {
  header: string | undefined;
  productId: string;
  resource: { url: string; description: string };
  requirements: PaymentRequirements;
  facilitator: Facilitator;
  ledger: Ledger;
  now: () => number;
  deliver: () => Promise<unknown>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const toHeader = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 提示した条件と1つでも違えば理由を返す。合っていれば null */
function mismatch(payment: PaymentPayload, want: PaymentRequirements, now: number): string | null {
  const { accepted } = payment;
  const { authorization } = payment.payload;
  const seconds = BigInt(Math.floor(now / 1000));
  const latest = seconds + BigInt(want.maxTimeoutSeconds + CLOCK_SKEW_SECONDS);

  if (
    accepted.network !== want.network ||
    accepted.amount !== want.amount ||
    !same(accepted.asset, want.asset) ||
    !same(accepted.payTo, want.payTo) ||
    accepted.maxTimeoutSeconds !== want.maxTimeoutSeconds
  ) {
    return 'accepted_mismatch';
  }
  if (!same(authorization.to, want.payTo)) return 'recipient_mismatch';
  if (authorization.value !== want.amount) return 'value_mismatch';
  if (BigInt(authorization.validAfter) > seconds) return 'not_yet_valid';
  if (BigInt(authorization.validBefore) <= seconds) return 'expired';
  if (BigInt(authorization.validBefore) > latest) return 'validity_too_long';
  return null;
}

export async function processPayment(request: PaymentRequest): Promise<PaymentResult> {
  const { header, productId, requirements, facilitator, ledger, now } = request;
  const testnet = requirements.network !== MAINNET.network;

  const reply = (status: number, body: unknown): PaymentResult => ({ status, headers: {}, body });
  const paymentRequired = (error: string): PaymentResult => ({
    status: 402,
    headers: {
      'PAYMENT-REQUIRED': toHeader({
        x402Version: 2,
        error,
        resource: { ...request.resource, mimeType: 'application/json' },
        accepts: [requirements],
      }),
    },
    body: { error, charged: false, testnet },
  });
  const unresolved = (orderId: string) =>
    reply(503, {
      error: 'settlement_unconfirmed',
      charged: 'unknown',
      orderId,
      message: 'Do not pay again. Quote the orderId so the transaction can be checked.',
    });
  const delivered = (data: unknown, record: LedgerRecord): PaymentResult => {
    const receipt = {
      success: true,
      transaction: record.transaction,
      network: requirements.network,
    };
    return {
      status: 200,
      headers: { 'PAYMENT-RESPONSE': toHeader(receipt) },
      body: {
        data,
        receipt: {
          ...receipt,
          orderId: record.orderId,
          productId,
          amount: requirements.amount,
          asset: requirements.asset,
          settledAt: new Date(record.at).toISOString(),
          testnet,
        },
      },
    };
  };

  if (!header) return paymentRequired('PAYMENT-SIGNATURE header is required');
  if (header.length > MAX_HEADER_BYTES) return reply(400, { error: 'payment_header_too_large' });

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return reply(400, { error: 'invalid_payment_header' });
  }
  const parsed = PayloadSchema.safeParse(raw);
  if (!parsed.success) return paymentRequired('invalid_payload');

  const { authorization } = parsed.data.payload;
  const id = sha256(
    [requirements.network, requirements.asset, authorization.from, authorization.nonce]
      .join(':')
      .toLowerCase(),
  );
  const proof = sha256(header);

  // 期限の検査より先に台帳を見る。決済済みの人が取り直すころには期限が切れているため
  const known = await ledger.get(id);
  if (known) {
    if (known.proof !== proof || known.productId !== productId) {
      return reply(409, { error: 'payment_already_used' });
    }
    if (known.state === 'unknown') return unresolved(known.orderId);
    if (known.state === 'pending') {
      return reply(409, { error: 'payment_in_progress', orderId: known.orderId });
    }
    if (now() - known.at > REDELIVERY_MS) {
      return reply(409, { error: 'payment_already_used', orderId: known.orderId });
    }
    return delivered(await request.deliver(), known);
  }

  const problem = mismatch(parsed.data, requirements, now());
  if (problem) return paymentRequired(problem);

  let verdict: Awaited<ReturnType<Facilitator['verify']>>;
  try {
    verdict = await facilitator.verify(raw, requirements);
  } catch {
    return reply(503, { error: 'verification_unavailable', charged: false });
  }
  if (!verdict.isValid) return paymentRequired(verdict.invalidReason ?? 'invalid_payment');

  const pending: LedgerRecord = {
    state: 'pending',
    productId,
    orderId: `gv_${id.slice(0, 24)}`,
    proof,
    at: now(),
  };
  if (!(await ledger.claim(id, pending))) {
    return reply(409, { error: 'payment_in_progress', orderId: pending.orderId });
  }

  let data: unknown;
  try {
    data = await request.deliver();
  } catch {
    await ledger.release(id);
    return reply(500, { error: 'product_unavailable', charged: false });
  }

  /** 台帳の書き込み失敗で、払った人への引き渡しを止めない */
  const record = async (next: LedgerRecord) => {
    try {
      await ledger.update(id, next);
    } catch {
      console.error(`x402 ledger update failed: ${next.orderId} ${next.state}`);
    }
  };

  let settled: Awaited<ReturnType<Facilitator['settle']>> | null = null;
  try {
    settled = await facilitator.settle(raw, requirements);
  } catch {
    // 送金された後に応答だけ失われた可能性がある。失敗と決めつけない
  }

  const confirmed =
    settled?.success === true &&
    settled.network === requirements.network &&
    /^0x[0-9a-fA-F]{64}$/.test(settled.transaction);
  if (settled && confirmed) {
    const done: LedgerRecord = {
      ...pending,
      state: 'settled',
      at: now(),
      transaction: settled.transaction,
    };
    await record(done);
    return delivered(data, done);
  }

  // 取引番号が無い失敗だけを「送金されていない」とみなす
  const nothingSent = settled?.success === false && settled.transaction === '';
  if (nothingSent && settled?.errorReason !== 'unexpected_settle_error') {
    await ledger.release(id);
    return paymentRequired(settled?.errorReason ?? 'settlement_failed');
  }
  await record({ ...pending, state: 'unknown', transaction: settled?.transaction || undefined });
  return unresolved(pending.orderId);
}
