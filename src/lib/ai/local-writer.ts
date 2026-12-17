// One local first draft per pipeline. Revisions and all judges stay independent.
let attempted = false;
export function validDraft(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1000 || value.length > 2000) return false;
  if ((value.match(/[ぁ-んァ-ヶ一-龠]/g) ?? []).length < 500 || !/^## .+/m.test(value)) return false;
  if (/^---|<[^>]+>|\x60\x60\x60|https?:|\]\(|^\s*\[.*\]:|<\|/im.test(value)) return false;
  const lines = value.split('\n').map(line => line.trim()).filter(line => line.length > 12);
  return lines.length >= 3 && new Set(lines).size === lines.length;
}

export async function localDraft(prompt: string, signal?: AbortSignal): Promise<string | null> {
  if (attempted || process.env.GV_LOCAL_WRITER !== '1' || signal?.aborted) return null;
  attempted = true;
  const start = Date.now();
  try {
    const timeout = AbortSignal.timeout(360_000);
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gv-qwen',
        stream: false,
        messages: [{ role: 'user', content: prompt }],
        options: { num_ctx: 16384, num_predict: 2600, temperature: 0.55, num_thread: 3 },
      }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      done?: boolean;
      done_reason?: string;
      message?: { content?: string };
      prompt_eval_count?: number;
    };
    const article = data.message?.content?.trim();
    if (!data.done || data.done_reason !== 'stop' || (data.prompt_eval_count ?? 0) >= 13784) return null;
    return validDraft(article) ? article : null;
  } catch {
    return null;
  } finally {
    console.log('[Sophia] local draft elapsed_ms=' + (Date.now() - start));
  }
}
