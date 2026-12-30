/**
 * x402 で受け取れるチェーンの一覧。
 *
 * EVM 系（Base など）はアドレスの形と署名の方式が同じなので、ここに1件足せば増やせる。
 * Solana は形も支払いの中身も違うので、`family` で分ける。別の系統を足すときは、
 * 検査・台帳の番号・取引番号の形の3つを x402.ts に書く必要がある。
 *
 * 載せるのは、使っている facilitator が対応するものだけ。アドレスが同じでも、
 * facilitator が送金を実行できなければ受け取れない（Linea は 2026-12 時点で CDP に無い）。
 * トークンの値は公式の @x402/evm・@x402/svm 2.35.0 から取った。
 *
 * @module api/_lib/x402-networks
 */

export interface Network {
  family: 'evm' | 'svm';
  label: string;
  /** CAIP-2 */
  network: string;
  /** そのチェーンの USDC（小数点以下6桁） */
  asset: string;
  /** EVM だけ: USDC の EIP-712 ドメイン名。チェーンごとに違う */
  assetName?: string;
  maxTimeoutSeconds: number;
}

export const X402_ORG = 'https://x402.org/facilitator';
export const CDP = 'https://api.cdp.coinbase.com/platform/v2/x402';

const evm = (label: string, id: number, asset: string, assetName: string): Network => ({
  family: 'evm',
  label,
  network: `eip155:${id}`,
  asset,
  assetName,
  maxTimeoutSeconds: 60,
});
const svm = (label: string, genesis: string, asset: string): Network => ({
  family: 'svm',
  label,
  network: `solana:${genesis}`,
  asset,
  maxTimeoutSeconds: 60,
});

/** 金銭価値の無いトークンだけ */
export const TESTNETS: Network[] = [
  evm('Base Sepolia', 84532, '0x036CbD53842c5426634e7929541eC2318f3dCF7e', 'USDC'),
  svm(
    'Solana Devnet',
    'EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  ),
];

/** 先に書いたものほど、買い手に先に見せる */
export const MAINNETS: Network[] = [
  evm('Base', 8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USD Coin'),
  svm('Solana', '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'),
  evm('Polygon', 137, '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USD Coin'),
  evm('Arbitrum', 42161, '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USD Coin'),
  evm('Monad', 143, '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', 'USDC'),
  evm('World', 480, '0x79A02482A880bCE3F13e09Da970dC34db4CD24d1', 'USDC'),
];

export const [TESTNET] = TESTNETS;
export const [MAINNET] = MAINNETS;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Solana のアドレスか（base58 で、ちょうど32バイト） */
export function isSolanaAddress(value: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(ALPHABET.indexOf(char));
  const zeros = /^1*/.exec(value)?.[0].length ?? 0;
  const bytes = number === 0n ? 0 : Math.ceil(number.toString(16).length / 2);
  // 32個の 1 は、誰も鍵を持たない System Program のアドレス
  return zeros + bytes === 32 && number !== 0n;
}

/**
 * オーナーが 2026-12-30 に伝えた Solana の受取先。公開アドレスで、秘密ではない。
 * Solana のアドレスには打ち間違いを見つける仕組みが無く、1文字欠けても別の正しい
 * アドレスに見える。設定がこれと1文字でも違えば、Solana では受け取らない。
 */
export const SOLANA_PAY_TO = '8uWWTAj2dotvXezs7TnFnCjKL1yrEc9FNzoif9wq5jfJ';

export const isEvmAddress = (value: string) =>
  /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0{40}$/.test(value);
