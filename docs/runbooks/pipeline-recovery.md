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

## 日次処理を CircleCI と InstaBox で切り替える

記事を生成し、verify:quick に合格した変更を main に送る。LINEAR_API_KEY があれば、当日記事の動画企画を Linear に登録して台帳を更新する。

1. [CircleCI](https://circleci.com/pricing/) で gentaron/genesisvault を接続する。通常の push では秘密情報を使わず検証する。日次処理には組織の context `genesisvault-daily` を作り、このプロジェクトの保護済み main にアクセスを限定する。制限できない場合は鍵を登録しない。
2. GV_PUSH_TOKEN、GEMINI_API_KEY。動画連携には LINEAR_API_KEY も登録する。必要に応じて CLOUDFLARE_ACCOUNT_ID、CLOUDFLARE_API_TOKEN、GROQ_API_KEY、QAIZ_BASE_URL を設定する。GitHub 用トークンはこのリポジトリの Contents 読み書きだけを許可した期限付きのものを使う。GitHub Secrets は自動では引き継がれない。
3. main に [Schedule Trigger](https://circleci.com/docs/guides/orchestrate/schedule-triggers/) を毎日 UTC 11時30分頃に1件作る。パラメーターは boolean の `daily=true` と enum の `provider=circleci`。InstaBox に移すときは同じスケジュールを `provider=instabox` に変更し、context に `INSTABOX_API_KEY` を追加する。両方のスケジュールを並行登録しない。
4. CircleCI の接続を確認後、GitHub のリポジトリ変数 `CIRCLECI_PRIMARY=true` で日次処理と通常テストの重複起動を止める。カバレッジ集計は GitHub の CI — Unit Tests から手動で実行できる。戻す場合は CircleCI のスケジュールを止めてから変数を削除する。

[InstaBox](https://instabox.sh/docs/ssh.md) では専用の一時マシンに最新 main を直接取得する。処理終了時に削除し、呼び出し元が落ちても作成から35分で削除される。無料プランで実行し、追加購入を無効にする。CircleCI から呼ぶと完了待ちにも CircleCI の時間を使う。

**CircleCI の枠が尽きた場合**は、他の実行が停止済みであることを確認し、信頼できる端末の最新 main で、上記の鍵を環境変数に設定して `bash scripts/run-daily.sh instabox` を実行する。Node.js、npm、SSH が必要。GitHub Actions も CircleCI も経由しない。実行途中の失敗では自動で別環境に再送しない。

- 当日の UTC 日付が `docs/agent-runs/last-completed` にある場合や当日の記事がある場合は再生成しない。審査保留も完了に含む。競合時は rebase せず最新 main の状態を確認する。
- 動画企画の受け渡しだけが失敗した場合は最新 main で `bun run video:brief --date YYYY-MM-DD` を実行し、data/video-briefs.json の差分を保存する。
- ブラウザテストは別設定。[InstaBox CI](https://instabox.sh/docs/ci.md) の GitHub App を接続し、リポジトリ変数 `GV_INSTABOX=true` で instabox-medium に移す。GitHub がジョブを配信できない間はこの経路は停止する。
