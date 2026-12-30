import type { VercelRequest, VercelResponse } from '@vercel/node';
import { cdpAuthorizer } from '../_lib/cdp-auth';
import { commerce, evaluateProduct, sellsTo } from '../_lib/commerce';
import { isOwner } from '../_lib/owner';
import { readCounterConfig } from '../_lib/views';
import {
  type Facilitator,
  httpFacilitator,
  type Ledger,
  MAINNET,
  type Network,
  paymentRequirements,
  processPayment,
  redisLedger,
  TESTNET,
} from '../_lib/x402';

/** 見本の中身。個人情報も第三者のデータも含まない固定値 */
const SAMPLE = {
  notice: 'Test data. Paid with testnet tokens that have no monetary value.',
  sequence: [1, 1, 2, 3, 5, 8, 13, 21],
};

/** 置き場所ごとに違うもの。リクエストのヘッダーからは受け取らない（偽装できるため） */
export interface Host {
  ledger?: Ledger;
  country?: string;
  content?: (id: string) => Promise<unknown>;
}

interface Till {
  on: Network;
  payTo: string;
  facilitator: Facilitator;
}

/** 受け取る準備が揃っていれば、その設定を返す。揃わなければ null */
function openTill(testnet: boolean): Till | null {
  const mode = process.env.X402_MODE;
  const payTo = (testnet ? process.env.X402_TESTNET_PAY_TO : process.env.X402_PAY_TO) ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo) || /^0x0{40}$/.test(payTo)) return null;
  if (testnet) {
    const on = mode === 'testnet' || mode === 'mainnet';
    return on ? { on: TESTNET, payTo, facilitator: httpFacilitator() } : null;
  }
  const authorize = mode === 'mainnet' ? cdpAuthorizer() : null;
  if (!authorize) return null;
  return { on: MAINNET, payTo, facilitator: httpFacilitator(MAINNET.facilitator, authorize) };
}

/**
 * GET /api/x402/catalog  — 全商品と、売れない理由
 * GET /api/x402/:product — x402 v2 で支払う
 */
export default async function handler(req: VercelRequest, res: VercelResponse, host: Host = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  // 公開していないあいだは、商品があることも見せない（ADR-0028）
  const owner = isOwner(req.headers);
  if (!process.env.X402_MODE && !owner) return res.status(404).json({ error: 'Not found' });

  const now = Date.now();
  const id = req.query.product;
  if (id === 'catalog') {
    return res.status(200).json({
      products: commerce.products.map((product) => {
        const gate = evaluateProduct(commerce, product.id, now);
        const testnet = product.kind === 'testnet-sample';
        return {
          id: product.id,
          title: product.title,
          description: product.description,
          amount: product.amount,
          network: (testnet ? TESTNET : MAINNET).network,
          testnet,
          available: gate.ok && openTill(testnet) !== null,
          blockers: gate.blockers,
        };
      }),
    });
  }

  const product = commerce.products.find((item) => item.id === id);
  if (!product) return res.status(404).json({ error: 'Unknown product' });
  const testnet = product.kind === 'testnet-sample';
  if (testnet && owner) return res.status(200).json({ data: SAMPLE, access: 'owner' });

  const gate = evaluateProduct(commerce, product.id, now);
  if (!gate.ok) {
    return res.status(451).json({ error: 'Not for sale', charged: false, blockers: gate.blockers });
  }
  if (!testnet && !owner && !sellsTo(commerce, host.country)) {
    return res.status(451).json({ error: 'Not sold in your region', charged: false });
  }

  const till = openTill(testnet);
  const store = readCounterConfig();
  const ledger = host.ledger ?? (store ? redisLedger(store) : null);
  if (!till || !ledger) {
    return res.status(503).json({ error: 'x402 is switched off', charged: false });
  }

  const signature = req.headers['payment-signature'];
  try {
    // 中身が無い商品に、支払いの条件を見せない
    const content = testnet ? SAMPLE : await host.content?.(product.id);
    if (!content) return res.status(503).json({ error: 'Out of stock', charged: false });
    if (owner) return res.status(200).json({ data: content, access: 'owner' });

    const result = await processPayment({
      header: Array.isArray(signature) ? signature[0] : signature,
      productId: product.id,
      resource: {
        url: `https://${req.headers.host}/api/x402/${product.id}`,
        description: product.description,
      },
      requirements: paymentRequirements(product.amount, till.payTo, till.on),
      facilitator: till.facilitator,
      ledger,
      now: Date.now,
      deliver: async () => content,
    });
    for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
    return res.status(result.status).json(result.body);
  } catch (err) {
    // processPayment が例外を出すのは決済の前だけ（決済後の失敗は応答として返る）
    console.error('x402 error:', err instanceof Error ? err.message : 'unknown');
    return res.status(503).json({ error: 'Temporarily unavailable', charged: false });
  }
}
