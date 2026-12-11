import { strict as assert } from 'node:assert';
import { performance } from 'node:perf_hooks';
import { localEditorialPick } from '../src/lib/selection/local-editorial-judge.ts';

const features = { deficit: 0.5, salience: 0.5, novelty: 0.7 };
const candidates = [
  { id: 'c01', theme: 'AI・テクノロジー', hook: '今週のAI自動化をまとめる。検証方法は未定。', symbolic: 0.79, features },
  { id: 'c02', theme: 'AI・テクノロジー', hook: '小型AIは架空の12見出しを選別できる？採否を先に人間が決め、ルールだけの場合と正答率を比較する。', symbolic: 0.8, features },
];
let observed;
const start = performance.now();
const selection = await localEditorialPick(candidates, async (url, init) => {
  const response = await fetch(url, init);
  if (!response.ok) {
    console.log('HTTP', response.status, (await response.clone().text()).slice(0, 600));
    return response;
  }
  observed = await response.clone().json();
  return response;
});
const choice = observed?.answers?.winner?.choice;
assert.equal(observed?.answers?.winner?.type, 'choice');
assert.ok(['c01', 'c02', 'ABSTAIN'].includes(choice));
assert.equal(observed?.usage?.output_tokens, 0);
assert.equal(selection, choice === 'ABSTAIN' ? null : choice);
console.log(JSON.stringify({ choice, selection, probabilities: observed.answers.winner.probabilities,
  output_tokens: observed.usage.output_tokens, elapsed_ms: Math.round(performance.now() - start) }));
