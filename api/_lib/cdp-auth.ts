/**
 * CDP（本番の facilitator）に付ける Bearer トークン。
 *
 * 形は公式の `@coinbase/cdp-sdk` 1.65.0 の generateJwt と同じ。必要なのは署名1つだけなので
 * SDK は入れない。鍵は環境変数からだけ読み、エラーにも値を出さない。
 *
 * @module api/_lib/cdp-auth
 */

import { createPrivateKey, type KeyObject, randomBytes, sign } from 'node:crypto';

const LIFETIME_SECONDS = 120;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** CDP の鍵は、Ed25519（種32 + 公開鍵32 の base64）か、EC の PEM で配られる */
function readKey(secret: string): { key: KeyObject; alg: 'EdDSA' | 'ES256' } {
  const raw = Buffer.from(secret, 'base64');
  if (!secret.includes('-----BEGIN') && raw.length === 64) {
    const jwk = {
      kty: 'OKP',
      crv: 'Ed25519',
      d: raw.subarray(0, 32).toString('base64url'),
      x: raw.subarray(32).toString('base64url'),
    };
    return { key: createPrivateKey({ key: jwk, format: 'jwk' }), alg: 'EdDSA' };
  }
  // 環境変数の欄に貼ると、改行が \n の2文字になっていることがある
  return { key: createPrivateKey(secret.replace(/\\n/g, '\n')), alg: 'ES256' };
}

/** 鍵が無い・読めないなら null。呼ぶ側は決済を始めずに止める */
export function cdpAuthorizer(
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
): ((method: string, url: string) => string) | null {
  const id = env.CDP_API_KEY_ID;
  const secret = env.CDP_API_KEY_SECRET;
  if (!id || !secret) return null;
  let signer: ReturnType<typeof readKey>;
  try {
    signer = readKey(secret);
  } catch {
    console.error('CDP_API_KEY_SECRET is unreadable');
    return null;
  }
  const { key, alg } = signer;
  return (method, url) => {
    const { host, pathname } = new URL(url);
    const iat = Math.floor(now() / 1000);
    const body = [
      encode({ alg, kid: id, typ: 'JWT', nonce: randomBytes(16).toString('hex') }),
      encode({
        sub: id,
        iss: 'cdp',
        uris: [`${method} ${host}${pathname}`],
        iat,
        nbf: iat,
        exp: iat + LIFETIME_SECONDS,
      }),
    ].join('.');
    const signature =
      alg === 'EdDSA'
        ? sign(null, Buffer.from(body), key)
        : sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' });
    return `Bearer ${body}.${signature.toString('base64url')}`;
  };
}
