import { randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyMessage } from 'viem';
import { commerce } from './_lib/commerce';
import {
  buildUnlockCookie,
  hmacVerify,
  isAllowedWallet,
  RECEIVER,
  verifyUsdcPayment,
} from './_lib/paywall';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control', 'private, no-store');
  if (req.body?.session)
    return res.status(200).json({ paid: hmacVerify(req.headers.cookie).valid });
  const { wallet, txHash, signature } = req.body ?? {};
  if (!wallet || typeof wallet !== 'string') {
    return res.status(400).json({ error: 'Missing wallet' });
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
    return res.status(400).json({ error: 'Invalid wallet address' });
  }

  const owner = isAllowedWallet(wallet);
  if (!owner && !txHash) return res.status(400).json({ error: 'Missing txHash' });
  if (!owner && (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash))) {
    return res.status(400).json({ error: 'Invalid txHash' });
  }
  if (!process.env.PAYWALL_SECRET || process.env.PAYWALL_SECRET === 'change-me-in-production') {
    return res.status(500).json({ error: 'Unlock unavailable' });
  }
  const nonce = req.body.challenge
    ? randomBytes(32).toString('hex')
    : req.headers.cookie?.match(/(?:^|; *)__Host-gv_nonce=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!nonce) return res.status(401).json({ error: 'Wallet signature required' });
  const message = ['Genesis Vault sign-in', req.headers.host, wallet.toLowerCase(), nonce].join(
    '\n',
  );
  if (req.body.challenge) {
    res.setHeader(
      'Set-Cookie',
      `__Host-gv_nonce=${nonce}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=300`,
    );
    // 販売停止中は受取先を返さない。画面は送金の前に受取先を照合するので、
    // 古い画面を開いたままの人の送金もここで止まる。購入の復元には影響しない。
    return res
      .status(200)
      .json(commerce.paywallSalesOpen ? { message, receiver: RECEIVER } : { message });
  }
  try {
    if (
      typeof signature !== 'string' ||
      !(await verifyMessage({
        address: wallet as `0x${string}`,
        message,
        signature: signature as `0x${string}`,
      }))
    )
      return res.status(401).json({ error: 'Invalid wallet signature' });
    if (!owner) {
      const result = await verifyUsdcPayment(wallet, txHash);
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
    }
    res.setHeader('Set-Cookie', [
      buildUnlockCookie(wallet),
      '__Host-gv_nonce=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0',
    ]);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Unlock error:', err);
    return res.status(500).json({ error: 'Verification failed' });
  }
}
