# 配布前の検査

Node 20 以降でルートから実行する。検査失敗時は公開を止め、該当ファイルを配布対象から外して再ビルドする。漏れた鍵は失効・再発行する。出力するファイル識別子は相対パスの SHA-256 の先頭12桁。

    node security/release-check.mjs --test
    node security/release-check.mjs --tracked
    bash security/ship-check.sh public

最後の引数は実際に配る展開済みディレクトリかファイルに置き換える。Linux、Go 1.24以上、Dockerが必要。ShipArmor v1.1.0 を固定コミットからビルドし、読み取り専用で recon と ship の dry-run を実行。検査結果の原文はアップロードしない。署名やファイル改変はしない。

Actions は追跡ファイルを検査し、public に対して ShipArmor を実行する。
追跡ファイル検査は既知の鍵形式と非公開ファイル名を検出する。配布物検査はさらにソース、デバッグ情報、未展開アーカイブ、シンボリックリンクを拒否する。未知の秘密や過去のコミット、公開済みコードの複製は防げない。機密処理は非公開サーバーに置く。PR検査だけで外部デプロイは停止しない。

https://github.com/huangzhuzhu75-bit/ShipArmor/tree/7e23c3b1247fc99a56a7a769057463b520241214

## 日次執筆

同じ日付の記事がなければ、標準Linuxランナー内の Ollama に Qwen3 4B Instruct 2507 Q4_K_M を読み込む。モデルファイルの SHA-256 は scripts/local-writer.sh に固定。ポートはループバックのみ。記事や鍵のディレクトリはコンテナに渡さない。初稿のプロンプトには過去記事の抜粋が含まれる。生成は一度、最大660秒。未完了や形式違反の場合は既存のプロバイダー順に戻る。編集や判定のための外部送信は残る。
GV_DISABLE_LOCAL をリポジトリ変数で 1 にすると停止。Local writing check では固定の題材で生成し、長さと形式だけを検証する。品質比較や公開は行わない。
