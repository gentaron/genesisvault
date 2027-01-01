import { ledgerStore, pruneLedger } from '../../api/_lib/x402-blobs';

/** 毎日1回、保存期間を過ぎた x402 の記録を消す */
export default async function prune(): Promise<void> {
  console.log(`x402 ledger: removed ${await pruneLedger(ledgerStore(), Date.now())}`);
}

export const config = { schedule: '@daily' };
