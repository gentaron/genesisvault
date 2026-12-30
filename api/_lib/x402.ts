/**
 * x402 v2（exact）の受け口。EVM は EIP-3009、Solana は USDC の送金取引で受け取る。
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
import { isSolanaAddress, type Network, TESTNET, TESTNETS, X402_ORG } from './x402-networks';

/** HTTP トランスポート仕様が勧めるヘッダー1本の上限 */
const MAX_HEADER_BYTES = 8190;
const CLOCK_SKEW_SECONDS = 30;
/** 決済後に応答だけ失われた人が、同じ支払いで取り直せる時間 */
const REDELIVERY_MS = 10 * 60_000;
/** 台帳の保存期間。過ぎると Redis が自動で消す */
export const LEDGER_TTL_SECONDS = 30 * 86_400;

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Uint = z.string().regex(/^\d{1,78}$/);

const Accepted = z.object({
  scheme: z.literal('exact'),
  network: z.string(),
  amount: Uint,
  asset: z.string(),
  payTo: z.string(),
  maxTimeoutSeconds: z.number().int(),
  extra: z.record(z.string(), z.unknown()).optional(),
});
const SvmPayload = z.object({
  /** 買い手だけが署名した取引（base64）。手数料を払う人の署名は決済のときに付く */
  transaction: z.string().regex(/^[A-Za-z0-9+/]{100,1644}={0,2}$/),
});
const EvmPayload = z.object({
  signature: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
  authorization: z.object({
    from: Address,
    to: Address,
    value: Uint,
    validAfter: Uint,
    validBefore: Uint,
    nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  }),
});
/** 買い手が付ける注文の番号（payment-identifier 拡張）。同じ注文で二度払わせないため */
const PaymentId = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const PAYMENT_IDENTIFIER = {
  info: { required: false },
  schema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      required: { type: 'boolean' },
      id: { type: 'string', minLength: 16, maxLength: 128 },
    },
    required: ['required'],
  },
};
const PayloadSchema = z.object({
  x402Version: z.literal(2),
  accepted: Accepted,
  payload: z.union([EvmPayload, SvmPayload]),
  extensions: z
    .object({
      'payment-identifier': z
        .object({ info: z.object({ id: z.unknown().optional() }).optional() })
        .optional(),
    })
    .optional(),
});
export type PaymentRequirements = z.infer<typeof Accepted>;

