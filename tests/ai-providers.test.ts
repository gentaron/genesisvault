import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ═══════════════════════════════════════════════════════════════
// AI Providers — buildProviderChain
// ═══════════════════════════════════════════════════════════════

describe('AI Providers — buildProviderChain', () => {
  beforeEach(() => {
    // Clear env vars for clean test
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.CEREBRAS_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.HF_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('returns empty array when no API keys are set', async () => {
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain).toHaveLength(0);
  });

  it('includes Gemini providers when GEMINI_API_KEY is set', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain.map((p) => p.name)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-2.5-flash-lite',
    ]);
  });

  it('includes Groq provider when GROQ_API_KEY is set', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain.map((p) => p.name)).toEqual(['groq-gpt-oss-120b', 'groq-qwen3.8-27b']);
    expect(chain[0].rpm).toBe(30);
  });

  it('includes Cerebras provider when CEREBRAS_API_KEY is set', async () => {
    process.env.CEREBRAS_API_KEY = 'test-cerebras-key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain).toHaveLength(1);
    expect(chain[0].name).toBe('cerebras-gpt-oss-120b');
  });

  it('includes multiple OpenRouter free-tier models when OPENROUTER_API_KEY is set', async () => {
    process.env.OPENROUTER_API_KEY = 'test-or-key';
    const { buildProviderChain, OPENROUTER_FREE_MODELS } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain).toHaveLength(OPENROUTER_FREE_MODELS.length);
    expect(chain[0].name).toBe('openrouter-nemotron-3-ultra');
    expect(chain.map((c) => c.name)).toEqual(OPENROUTER_FREE_MODELS.map((m) => m.name));
  });

  it('only builds models the installed AI SDK can call (spec v2)', async () => {
    // v3 のモデルは、呼ぶ前に "Unsupported model version" で落ちる。予備が黙って死ぬ（LM-029）
    for (const k of ['GEMINI', 'GROQ', 'CEREBRAS', 'OPENROUTER'])
      process.env[`${k}_API_KEY`] = 'key';
    process.env.HF_TOKEN = 'key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    for (const p of buildProviderChain()) {
      expect([p.name, (p.model as { specificationVersion: string }).specificationVersion]).toEqual([
        p.name,
        'v2',
      ]);
    }
  });

  it('includes HuggingFace provider when HF_TOKEN is set', async () => {
    process.env.HF_TOKEN = 'test-hf-key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain).toHaveLength(1);
    expect(chain[0].name).toBe('huggingface');
  });

  it('maintains correct order with multiple providers', async () => {
    process.env.GEMINI_API_KEY = 'key';
    process.env.GROQ_API_KEY = 'key';
    process.env.CEREBRAS_API_KEY = 'key';
    process.env.OPENROUTER_API_KEY = 'key';
    process.env.HF_TOKEN = 'key';
    const { buildProviderChain, OPENROUTER_FREE_MODELS } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    expect(chain.map((p) => p.name)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-2.5-flash-lite',
      'groq-gpt-oss-120b',
      'groq-qwen3.8-27b',
      'cerebras-gpt-oss-120b',
      ...OPENROUTER_FREE_MODELS.map((m) => m.name),
      'huggingface',
    ]);
    expect(chain[chain.length - 1].name).toBe('huggingface');
  });

  it('each entry has model, rpm, and rpd', async () => {
    process.env.GEMINI_API_KEY = 'key';
    const { buildProviderChain } = await import('../src/lib/ai/providers');
    const chain = buildProviderChain();
    for (const entry of chain) {
      expect(entry).toHaveProperty('name');
      expect(entry).toHaveProperty('model');
      expect(entry).toHaveProperty('rpm');
      expect(entry).toHaveProperty('rpd');
      expect(typeof entry.rpm).toBe('number');
      expect(typeof entry.rpd).toBe('number');
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// AI Generate — callGeminiDirect (REST fallback)
// ═══════════════════════════════════════════════════════════════

describe('AI Generate — callGeminiDirect', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('returns null when GEMINI_API_KEY is not set', async () => {
    delete process.env.GEMINI_API_KEY;
    const { callGeminiDirect } = await import('../src/lib/ai/generate');
    const result = await callGeminiDirect('test prompt');
    expect(result).toBeNull();
  });
});
