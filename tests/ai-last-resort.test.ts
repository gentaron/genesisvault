import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callGeminiDirect } from '../src/lib/ai/generate';
import { getTypeSafeProviderName, isTypeSafeConfigured } from '../src/lib/ai/providers';
import { PIPELINE_CONFIG } from '../src/lib/pipeline/config';

// 全モデルが落ちた日にだけ通る道。普段は動かないので、壊れていても分からない（LM-029）。
describe('last-resort Gemini REST call', () => {
  const asked: string[] = [];
  const reply = (answers: Response[]) =>
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(/models\/([^:]+):/.exec(url)?.[1] ?? '');
      return answers.shift();
    });
  const said = (text: string) =>
    Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

  beforeEach(() => {
    asked.length = 0;
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('asks a model that is still in the configured chain', async () => {
    reply([said(' こんにちは ')]);
    expect(await callGeminiDirect('挨拶して')).toBe('こんにちは');
    expect(PIPELINE_CONFIG.providers.chain.map((p) => p.model)).toContain(asked[0]);
  });

  it('moves on to the next model when the first one is retired', async () => {
    reply([new Response('model not found', { status: 404 }), said('代わりです')]);
    expect(await callGeminiDirect('挨拶して')).toBe('代わりです');
    expect(new Set(asked).size).toBe(2);
  });

  it('returns null instead of throwing when nothing answers or no key is set', async () => {
    reply([new Response('', { status: 500 }), new Response('', { status: 500 })]);
    expect(await callGeminiDirect('挨拶して')).toBeNull();
    vi.stubEnv('GEMINI_API_KEY', '');
    expect(await callGeminiDirect('挨拶して')).toBeNull();
  });
});

describe('Jev (judge-only) configuration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is active only when its key is set', () => {
    expect(getTypeSafeProviderName()).toBe('typesafe-jev');
    vi.stubEnv('TYPESAFE_API_KEY', '');
    expect(isTypeSafeConfigured()).toBe(false);
    vi.stubEnv('TYPESAFE_API_KEY', 'k');
    expect(isTypeSafeConfigured()).toBe(true);
  });
});
