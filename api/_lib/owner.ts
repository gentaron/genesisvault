/**
 * オーナー本人だけが、支払いなしで使うための確認。
 *
 * 通るのは次のどちらか。どちらもサーバーで照合し、設定が無ければ誰も通さない。
 *   1. トップページでオーナーの財布に署名したときの Cookie（ブラウザ用）
 *   2. `Authorization: Bearer <OWNER_ACCESS_TOKEN>`（スクリプトや AI エージェント用）
 *
 * @module api/_lib/owner
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { hmacVerify, isAllowedWallet } from './paywall';

const MIN_TOKEN_LENGTH = 32;
const digest = (value: string) => createHash('sha256').update(value).digest();

export function isOwner(headers: { cookie?: string; authorization?: string }): boolean {
  const session = hmacVerify(headers.cookie);
  if (session.valid && session.wallet && isAllowedWallet(session.wallet)) return true;

  const expected = process.env.OWNER_ACCESS_TOKEN ?? '';
  const given = headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (expected.length < MIN_TOKEN_LENGTH || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}
