import { readFileSync } from 'node:fs';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import article from '../../api/article/[slug]';
import unlock from '../../api/unlock';
import x402 from '../../api/x402/[product]';

interface Event {
  httpMethod: string;
  path?: string;
  headers: Record<string, string>;
  queryStringParameters?: Record<string, string>;
  body?: string;
}

export async function handler(event: Event) {
  if (!process.env.PAYWALL_SECRET) {
    process.env.PAYWALL_SECRET = readFileSync('.reader-runtime/session.key', 'utf8').trim();
  }
  const headers: Record<string, string> = { 'cache-control': 'private, no-store' };
  const multiValueHeaders: Record<string, string[]> = {};
  let statusCode = 200;
  function send(body: string) {
    return { statusCode, body, headers, multiValueHeaders };
  }
  const response = {
    setHeader(name: string, value: string | string[]) {
      if (Array.isArray(value)) multiValueHeaders[name.toLowerCase()] = value;
      else headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      statusCode = code;
      return response;
    },
    json(value: unknown) {
      headers['content-type'] = 'application/json';
      return send(JSON.stringify(value));
    },
    send,
  };
  // 転送で届くのは元のパス。netlify.toml の転送先に書いた ?article= は関数まで来ない（LM-027）
  const target = event.path?.match(/^\/api\/(article|x402)\/([^/]+)\/?$/);
  let name: string | undefined;
  try {
    name = target ? decodeURIComponent(target[2]) : undefined;
  } catch {
    return response.status(400).json({ error: 'Invalid path' });
  }
  const slug = target?.[1] === 'article' ? name : event.queryStringParameters?.article;
  const product = target?.[1] === 'x402' ? name : event.queryStringParameters?.product;
  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return response.status(400).json({ error: 'Invalid JSON' });
  }
  const req = { method: event.httpMethod, headers: event.headers, query: { slug, product }, body };
  const route = product ? x402 : slug ? article : unlock;
  return route(req as unknown as VercelRequest, response as unknown as VercelResponse);
}
