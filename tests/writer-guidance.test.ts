import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERSONA } from '../src/lib/agents/shared';
import { buildClefFeedback, type ClefVerdict } from '../src/lib/pipeline/clef-review';
import {
  CONCRETE_GUIDE,
  descriptionFeedback,
  needsRewrite,
  pickTitle,
  preferRewrite,
  usedTitleEndings,
} from '../src/lib/pipeline/writer-guidance';

const generateText = vi.hoisted(() => vi.fn());
const generateObject = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/ai/generate.js', () => ({
  generateTextWithFallback: generateText,
  generateWithFallback: generateObject,
}));
afterEach(() => vi.clearAllMocks());

const meta = { providerUsed: 'fixture', attempts: 1, latencyMs: 1 };
const plan = { theme: '散歩・日常', topic: 't', angle: 'a', title: '題名', mood_hint: '思索' };

function verdict(failed: string[], passed = failed.length <= 1, blocking = false): ClefVerdict {
  const ids = ['on_brief', 'concrete', 'gate', 'readability'];
  return {
    available: true,
    passed,
    blocking,
    model: 'm',
    notes: [],
    checks: ids.map((id) => ({
      id,
      label: id,
      value: failed.includes(id) ? 0.4 : 0.8,
      threshold: 0.5,
      veto: id === 'on_brief',
      passed: !failed.includes(id),
    })),
  };
}

describe('書き直しの機会（LM-028）', () => {
  it('具体例だけ落ちた日も、公開を見送る前に書き直させる', () => {
    expect(verdict(['concrete']).passed).toBe(true);
    expect(needsRewrite(verdict(['concrete']), [])).toBe(true);
  });

  it('公開が止まらない小さな不合格では書き直さない', () => {
    expect(needsRewrite(verdict(['gate']), [])).toBe(false);
    expect(needsRewrite(verdict([]), [])).toBe(false);
    expect(needsRewrite(verdict([]), ['body'])).toBe(true);
  });

  it('止まる理由が消えた書き直しだけを採る', () => {
    const d = (failed: string[], evidenceIssues: string[] = [], blocking = false) => ({
      verdict: verdict(failed, undefined, blocking),
      evidenceIssues,
    });
    expect(preferRewrite(d(['concrete']), d(['gate']))).toBe(true);
    expect(preferRewrite(d(['concrete']), d(['concrete']))).toBe(false);
    expect(preferRewrite(d(['gate']), d(['concrete']))).toBe(false);
    expect(preferRewrite(d(['gate', 'readability']), d(['on_brief'], [], true))).toBe(false);
  });

  it('差し戻し文に、項目名だけでなく直し方が入る', () => {
    expect(buildClefFeedback(verdict(['concrete']))).toContain('架空の例');
  });
});

describe('題名', () => {
  it('候補のうち、検査を通った最初のものを選ぶ', () => {
    const check = (t: string) => (t.includes('分かったこと') ? '結びの使い回し' : '');
    expect(pickTitle(['月を撮って分かったこと', '地平線の月は写真だと縮む理由'], check).title).toBe(
      '地平線の月は写真だと縮む理由',
    );
  });

  it('全部だめなら、全候補の理由をまとめて返す', () => {
    const out = pickTitle(['月を撮って分かったこと', '短い'], () => 'だめ');
    expect(out.title).toBeNull();
    expect(out.feedback).toContain('だめ');
    expect(out.feedback).toContain('8〜50字');
  });

  it('最近の題名の結びを取り出す', () => {
    expect(usedTitleEndings(['道の角を数えて分かったこと', '月はなぜ大きいのか？'], 6)).toEqual(
      ['分かったこと', '大きいのか'].map((s) => expect.stringContaining(s)),
    );
  });
});

describe('執筆陣に渡る指示', () => {
  it('Sophia には、具体例の書き方と書かない語が必ず届く', async () => {
    generateText.mockResolvedValue({ text: '本文', ...meta });
    const { runSophia } = await import('../src/lib/agents/runners');
    const seo = { tags: [], keywords: ['k'], description: '' };
    for (const format of ['', '型']) await runSophia(plan, seo, [], '', '', '', format);
    for (const [call] of generateText.mock.calls) {
      expect(call.prompt).toContain(CONCRETE_GUIDE);
      expect(call.prompt).toContain('一度も書かない語');
    }
  });

  it('Lena には題名の候補を複数出させ、受け取った候補をそのまま返す', async () => {
    generateObject.mockResolvedValue({
      value: { topic: 't', angle: 'a', title: '一つ目', alt_titles: ['二つ目'], mood_hint: '思索' },
      ...meta,
    });
    const { runLena } = await import('../src/lib/agents/runners');
    const out = await runLena([], [], plan.theme);
    expect(out.alt_titles).toEqual(['二つ目']);
    expect(generateObject.mock.calls[0][0].prompt).toContain('alt_titles');
  });

  it('Chloe の説明文が「検証した」と言ったら、1度だけ書き直させる', async () => {
    const seo = (description: string) => ({
      value: { tags: ['a'], keywords: ['b'], description },
      ...meta,
    });
    generateObject
      .mockResolvedValueOnce(seo('同じ確率のくじを比べた結果を紹介します。'))
      .mockResolvedValueOnce(seo('同じ確率のくじが、なぜ違って見えるのかを考えます。'));
    const { runChloe } = await import('../src/lib/agents/runners');
    expect((await runChloe(plan)).description).toContain('なぜ違って見えるのか');
    expect(generateObject).toHaveBeenCalledTimes(2);
    expect(descriptionFeedback('同じ確率のくじが、なぜ違って見えるのかを考えます。')).toBe('');
  });

  it('人物設定が、書いてはいけない題材を好きだと言わない（AGENTS.md §13.5）', () => {
    expect(PERSONA).not.toMatch(/貯金|貯蓄|家計簿/);
  });
});
