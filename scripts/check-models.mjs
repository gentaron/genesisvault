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
import { classifyFailure, findProblems } from '../src/lib/ai/model-health.ts';
import { buildProviderChain } from '../src/lib/ai/providers.ts';
import { AGENT_ROUTES } from '../src/lib/ai/routing.ts';
import { PIPELINE_CONFIG } from '../src/lib/pipeline/config.ts';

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
    return { ms: Date.now() - t, ...classifyFailure(e) };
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

const problems = findProblems(
  rows.map((r) => ({ name: r.name, company: r.company, json: r.json.state, text: r.text.state })),
  {
    書き手: AGENT_ROUTES['VE-002'].preferredProviders[0],
    審査役: AGENT_ROUTES['VE-006'].preferredProviders[0],
  },
);
const alive = new Set(rows.filter((r) => r.text.state === 'ok').map((r) => r.company));

const report = [
  `動いた会社: ${[...alive].join(', ') || 'なし'}`,
  ...rows.map((r) => `- ${r.name}: JSON ${r.json.state} / 文章 ${r.text.state}`),
  ...problems.map((p) => `❌ ${p}`),
].join('\n');
console.log(`\n${report}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
process.exit(problems.length ? 1 : 0);
