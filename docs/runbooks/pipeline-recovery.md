# Pipeline Recovery Runbook

## How to Manually Resume a Failed Pipeline

### 1. Check the latest checkpoint

```bash
bun run gen:resume
```

This shows the current state, which agent needs to run next, and the runId.

### 2. Resume a specific run

```bash
bun run gen:resume run-2026-05-06-a3b4c1
```

### 3. Delete a stuck checkpoint

If the checkpoint is corrupt or you want a fresh run:

```bash
rm -rf .pipeline-state/
```

Then re-run the pipeline:
```bash
bun run auto-post
```

### 4. Skip a stuck phase

If a specific agent keeps failing:

1. Edit the checkpoint JSON in `.pipeline-state/{runId}.json`
2. Manually add the failed agent's output (copy from a previous successful run)
3. Advance the `phase` field to the next step
4. Run `bun run gen:resume {runId}` to verify
5. Run `bun run auto-post` to continue

### 5. Roll back a bad prompt

If a recent prompt change caused quality regressions:

1. Navigate to `prompts/{agent}/`
2. Delete or rename the current version
3. The pipeline will fall back to the previous version
4. Verify with `bun run gen:dry`

### 6. Force a re-run for today

If today's article already exists but you want to regenerate:

1. Delete the existing article: `rm src/content/posts/2026-05-06-*.md`
2. Clear checkpoints: `rm -rf .pipeline-state/`
3. Re-run: `bun run auto-post`

## Common Failure Scenarios

| Scenario | Recovery |
|----------|----------|
| Nova fails (no theme selected) | Fallback: deterministic least-used theme. Pipeline continues. |
| Lena fails (no title) | Fallback: picks from THEMES titles. Pipeline continues. |
| Sophia fails (no body) | Fallback: template body from FALLBACK_BODIES. Pipeline continues. |
| Iris fails (no edit) | Original Sophia draft is used. Pipeline continues. |
| Quality gate fails | Pipeline uses best available output and logs a warning. |
| All agents fail | Pipeline uses generateFallbackPost() with a template body. |
| CI timeout (GitHub Actions) | Pipeline auto-resumes from checkpoint on next run. |

## GitHub Actions が起動しない日の運用

時刻は UTC。GitHub の支払いエラーや利用枠の停止は、別のランナーに切り替えてもジョブが配信されない場合がある。日次処理には独立したスケジュールを使う。

| 時刻 | 実行場所 | 役割 |
| --- | --- | --- |
| 11時30分 | GitHub Actions | 通常投稿、観測、Linear 連携 |
| 12時30分頃 | CircleCI | main で日次処理が未完了なら投稿・審査・台帳更新 |
| 14時30分 | Azure Pipelines | まだ未完了なら同じ処理を最長25分実行 |

各サービスで自動課金・追加枠の購入を無効にし、無料枠を確認してから有効化する。GitHub Secrets は他社に引き継がれない。

1. [CircleCI](https://circleci.com/pricing/) でこのリポジトリを接続する。通常のブランチでは秘密情報なしで verify が走る。[Schedule Trigger](https://circleci.com/docs/guides/orchestrate/schedule-triggers/) は main に毎日1回、上表の時間帯、boolean パラメーター `daily=true` で作成する。組織の context `genesisvault-daily` はこのプロジェクトの保護された main に限定する。制限を設定できない場合は秘密情報を登録しない。
2. [Azure Pipelines](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs) は非公開プロジェクトで無料枠が付与済みの場合だけ使う。月1,800分の枠には Azure サブスクリプションの紐付けが必要。既存 YAML として `azure-pipelines.yml` を選び、変数グループ `genesisvault-daily` はこのパイプラインだけに許可し、Branch control で refs/heads/main に限定する。毎日25分でも31日で775分。ほかのプロジェクトとの共有分は別途確認する。
3. 両方に `GV_PUSH_TOKEN`（このリポジトリの Contents 読み書きだけを許可した期限付きトークン）、`GEMINI_API_KEY`、`GROQ_API_KEY`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`QAIZ_BASE_URL` を設定する。鍵は秘密変数にする。main への通常 push が許可されていることを確認する。保護ルールを迂回しない。予備側は Linear と VAIZ への通知を行わない。
4. [InstaBox CI](https://instabox.sh/docs/ci.md) の GitHub App をこのリポジトリに接続後、Actions のリポジトリ変数 `GV_INSTABOX=true` で E2E のみ無料対応の instabox-medium に移す。起動上限で待機したら変数を削除し、再実行する。GitHub がジョブを配信できない間は使えない。

### 切り替えの確認

- main の `docs/agent-runs/last-completed` が当日の UTC 日付、または当日記事があれば予備は依存関係の取得前に終了する。審査による公開保留も完了に含む。記事の有無と審査理由は docs/gate-runs と docs/selection-runs で確認する。
- 検証失敗やタイムアウトでは完了日を更新しない。並行更新で push が拒否された場合は最新 main の完了日を確認し、未完了なら新しいチェックアウトで再実行する。古い原稿を rebase しない。
- GitHub 復旧後に予備の消費を止める場合は CircleCI のスケジュールと Azure のパイプラインを停止する。執筆用 API の利用枠は CI と独立している。