export function paymentRequirements(
  amount: string,
  payTo: string,
  on: Network = TESTNET,
  feePayer?: string,
): PaymentRequirements {
  return {
    scheme: 'exact',
    network: on.network,
    amount,
    asset: on.asset,
    payTo,
    maxTimeoutSeconds: on.maxTimeoutSeconds,
    extra: on.family === 'evm' ? { name: on.assetName, version: '2' } : { feePayer },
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

const SupportedSchema = z.object({
  kinds: z.array(
    z.object({
      x402Version: z.number(),
      scheme: z.string(),
      network: z.string(),
      extra: z.record(z.string(), z.unknown()).nullish(),
    }),
  ),
});

export interface Facilitator {
  /** Solana の手数料を払う人のアドレス。対応していなければ null */
  feePayer(network: string): Promise<string | null>;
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
  url: string = X402_ORG,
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
    async feePayer(network) {
      const target = `${url}/supported`;
      const response = await fetch(target, {
        headers: authorize ? { Authorization: authorize('GET', target) } : {},
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`facilitator supported: ${response.status}`);
      const kind = SupportedSchema.parse(await response.json()).kinds.find(
        (item) => item.x402Version === 2 && item.scheme === 'exact' && item.network === network,
      );
      const payer = kind?.extra?.feePayer;
      return typeof payer === 'string' && isSolanaAddress(payer) ? payer : null;
    },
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
  /** 注文の番号の記録だけが持つ。実際の支払いの記録を指す */
  payment?: string;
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
  payment: z.string().optional(),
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
  /** 受け取れるチェーンごとの条件。買い手はどれか1つを選ぶ */
  options: PaymentRequirements[];
  facilitator: Facilitator;
  ledger: Ledger;
  now: () => number;
  deliver: () => Promise<unknown>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const toHeader = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 買い手が選んだ条件を、こちらが出した中から探す。1つでも値が違えば null */
function chosen(
  accepted: PaymentRequirements,
  options: PaymentRequirements[],
): PaymentRequirements | null {
  const want = options.find((option) => option.network === accepted.network);
  if (!want) return null;
  // Solana のアドレスは大文字と小文字で別物になる
  const solana = want.network.startsWith('solana:');
  const equal = solana ? (a: string, b: string) => a === b : same;
  if (
    accepted.amount !== want.amount ||
    !equal(accepted.asset, want.asset) ||
    !equal(accepted.payTo, want.payTo) ||
    accepted.maxTimeoutSeconds !== want.maxTimeoutSeconds
  ) {
    return null;
  }
  if (!solana) return want;
  // 手数料を払う人は facilitator が何人か持っていて、提示のたびに変わりうる。
  // 買い手が署名に使った人を渡す。自分の鍵でなければ facilitator が断る
  const feePayer = accepted.extra?.feePayer;
  if (typeof feePayer !== 'string' || !isSolanaAddress(feePayer)) return null;
  return { ...want, extra: { feePayer } };
}

/** Solana の取引から署名を除いた本文。署名欄を書き換えても、同じ支払いだと分かるように */
function solanaMessage(transaction: string): Buffer | null {
  const bytes = Buffer.from(transaction, 'base64');
  const signatures = bytes[0];
  const start = 1 + signatures * 64;
  return signatures >= 1 && signatures <= 4 && bytes.length > start ? bytes.subarray(start) : null;
}

/** 署名の中身が条件と違えば理由を返す。合っていれば null */
function mismatch(
  authorization: z.infer<typeof EvmPayload>['authorization'],
  want: PaymentRequirements,
  now: number,
): string | null {
  const seconds = BigInt(Math.floor(now / 1000));
  const latest = seconds + BigInt(want.maxTimeoutSeconds + CLOCK_SKEW_SECONDS);

  if (!same(authorization.to, want.payTo)) return 'recipient_mismatch';
  if (authorization.value !== want.amount) return 'value_mismatch';
  if (BigInt(authorization.validAfter) > seconds) return 'not_yet_valid';
  if (BigInt(authorization.validBefore) <= seconds) return 'expired';
  if (BigInt(authorization.validBefore) > latest) return 'validity_too_long';
  return null;
}

export async function processPayment(request: PaymentRequest): Promise<PaymentResult> {
  const { header, productId, options, facilitator, ledger, now } = request;
  const testnet = TESTNETS.some((item) => item.network === options[0]?.network);

  const reply = (status: number, body: unknown): PaymentResult => ({ status, headers: {}, body });
  const paymentRequired = (error: string): PaymentResult => ({
    status: 402,
    headers: {
      'PAYMENT-REQUIRED': toHeader({
        x402Version: 2,
        error,
        resource: { ...request.resource, mimeType: 'application/json' },
        accepts: options,
        extensions: { 'payment-identifier': PAYMENT_IDENTIFIER },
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
  const deliverWith = (
    requirements: PaymentRequirements,
    data: unknown,
    record: LedgerRecord,
  ): PaymentResult => {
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

  const { accepted, payload } = parsed.data;
  const requirements = chosen(accepted, options);
  if (!requirements) return paymentRequired('accepted_mismatch');
  const solana = requirements.network.startsWith('solana:');
  if (solana !== 'transaction' in payload) return paymentRequired('invalid_payload');
  const delivered = (data: unknown, record: LedgerRecord) =>
    deliverWith(requirements, data, record);

  let id: string;
  if ('transaction' in payload) {
    const message = solanaMessage(payload.transaction);
    if (!message) return paymentRequired('invalid_payload');
    id = sha256(`${requirements.network}:${message.toString('base64')}`);
  } else {
    const { from, nonce } = payload.authorization;
    id = sha256([requirements.network, requirements.asset, from, nonce].join(':').toLowerCase());
  }
  const proof = sha256(header);

  const rawOrder = parsed.data.extensions?.['payment-identifier']?.info?.id;
  const order = PaymentId.safeParse(rawOrder);
  if (rawOrder !== undefined && !order.success) {
    return reply(400, { error: 'invalid_payment_identifier', charged: false });
  }
  const orderKey = order.success ? sha256(`order:${productId}:${order.data}`) : null;
  // 同じ注文かどうかは、条件と払う人で決める。Solana は払う人を取り出さないので、取引そのものを使う
  const payer = 'authorization' in payload ? payload.authorization.from.toLowerCase() : id;
  const fingerprint = sha256(
    JSON.stringify([
      requirements.scheme,
      requirements.network,
      requirements.asset,
      requirements.amount,
      requirements.payTo,
      request.resource.url,
      payer,
    ]),
  );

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

  // Solana の宛先・金額・期限は取引の中にあり、facilitator がチェーン上の状態と一緒に調べる
  const problem =
    'authorization' in payload ? mismatch(payload.authorization, requirements, now()) : null;
  if (problem) return paymentRequired(problem);

  let verdict: Awaited<ReturnType<Facilitator['verify']>>;
  try {
    verdict = await facilitator.verify(raw, requirements);
  } catch {
    return reply(503, { error: 'verification_unavailable', charged: false });
  }
  if (!verdict.isValid) return paymentRequired(verdict.invalidReason ?? 'invalid_payment');

  // 署名を確かめた後に見る。注文の番号を知っているだけの他人に、支払い済みの品を渡さないため
  const placed = orderKey ? await ledger.get(orderKey) : null;
  if (orderKey && placed?.payment) {
    if (placed.proof !== fingerprint) {
      return reply(409, { error: 'payment_identifier_conflict', charged: false });
    }
    const paid = await ledger.get(placed.payment);
    if (paid?.state === 'unknown') return unresolved(paid.orderId);
    if (paid?.state === 'settled') {
      // 今回の署名は使わない。前の支払いの品をもう一度渡す
      return now() - paid.at > REDELIVERY_MS
        ? reply(409, { error: 'payment_already_used', orderId: paid.orderId })
        : delivered(await request.deliver(), paid);
    }
    return reply(409, { error: 'payment_in_progress', orderId: placed.orderId });
  }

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
  /** 請求しなかったときは、支払いと注文の番号の両方を空けて、やり直せるようにする */
  const release = async () => {
    if (orderKey) await ledger.release(orderKey);
    await ledger.release(id);
  };
  if (orderKey) {
    const placing = { ...pending, proof: fingerprint, payment: id };
    let first = false;
    try {
      first = await ledger.claim(orderKey, placing);
    } catch (err) {
      await ledger.release(id);
      throw err;
    }
    if (!first) {
      await ledger.release(id);
      return reply(409, { error: 'payment_in_progress', charged: false });
    }
  }

  let data: unknown;
  try {
    data = await request.deliver();
  } catch {
    await release();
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
    (solana ? /^[1-9A-HJ-NP-Za-km-z]{64,88}$/ : /^0x[0-9a-fA-F]{64}$/).test(settled.transaction);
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
    await release();
    return paymentRequired(settled?.errorReason ?? 'settlement_failed');
  }
  await record({ ...pending, state: 'unknown', transaction: settled?.transaction || undefined });
  return unresolved(pending.orderId);
}
