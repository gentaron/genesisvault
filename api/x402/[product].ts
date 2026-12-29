import type { VercelRequest, VercelResponse } from '@vercel/node';
import { commerce, evaluateProduct } from '../_lib/commerce';
import { isOwner } from '../_lib/owner';
import { readCounterConfig } from '../_lib/views';
import {
  httpFacilitator,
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

/**
 * GET /api/x402/catalog  — 全商品と、売れない理由
 * GET /api/x402/:product — x402 v2 で支払う。いま動くのはテストネットの見本だけ
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const now = Date.now();
  const id = req.query.product;
  if (id === 'catalog') {
    return res.status(200).json({
      network: TESTNET.network,
      testnetOnly: true,
      products: commerce.products.map((product) => {
        const gate = evaluateProduct(commerce, product.id, now);
        return {
          id: product.id,
          title: product.title,
          description: product.description,
          amount: product.amount,
          available: gate.ok,
          blockers: gate.blockers,
        };
      }),
    });
  }

  const product = commerce.products.find((item) => item.id === id);
  if (!product) return res.status(404).json({ error: 'Unknown product' });
  // 中身がまだ無い販売商品は、オーナーにも出せるものが無いので下の 451 に進む
  if (product.kind === 'testnet-sample' && isOwner(req.headers)) {
    return res.status(200).json({ data: SAMPLE, access: 'owner' });
  }
  const gate = evaluateProduct(commerce, product.id, now);
  if (!gate.ok) {
    return res.status(451).json({ error: 'Not for sale', charged: false, blockers: gate.blockers });
  }

  const payTo = process.env.X402_TESTNET_PAY_TO ?? '';
  const store = readCounterConfig();
  if (process.env.X402_MODE !== 'testnet' || !/^0x[0-9a-fA-F]{40}$/.test(payTo) || !store) {
    return res.status(503).json({ error: 'x402 is switched off', charged: false });
  }

  const signature = req.headers['payment-signature'];
  try {
    const result = await processPayment({
      header: Array.isArray(signature) ? signature[0] : signature,
      productId: product.id,
      resource: {
        url: `https://${req.headers.host}/api/x402/${product.id}`,
        description: product.description,
      },
      requirements: paymentRequirements(product.amount, payTo),
      facilitator: httpFacilitator(),
      ledger: redisLedger(store),
      now: Date.now,
      deliver: async () => SAMPLE,
    });
    for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
    return res.status(result.status).json(result.body);
  } catch (err) {
    // processPayment が例外を出すのは決済の前だけ（決済後の失敗は応答として返る）
    console.error('x402 error:', err instanceof Error ? err.message : 'unknown');
    return res.status(503).json({ error: 'Temporarily unavailable', charged: false });
  }
}
