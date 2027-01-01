#!/usr/bin/env bun
/**
 * 設定に書いたモデルを、本物の鍵で1つずつ呼んで確かめる。
 *
 * モデルは黙って終了する。予備は普段呼ばれないので、終了しても誰も気づかない
 * （2026-07〜08 に予備が全部終了し、2027-01-01 まで Gemini だけで動いていた。LM-029）。
 *
 * 落とす条件: モデルが無い・終了したと言われた・呼び方が合わない／書き手か審査役の最優先が答えない／
 * 答えた会社が2社に満たない。回数切れや混雑は、モデルの問題ではないので警告にとどめる。
 *
 * 通信するので `bun run verify` からは呼ばない（INV-004）。鍵の値は出力しない。
 */
import { appendFileSync } from 'node:fs';
import { generateObject, generateText } from 'ai';
import { z } from 'zod';
import { buildProviderChain } from '../src/lib/ai/providers.ts';
import { AGENT_ROUTES } from '../src/lib/ai/routing.ts';
import { PIPELINE_CONFIG } from '../src/lib/pipeline/config.ts';

const GONE =
  /not[ _-]?found|no longer|decommission|deprecat|does not exist|retired|no endpoints|invalid model|unknown model|not supported/i;
const defs = new Map(PIPELINE_CONFIG.providers.chain.map((p) => [p.name, p]));
const tight = Math.min(...Object.values(AGENT_ROUTES).map((r) => r.maxOutputTokens));
const wide = AGENT_ROUTES['VE-002'].maxOutputTokens;
const schema = z.object({ title: z.string(), tags: z.array(z.string()) });

async function attempt(run) {
  const t = Date.now();
  try {
    const got = await run(AbortSignal.timeout(90_000));
    return { state: got ? 'ok' : 'empty', ms: Date.now() - t };
  } catch (e) {
    const cause = e.lastError ?? e;
    const text =
      `${cause.statusCode ?? ''} ${cause.message ?? ''} ${cause.responseBody ?? ''}`.replace(
        /\s+/g,
        ' ',
      );
    if (/No object generated/i.test(text))
      return { state: 'empty', ms: Date.now() - t, why: text.slice(0, 180) };
    const busy =
      [402, 408, 429, 500, 502, 503].includes(cause.statusCode) || cause.name === 'TimeoutError';
    const state = busy
      ? 'busy'
      : cause.statusCode === 404 || cause.statusCode === 410 || GONE.test(text)
        ? 'gone'
        : 'error';
    return { state, ms: Date.now() - t, why: text.slice(0, 180) };
  }
}

const rows = [];
for (const p of buildProviderChain()) {
  const json = await attempt(async (abortSignal) => {
    const { object } = await generateObject({
      model: p.model,
      schema,
      maxOutputTokens: tight,
      temperature: 0.3,
      maxRetries: 0,
      abortSignal,
      system: 'あなたは日本語の編集者です。',
      prompt: '「朝の散歩で気づいたこと」という日記に、題名を1つとタグを3つ付けてください。',
    });
    return object.title.trim() && object.tags.length > 0;
  });
  const text = await attempt(async (abortSignal) => {
    const r = await generateText({
      model: p.model,
      maxOutputTokens: wide,
      temperature: 0.7,
      maxRetries: 0,
      abortSignal,
      prompt:
        '朝の散歩で気づいたことを、一人称の日本語の日記として300字ほどで書いてください。本文だけを返してください。',
    });
    return r.finishReason !== 'length' && /[ぁ-ん]/.test(r.text) && r.text.length > 120;
  });
  rows.push({ name: p.name, company: defs.get(p.name).sdk, json, text });
  const show = (r) => `${r.state} ${r.ms}ms${r.why ? ` (${r.why})` : ''}`;
  console.log(`${p.name}\n  JSON: ${show(json)}\n  文章: ${show(text)}`);
}

const problems = [];
for (const r of rows) {
  const states = [r.json.state, r.text.state];
  if (states.includes('gone')) problems.push(`${r.name}: モデルが終了したか、名前が違います`);
  else if (states.includes('error')) problems.push(`${r.name}: 呼び方が合っていません`);
}
for (const id of ['VE-002', 'VE-006']) {
  const top = rows.find((r) => r.name === AGENT_ROUTES[id].preferredProviders[0]);
  if (top && ['empty', 'error'].includes(top.text.state))
    problems.push(`${id} の最優先 ${top.name} が文章を返しません`);
}
const alive = new Set(rows.filter((r) => r.text.state === 'ok').map((r) => r.company));
if (alive.size < 2)
  problems.push(`文章を書けた会社が ${alive.size} 社だけです。1社が止まると記事が出ません`);

const report = [
  `動いた会社: ${[...alive].join(', ') || 'なし'}`,
  ...rows.map((r) => `- ${r.name}: JSON ${r.json.state} / 文章 ${r.text.state}`),
  ...problems.map((p) => `❌ ${p}`),
].join('\n');
console.log(`\n${report}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
process.exit(problems.length ? 1 : 0);
