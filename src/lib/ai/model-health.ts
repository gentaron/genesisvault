/**
 * 「設定のモデルはまだ本当に答えるか」の判定だけを持つ。呼び出しは scripts/check-models.mjs。
 * 予備は普段呼ばれないので、終了しても日々の実行からは分からない（LM-029）。
 */

/** ok=答えた / empty=答えたが使えない / busy=混雑・回数切れ・支払い / gone=終了 / error=呼び方が合わない */
export type ModelState = 'ok' | 'empty' | 'busy' | 'gone' | 'error';

export interface ModelRow {
  name: string;
  company: string;
  json: ModelState;
  text: ModelState;
}

const GONE =
  /not[ _-]?found|no longer|decommission|deprecat|does not exist|retired|no endpoints|unknown model/i;
const BUSY = [402, 408, 429, 500, 502, 503];

interface CallError {
  name?: string;
  message?: string;
  statusCode?: number;
  responseBody?: string;
}

export function classifyFailure(error: unknown): { state: ModelState; why: string } {
  const wrapped = error as CallError & { lastError?: CallError };
  const e = wrapped.lastError ?? wrapped;
  const why = [e.statusCode, e.message, e.responseBody]
    .filter((v) => v !== undefined && v !== '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .slice(0, 180);
  if (/No object generated/i.test(why)) return { state: 'empty', why };
  if (e.name === 'TimeoutError' || (e.statusCode && BUSY.includes(e.statusCode)))
    return { state: 'busy', why };
  if (e.statusCode === 404 || e.statusCode === 410 || GONE.test(why)) return { state: 'gone', why };
  return { state: 'error', why };
}

/** 直すべきことだけを返す。混雑や回数切れは待てば戻るので数えない */
export function findProblems(rows: ModelRow[], topModels: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const r of rows) {
    const states = [r.json, r.text];
    if (states.includes('gone')) problems.push(`${r.name}: モデルが終了したか、名前が違います`);
    else if (states.includes('error')) problems.push(`${r.name}: 呼び方が合っていません`);
  }
  for (const [role, name] of Object.entries(topModels)) {
    if (rows.find((r) => r.name === name)?.text === 'empty')
      problems.push(`${role} の最優先 ${name} が、使える文章を返しません`);
  }
  const alive = new Set(rows.filter((r) => r.text === 'ok').map((r) => r.company));
  if (alive.size < 2)
    problems.push(`文章を書けた会社が ${alive.size} 社だけです。そこが止まると記事が出ません`);
  return problems;
}
