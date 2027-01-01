import { describe, expect, it } from 'vitest';
import { classifyFailure, findProblems, type ModelRow } from '../src/lib/ai/model-health';

const row = (name: string, company: string, text: ModelRow['text'] = 'ok'): ModelRow => ({
  name,
  company,
  json: 'ok',
  text,
});

describe('classifyFailure — 実際に返ってきた失敗で確かめる', () => {
  it.each([
    [{ statusCode: 404, message: 'x' }, 'gone'],
    [
      { statusCode: 400, message: 'The model `llama-3.3-70b-versatile` has been decommissioned' },
      'gone',
    ],
    [{ statusCode: 402, message: 'Payment Required' }, 'busy'],
    [{ lastError: { statusCode: 429, message: 'rate-limited upstream' } }, 'busy'],
    [{ name: 'TimeoutError', message: 'timed out' }, 'busy'],
    [{ message: 'No object generated: the model did not return a response.' }, 'empty'],
    [{ message: 'Unsupported model version v3 for provider "openrouter"' }, 'error'],
  ])('%j → %s', (error, state) => {
    expect(classifyFailure(error).state).toBe(state);
  });
});

describe('findProblems', () => {
  const healthy = [row('a', 'google'), row('b', 'groq')];

  it('2社が答えていれば、混雑は問題にしない', () => {
    expect(findProblems([...healthy, row('c', 'openrouter', 'busy')], { writer: 'a' })).toEqual([]);
  });

  it('予備が終了したら、最優先が元気でも知らせる', () => {
    expect(findProblems([...healthy, row('c', 'openrouter', 'gone')], {})[0]).toContain(
      'c: モデルが終了',
    );
    expect(findProblems([...healthy, row('c', 'openrouter', 'error')], {})[0]).toContain(
      'c: 呼び方',
    );
  });

  it('1社しか残っていなければ知らせる', () => {
    expect(findProblems([row('a', 'google'), row('a2', 'google')], {})[0]).toContain('1 社だけ');
  });

  it('書き手の最優先が使えない文章を返したら知らせる', () => {
    expect(findProblems([...healthy, row('w', 'google', 'empty')], { 書き手: 'w' })[0]).toContain(
      '書き手',
    );
  });
});
