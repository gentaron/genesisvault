/**
 * Stop common retrospective measurement/reporting claims before persistence.
 * This is deliberately conservative; it is not a general truth detector.
 * Only hypothetical examples and future tests are authorized in this lane.
 */
const ACTION =
  /(?:比べ|比較し|突き合わせ|計測し|測定し|測っ|記録し|検証し|確認し|使っ|試し|見返し|調べ)(?:てみ)?(?:た|ました)(?!ら|り|場合|とし)/u;
const IMPLIED =
  /(?:実測|計測|比較|検証|観測|歩数計|ログ)(?:の結果|の記録|データ|から分か|でわか|を見返すと)|(?:実際に|実体験で).{0,18}(?:わかった|分かった|明らか|確かめ)|(?:体感温度|疲労感).{0,18}(?:数度|[０-９0-9]+\s*(?:度|％|%))/u;
const HYPOTHETICAL =
  /(?:架空(?:の|例)|仮に|例えば|たとえば|未実施|測っていない|試していない|試したわけではない)/u;
/** 書き手ひとりの行為。「わたしたち」（読者をふくむ一般論）と「わたしの読み」（断った考え）は別。 */
const FIRST_PERSON = /(?:わたし|私)(?!たち|達|の読み|の考え)|自分で|手元で|うちの/u;
const SOURCE_OR_FUTURE = /^(?:出典[：:]|参照[：:]|参考資料[：:]|次に試すなら|今後の検証案[：:])/u;

export function editorialEvidenceIssues(
  title: string,
  description: string,
  body: string,
  /** 出典のある研究を紹介する記事か。そのときは、書き手が自分でやったと言う文だけを見る。 */
  thirdParty = false,
): string[] {
  return [title, description, body].flatMap((part, i) => {
    const risky = part.split(/[。！？\r\n]/u).some((raw) => {
      const sentence = raw.trim().replace(/^#+\s*/u, '');
      // 研究の紹介では、主語の無い「調べた」は研究した人の行為。事実との食い違いは校閲が見る
      if (thirdParty && !FIRST_PERSON.test(sentence)) return false;
      if (IMPLIED.test(sentence)) return true;
      return (
        ACTION.test(sentence) && !HYPOTHETICAL.test(sentence) && !SOURCE_OR_FUTURE.test(sentence)
      );
    });
    return risky ? [['title', 'description', 'body'][i]] : [];
  });
}

/** Require the exact approved source as a plain URL or markdown destination. */
export function hasEditorialCitation(body: string, required: string): boolean {
  return [...body.matchAll(/https:\/\/[^\s<>）)\]。]+/gu)].some(
    ([raw]) => raw.replace(/[.,、]$/u, '') === required,
  );
}
