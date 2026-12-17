import assert from 'node:assert/strict';
import { localDraft, validDraft } from '../src/lib/ai/local-writer.ts';

const article = await localDraft(
  'わたしを一人称とし、朝の散歩で影の長さに気づいた出来事を日本語の日記にしてください。本文は必ず1300〜1600字。Markdownの「## 」で始まる小見出しを3つ、各節に複数の段落を入れる。リンク、HTML、前置きは禁止。本文だけを出力。',
);
console.log('local draft accepted chars:', article?.length ?? 0);
assert.ok(validDraft(article), 'local draft rejected');
assert.equal(await localDraft('second attempt'), null);
