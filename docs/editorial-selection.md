# 記事選定の来歴と公開条件

従来の公開パスでは、InfoCollect の旧 KB を取得できなければ固定ネタや一般トレンドに寄り、出典のない体験談でも審査のソフト項目だけなら通った。新しいレーンは「一つの問い・答え・確かめ方」を一つの企画として扱う。定期トリガーは変更しない。答えられる原稿がなければ、その回は記事を出さない。

| 供給元 | 読むもの | 読まないもの |
| --- | --- | --- |
| InfoCollect | ORACLEの自作FAQ検証方法、別途公開利用とAI処理が確認された7日以内のリリース・メタデータ | 旧PWA/KB、研究専用レーダーのログ、第三者の本文 |
| Assetlog | リスク範囲の考え方。計算例は架空ケースのみ | 保有・口座・評価額、増減率、私的ダッシュボード、CELINTから取得した市場情報 |
| GVKWHW MCP | 公開記事を出典に持つ検証方法カードを、必要な範囲だけ取り込む | 非公開のカード、原文エクスポート、トークン。外部MCPへの自動接続なし |
| CELINT | 判断専用の小型モデルを、通常の執筆と分離する設計 | CELINT/QAIZのデータ、認証、公開経路の再利用 |

実装時点では InfoCollect の第三者出所の承認台帳は空。本番に取り込めるライブレコードは **0件**。それと、最近リリースがなかったことは別。Assetlog 本体および CELINT の保護設定は変更しない。

## リリース情報を追加するとき

`config/editorial-release-approvals.json` は空配列から開始する。出所ごとの自動取得、保存、モデル処理と公開利用を実際に確認した担当者が、承認証跡と一緒に PR でレビューする。研究専用スコープのレコードを転用しない。恒久許可にせず、期限切れは落とす。以下は形式だけの架空例。

```json
[{"origin":"infocollect","approval":"public-editorial-and-ai","reviewRef":"R-EXAMPLE","repository":"example/tool","version":"v1.2.3","published":"2026-12-08","reviewedUntil":"2026-12-10"}]
```

固定スキーマ以外は破棄する。本文と任意URLは受け付けない。GitHub 公式リリースのアドレスを構築するだけで、自動取得しない。発表・配布・環境での動作・性能を別扱いにする。

## 軽量判別

既存の Clef/Jev を通常経路として残す。CELINTと同型の [LiquidAI d1-2B GGUF](https://huggingface.co/LiquidAI/d1-2B-GGUF) を試す場合は、検証済みの固定版モデルと llama.cpp を、権限を分けたプロセスで `127.0.0.1:8080` に起動し、`GV_D1_LOCAL=1` を付ける。公開ポート、外部URL、資格情報、自動ダウンロードは使わない。既存のAPIキーをローカルモデルに渡さない。llama.cpp b11960 以降のネイティブ判断用 `/v1/systemone` に `choice` の質問を送り、`answers.winner.choice` の候補IDだけを使う。候補IDと型制限を通った候補の短い情報だけを送り、スコア差0.08以内の候補から最大6件を判定する。応答異常・不明・タイムアウトは記号順位のみ。モデルの判定は事実確認ではない。デフォルトの Actions で新たに D1 を起動する構成にはなっていない。採用前に日本語の実例で、採否一致・棄権・遅延・分野偏りを別々に測定する。

実測した組み合わせは llama.cpp b12393 と LiquidAI d1-2B Q4_K_M。接続確認はローカルで、次のように隔離して行う（ダウンロードは別途ベンダーのハッシュを確認する）。

```sh
llama-server --model /path/to/d1-2B-Q4_K_M.gguf --host 127.0.0.1 --port 8080 \
  --ctx-size 1024 -b 1024 -ub 1024 --threads 2 --parallel 1 \
  --cors-origins localhost --no-cors-credentials --no-agent --no-webui
bun scripts/editorial-d1-smoke.mjs
```

接続確認には架空の企画だけを送り、許可候補または棄権と、生成トークン0を検査する。一回の合格は接続のみを示し、記事の選定精度や実運用の速さを保証しない。CLIテストが終わったら専用サーバを停止する。

参照: InfoCollect ORACLE の自作デモ、Assetlog のリスクモデル実装、GVKWHW MCPのカード `place-models-on-release-stages`（Genesis Vault / Mina Eureka、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)、[カードの原出典](https://note.com/gensnotes/n/n685c31912508)）。紹介文は本変更で再構成した。
