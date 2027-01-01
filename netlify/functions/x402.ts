import { readFileSync } from 'node:fs';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { blobLedger, ledgerStore, productContent } from '../../api/_lib/x402-blobs';
import route from '../../api/x402/[product]';

interface Context {
  params: Record<string, string>;
  geo?: { country?: { code?: string } };
}

/** `/api/x402/:product`。回数制限・台帳・国の判定が使える新しい形式の関数 */
export default async function x402(request: Request, context: Context): Promise<Response> {
  if (!process.env.PAYWALL_SECRET) {
    process.env.PAYWALL_SECRET = readFileSync('.reader-runtime/session.key', 'utf8').trim();
  }
  const headers = new Headers();
  let status = 200;
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
    status(code: number) {
      status = code;
      return response;
    },
    json: (value: unknown) => Response.json(value, { status, headers }),
  };
  const url = new URL(request.url);
  const req = {
    method: request.method,
    headers: { ...Object.fromEntries(request.headers), host: url.host },
    query: { product: context.params.product },
  };
  const host = {
    ledger: blobLedger(ledgerStore()),
    country: context.geo?.country?.code,
    content: productContent,
  };
  const reply = await route(
    req as unknown as VercelRequest,
    response as unknown as VercelResponse,
    host,
  );
  return reply as unknown as Response;
}

export const config = {
  path: '/api/x402/:product',
  // 1つの IP から1分に30回まで。超えた分は関数に届く前に 429 で返る
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
