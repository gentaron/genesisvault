/**
 * 書く側への指示。審査で落ちた理由を、書く前に「どう書けば通るか」として渡す。
 *
 * 2026-12-22〜28 は7日続けて公開が止まった。審査の基準は正しく、書き手がその中身を
 * 知らされていなかった（LM-028）。ここは指示だけを持つ。合否と閾値は clef-review.ts のまま。
 */

import { editorialEvidenceIssues } from './editorial-evidence.js';

/** 書き手（Sophia）に毎回渡す。clef-review の concrete と editorial-evidence に対応する。 */
export const CONCRETE_GUIDE = `【具体例の書き方（型より優先。ここが欠けた原稿は公開されない）】
- 問いへの答えを、最初の3段落までに1文で言い切る。答えが場合で変わるなら、分かれ目になる条件を1つ言う
- その答えを支える具体例を、本文の中心に1つ置く。次のどれかで作る
  ア. 架空の例。「架空の例で考える」と書いてから、条件の違う2つを同じ書式で並べ、数・時刻・場所・文面まで書き、どこで差が出るかを示す
  イ. 計算。前提の数字を置き、途中の式も文で見せて、答えの数を出す
  ウ. 出典のある事実。企画指示に載っている一次資料だけを使い、URL を書く
- 例を出したら、「だから答えはこうなる」と問いに1文で戻す
- 最後に、この例では分からないことを1つだけ書く
- 例え話や気分の描写は、具体例の代わりにならない
- 試していないことを、済んだこととして書かない。「比べた」「測った」「試した」「確かめた」「調べた」「記録した」と過去形で書かず、「比べるなら」「試すなら」「架空の例では」にする`;

export function forbiddenTermsNote(terms: readonly string[]): string {
  return terms.length
    ? `【本文・題名・説明に一度も書かない語（比喩でも不可）】${terms.map((t) => `「${t}」`).join('')}`
    : '';
}

/** 審査の項目ごとの直し方。項目名だけ返しても、書き手は何を足せばよいか分からない。 */
export const FIX_HINTS: Record<string, string> = {
  concrete: `具体例が、問いの答えを支えていない。飾りを削り、次の指示どおりの例を1つ、本文の中心に入れ直すこと。\n${CONCRETE_GUIDE}`,
  on_brief: '企画指示の問いから話がそれている。問いの言葉を冒頭で使い、答えに関係ない段落を削る',
  gate: '読者が今日ひとつだけできることを、道具・場所・かかる時間まで書く',
  readability: '一文を短く切り、1段落に話を1つだけにする',
};

interface CheckLike {
  id: string;
  passed: boolean;
}
interface VerdictLike {
  passed: boolean;
  blocking: boolean;
  checks: CheckLike[];
}

const failures = (v: VerdictLike) => v.checks.filter((c) => !c.passed).length;
/** concrete は1つ落ちただけで公開が止まる。verdict.passed だけでは分からない。 */
const holdsPublication = (v: VerdictLike) =>
  v.blocking || v.checks.some((c) => c.id === 'concrete' && !c.passed);

/** このままでは公開が止まる原稿か。止まるなら、1度だけ書き直させる。 */
export function needsRewrite(verdict: VerdictLike, evidenceIssues: readonly string[]): boolean {
  return !verdict.passed || holdsPublication(verdict) || evidenceIssues.length > 0;
}

/** 書き直しを採用してよいか。止まる理由が増える書き直しは採らない。 */
export function preferRewrite(
  first: { verdict: VerdictLike; evidenceIssues: readonly string[] },
  second: { verdict: VerdictLike; evidenceIssues: readonly string[] },
): boolean {
  const holds = (d: typeof first) =>
    Number(holdsPublication(d.verdict)) + Number(d.evidenceIssues.length > 0);
  if (holds(first) !== holds(second)) return holds(second) < holds(first);
  if (first.verdict.passed !== second.verdict.passed) return second.verdict.passed;
  return failures(second.verdict) < failures(first.verdict);
}

export function buildEvidenceFeedback(issues: readonly string[]): string {
  return issues.length
    ? '実際にはしていない比較・計測・体験を、済んだこととして書いた文がある。過去形をやめ、「架空の例」か「次に試すなら」の文に直すこと。'
    : '';
}

/** 説明文（meta description）が、していない検証を済んだことのように言っていないか。 */
export function descriptionFeedback(description: string, thirdParty = false): string {
  return editorialEvidenceIssues('', description, '', thirdParty).length
    ? `前回の説明文「${description}」は、していない比較や検証を済んだこととして言っている。記事が答える問いと、読むと分かることだけを現在形で書くこと。`
    : '';
}

/** 最近の題名の結び。「〜て分かったこと」のような結びが3日続けて差し戻しの原因になった。 */
export function usedTitleEndings(titles: readonly string[], length = 8): string[] {
  return [
    ...new Set(
      titles.map((t) => t.replace(/[？?！!。」』\s]+$/u, '').slice(-length)).filter(Boolean),
    ),
  ];
}

/** 候補の中から、検査を通った最初の題名を選ぶ。全部だめなら、全候補の理由をまとめて返す。 */
export function pickTitle(
  candidates: readonly string[],
  check: (title: string) => string,
): { title: string | null; feedback: string } {
  const reasons: string[] = [];
  for (const title of new Set(candidates.map((t) => t.trim()).filter(Boolean))) {
    const reason =
      title.length < 8 || title.length > 50 ? `「${title}」は8〜50字の外` : check(title);
    if (!reason) return { title, feedback: '' };
    reasons.push(reason);
  }
  return { title: null, feedback: reasons.join('\n') };
}
