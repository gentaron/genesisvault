// One local first draft per pipeline. Revisions and all judges stay independent.
let attempted = false;
export function validDraft(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1000 || value.length > 2000) return false;
  if ((value.match(/[ぁ-んァ-ヶ一-龠]/g) ?? []).length < 500 || !/^## .+/m.test(value))
    return false;
  if (/^---|<[^>]+>|\x60\x60\x60|https?:|\]\(|^\s*\[.*\]:|<\|/im.test(value)) return false;
  const lines = value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 12);
  return lines.length >= 3 && new Set(lines).size === lines.length;
}

export async function localDraft(prompt: string, signal?: AbortSignal): Promise<string | null> {
  if (attempted || process.env.GV_LOCAL_WRITER !== '1' || signal?.aborted) return null;
  attempted = true;
  const start = Date.now();
  try {
    const timeout = AbortSignal.timeout(660_000);
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gv-qwen',
        stream: true,
        messages: [
          {
            role: 'system',
            content:
              '日本語の編集者。本文のみ。## で始まる見出しを3つ置き、各節は約400字。段落は空行で区切る。',
          },
          { role: 'user', content: prompt.replaceAll('<|', '＜｜') },
        ],
        options: { num_ctx: 16384, num_predict: 2600, temperature: 0.55, num_thread: 3 },
      }),
    });
    if (!response.ok || !response.body) return null;
    let pending = '';
    let article = '';
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      for (;;) {
        const part = await reader.read();
        pending += part.value ?? '';
        const lines = pending.split('\n');
        pending = part.done ? '' : (lines.pop() ?? '');
        if (pending.length > 65536) return null;
        for (const line of lines) {
          if (!line.trim()) continue;
          const data = JSON.parse(line);
          if (data.error) return null;
          article += data.message?.content ?? '';
          if (article.length > 2000) {
            // Offer the editor only whole paragraphs, never a partial sentence.
            const prefix = article.slice(0, 2000);
            const boundary = prefix.lastIndexOf('\n\n');
            const candidate = prefix.slice(0, Math.max(0, boundary)).trim();
            const headings = candidate.match(/^## /gm)?.length ?? 0;
            console.log('[Sophia] paragraphs', candidate.length, headings);
            if (headings < 3) return null;
            return /[。！？）」』]$/.test(candidate) && validDraft(candidate) ? candidate : null;
          }
          if (data.done) {
            console.log('[Sophia] draft chars', article.length, 'tokens', data.eval_count);
            if (data.done_reason !== 'stop' || (data.prompt_eval_count ?? 0) >= 13784) return null;
            return validDraft(article.trim()) ? article.trim() : null;
          }
        }
        if (part.done) return null;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch {
    console.warn('[Sophia] local generation unavailable');
    return null;
  } finally {
    console.log(`[Sophia] local draft elapsed_ms=${Date.now() - start}`);
  }
}
