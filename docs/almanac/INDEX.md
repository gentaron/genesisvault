<!-- 自動生成ファイル。手で編集しないこと。再生成: `bun run almanac` -->

# INDEX — ADR と Runbook

このリポジトリで「なぜそうなっているか」を探すときの入口。
設計判断は ADR、壊れたときの手順は Runbook にある。

## ADR — 設計判断の記録（30件）

不可逆な決定と、その理由。新しい ADR は次の番号を使うこと（番号の重複は `bun run verify` で失敗する）。

| # | タイトル | Status | Date |
|---|---------|--------|------|
| 0001 | [ADR 0001: Foundation (Phase α)](../adr/0001-foundation-alpha.md) | Accepted | 2026-05-05 |
| 0002 | [ADR 0002: Tailwind CSS v4 Design System (Phase β)](../adr/0002-tailwind-beta.md) | Accepted | 2026-05-05 |
| 0003 | [ADR-0003: AI Fallback Chain via Vercel AI SDK 5 (Phase γ)](../adr/0003-ai-fallback-chain.md) | Accepted | 2026-05-06 |
| 0004 | [ADR-0004: Paywall Security — Astro API Routes + HMAC-Signed Cookies (Phase δ)](../adr/0004-paywall-security.md) | Superseded (Phase δ replaces original implementation) | 2026-05-06 (updated) |
| 0005 | [ADR-0005: viem 2 + EIP-6963 for Web3 Type Safety](../adr/0005-viem-web3.md) | Accepted (updated for Phase epsilon) | — |
| 0006 | [ADR-0006: Test Suite — Vitest 4 + Playwright 1.50](../adr/0006-test-suite.md) | Accepted | — |
| 0007 | [ADR-0007: Observability Stack](../adr/0007-observability.md) | Accepted (Phase η — Implemented) | 2026-05-05 (drafted), 2026-05-06 (implemented) |
| 0008 | [ADR-0008: Agent Pipeline Hardening](../adr/0008-agent-hardening.md) | Accepted | 2026-05-05 |
| 0009 | [ADR-0009: Prompt Versioning](../adr/0009-prompt-versioning.md) | Accepted | 2026-05-06 |
| 0010 | [ADR-0010: OpenRouter Tier Diversification (Phase γ.2)](../adr/0010-provider-diversification.md) | Accepted | 2026-07-03 |
| 0011 | [ADR-0011: AI Slop Detection in the Quality Gate](../adr/0011-ai-slop-detection.md) | Accepted | 2026-07-03 |
| 0012 | [ADR-0012: Test Strategy — Vitest 4 + Playwright 1.50](../adr/0012-test-strategy.md) | Updated (Phase ζ) | — |
| 0013 | [ADR-0013: Pipeline State Machine](../adr/0013-pipeline-state-machine.md) | Accepted | 2026-05-06 |
| 0014 | [ADR-0014 — Phase ι: ティア制エージェントルーティングと品質ゲート配線](../adr/0014-tiered-agent-routing.md) | Accepted | 2026-07-04 |
| 0015 | [ADR-0015: ワークフロー再構成 — 宣言的設定・契約としての仕様・決定論的検証・記憶インフラ（Phase κ）](../adr/0015-workflow-restructure.md) | Accepted | 2026-07-28 |
| 0016 | [ADR-0016: 囲い（審査層）— 見逃しを設計で潰す（Phase λ）](../adr/0016-the-enclosure.md) | Accepted | 2026-07-29 |
| 0017 | [ADR-0017: 記事から動画への受け渡し — Linear を境界にする（Phase μ）](../adr/0017-video-brief-handoff.md) | Accepted | 2026-08-04 |
| 0018 | [ADR-0018: 外の景色を取り込み、到達点を後退させない（Phase ν）](../adr/0018-trend-radar-and-continuity-gate.md) | Accepted | 2026-08-05 |
| 0019 | [ADR-0019: フルPWA対応とHTMLのアクセシビリティ・SEO強化](../adr/0019-pwa-and-html-hardening.md) | — | — |
| 0020 | [ADR-0020: 財務パルス × ニューロシンボリック選定（Jev）× IDEAZ の型](../adr/0020-neuro-symbolic-selection-and-finance-pulse.md) | — | — |
| 0021 | [ADR-0021: 挿絵（決定論 SVG + FLUX.1 schnell）と Magic Move（View Transitions）](../adr/0021-cover-art-and-magic-move.md) | — | — |
| 0022 | [ADR-0022: サイト内アクセスカウンタ — KV への INCR をブラウザから叩く](../adr/0022-access-counter.md) | Accepted | 2026-08-18 |
| 0023 | [ADR-0023: 判断AI v2 — 記号審査 + 陪審（PoLL）+ 双対質問](../adr/0023-judge-ai-v2-jury.md) | Accepted | 2026-11-23 |
| 0024 | [ADR-0024: 本番の暗号資産販売を閉じ、x402 はテストネット専用で作る](../adr/0024-commerce-gate-and-testnet-x402.md) | Accepted（Decision 3 は ADR-0027 で置き換え） | 2026-12-29 |
| 0025 | [ADR-0025: 全記事を無料で公開する](../adr/0025-all-articles-free.md) | Accepted | 2026-12-29 |
| 0026 | [ADR-0026: 感想のエッセイをやめ、「なるほど」のある発見の記事にする](../adr/0026-discovery-articles.md) | Accepted | 2026-12-29 |
| 0027 | [ADR-0027: x402 をテスト公開し、本番の受け口は台帳の内側に作る](../adr/0027-x402-live-path.md) | Accepted（Decision 1 の公開は ADR-0028 で取り消し） | 2026-12-30 |
| 0028 | [ADR-0028: x402 を一般公開しない](../adr/0028-x402-closed.md) | Accepted | 2026-12-30 |
| 0029 | [ADR-0029: x402 を Solana と複数の EVM チェーンに対応させる](../adr/0029-x402-solana-and-more-chains.md) | Accepted | 2026-12-30 |
| 0030 | [ADR-0030: x402 に注文の番号（payment-identifier）を足し、二重の支払いを防ぐ](../adr/0030-x402-payment-identifier.md) | Accepted | 2026-12-30 |

## Runbook — 手順書（10件）

壊れたとき・運用するときに読むもの。

| 手順書 | Status |
|--------|--------|
| [Agent Pipeline Runbook](../runbooks/agent-pipeline.md) | — |
| [Incident Response Runbook](../runbooks/incident-response.md) | — |
| [Issue Triage Runbook](../runbooks/issue-triage.md) | — |
| [Observability Runbook](../runbooks/observability.md) | — |
| [Paywall Runbook](../runbooks/paywall.md) | — |
| [Pipeline Recovery Runbook](../runbooks/pipeline-recovery.md) | — |
| [Testing Runbook](../runbooks/testing.md) | — |
| [Runbook: 記事 → Linear → 動画](../runbooks/video-brief.md) | — |
| [Wallet Runbook — Phase epsilon](../runbooks/wallet.md) | — |
| [x402 Runbook](../runbooks/x402.md) | — |

## その他の記憶

| ファイル | 中身 |
|---------|------|
| [INVARIANTS.md](./INVARIANTS.md) | 壊してはいけない前提と、その守り方 |
| [LANDMINES.md](./LANDMINES.md) | 一度踏んだ罠と回避策 |
| [../lore-tech-mapping.md](../lore-tech-mapping.md) | 世界観と実装の対応 |
| [../budgets.md](../budgets.md) | 無料枠の予算管理 |
| [../security.md](../security.md) | セキュリティ方針 |
