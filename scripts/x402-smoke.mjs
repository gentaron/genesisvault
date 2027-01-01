#!/usr/bin/env bun
/**
 * 公開中の x402 を外から確かめる。お金もテスト用トークンも使わない。
 *
 *   bun scripts/x402-smoke.mjs https://genesisvault.netlify.app           公開中の確認
 *   bun scripts/x402-smoke.mjs https://genesisvault.netlify.app --closed  非公開の確認
 *
 * 残高の無い使い捨ての鍵で正しく署名し、決済代行が「残高不足」と答えることを見る。
 * ここまで届けば、提示・署名・台帳の読み取り・決済代行との通信が本物でつながっている。
 */

import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { isSolanaAddress, TESTNETS, X402_ORG } from '../api/_lib/x402-networks.ts';
import { buy } from '../src/lib/web3/x402-client.ts';

const base = new URL(process.argv[2] ?? 'https://genesisvault.netlify.app').origin;
const get = (path) => fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });

const closed = process.argv.includes('--closed');

async function whenReady() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const reply = await get(closed ? '/' : '/x402').catch(() => null);
    if (reply?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  throw new Error('site is not ready');
}

await whenReady();

if (closed) {
  for (const path of ['/x402', '/api/x402/catalog', '/api/x402/testnet-sample']) {
    const reply = await get(path);
    console.log(`${path}: ${reply.status}`);
    assert.equal(reply.status, 404, `${path} must be hidden`);
    assert.equal(reply.headers.get('payment-required'), null);
  }
  // 開け直したときに使えるよう、決済代行がテスト用のチェーンに対応し続けているかも見る
  const { kinds } = await (await fetch(`${X402_ORG}/supported`)).json();
  for (const { label, network, family } of TESTNETS) {
    const kind = kinds.find(
      (item) => item.x402Version === 2 && item.scheme === 'exact' && item.network === network,
    );
    assert.ok(kind, `${label} is no longer supported`);
    if (family === 'svm')
      assert.ok(isSolanaAddress(kind.extra?.feePayer), `${label}: no fee payer`);
    console.log(`${label}: supported`);
  }
  console.log('x402 smoke: closed');
  process.exit(0);
}

const catalog = await (await get('/api/x402/catalog')).json();
const sample = catalog.products.find((product) => product.testnet);
assert.equal(sample?.available, true, 'the testnet sample must be open');
console.log(`catalog: ${catalog.products.map((p) => `${p.id}=${p.available}`).join(' ')}`);

for (const product of catalog.products.filter((p) => !p.available)) {
  const reply = await get(`/api/x402/${product.id}`);
  assert.equal(reply.headers.get('payment-required'), null, `${product.id} must not ask for money`);
  assert.ok([451, 503].includes(reply.status));
}

const account = privateKeyToAccount(generatePrivateKey());
const wallet = {
  async request({ method, params }) {
    if (method === 'eth_requestAccounts') return [account.address];
    if (method !== 'eth_signTypedData_v4') return null;
    const data = JSON.parse(params[1]);
    const { EIP712Domain: _, ...types } = data.types;
    return account.signTypedData({ ...data, types });
  },
};
const result = await buy(`${base}/api/x402/${sample.id}`, wallet);
console.log(`unfunded payment: ${result.status} ${result.body.error}`);
assert.equal(result.status, 402);
assert.match(String(result.body.error), /insufficient|balance|funds/i);
console.log('x402 smoke: ok');
