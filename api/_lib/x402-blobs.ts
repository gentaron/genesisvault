/**
 * Netlify Blobs に置く x402 の台帳と、本番商品の中身。
 *
 * 外部の Redis を契約しなくても動かすため。使えるのは Netlify の関数の中だけなので、
 * 呼ぶのは `netlify/functions/` に限る。
 *
 * @module api/_lib/x402-blobs
 */

import { getStore, type Store } from '@netlify/blobs';
import { LEDGER_TTL_SECONDS, type Ledger, RecordSchema } from './x402';

type LedgerStore = Pick<Store, 'get' | 'setJSON' | 'delete' | 'list'>;

// 強い整合性が要る。古い値を読むと、使用済みの支払いを未使用と見てしまう
export const ledgerStore = (): LedgerStore =>
  getStore({ name: 'gv-x402-ledger', consistency: 'strong' });

export function blobLedger(store: LedgerStore): Ledger {
  return {
    async get(id) {
      const value = await store.get(id, { type: 'json' });
      return value === null ? null : RecordSchema.parse(value);
    },
    async claim(id, record) {
      return (await store.setJSON(id, record, { onlyIfNew: true })).modified;
    },
    async update(id, record) {
      await store.setJSON(id, record);
    },
    async release(id) {
      await store.delete(id);
    },
  };
}

/** Blobs には期限が無いので、保存期間を過ぎた記録をここで消す（privacy.astro の約束） */
export async function pruneLedger(store: LedgerStore, now: number): Promise<number> {
  let removed = 0;
  for (const { key } of (await store.list()).blobs) {
    const record = RecordSchema.safeParse(await store.get(key, { type: 'json' }));
    if (record.success && now - record.data.at <= LEDGER_TTL_SECONDS * 1000) continue;
    await store.delete(key);
    removed += 1;
  }
  return removed;
}

/** 売り物の本文。公開リポジトリには置かず、オーナーが非公開の保管場所に入れる */
export async function productContent(id: string): Promise<unknown> {
  return getStore({ name: 'gv-products', consistency: 'strong' }).get(id, { type: 'json' });
}
