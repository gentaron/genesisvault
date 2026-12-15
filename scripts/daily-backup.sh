#!/usr/bin/env bash
# Run only on a fresh checkout of trusted main. Never rebase competing posts.
set -euo pipefail
day=$(date -u +%F)
marker=docs/agent-runs/last-completed
if [[ $(cat "$marker" 2>/dev/null || true) == "$day" ]] ||
   compgen -G "src/content/posts/$day-*.md" >/dev/null; then
  echo "$day already handled, skipping daily run"
  exit 0
fi

: "${GV_PUSH_TOKEN:?Missing repository-scoped Contents write token}"
: "${GEMINI_API_KEY:?Missing Gemini API key}"
token=$GV_PUSH_TOKEN
unset GV_PUSH_TOKEN INSTABOX_API_KEY
version=$(node -p "require('./package.json').packageManager")
npm install --prefix /tmp/gv-bun "$version"
export PATH="/tmp/gv-bun/node_modules/.bin:$PATH"
bun install --frozen-lockfile
bun scripts/sync-ideaz.mjs || echo 'Using cached IDEAZ'
bun scripts/sync-note.mjs || echo 'Using cached notes'
NODE_ENV=production PUBLIC_GIT_SHA=$(git rev-parse HEAD) bun scripts/auto-post.mjs
bun run verify:quick
[[ $(date -u +%F) == "$day" ]] || exit 1
bash scripts/commit-daily.sh "$day"
# Only the push receives this credential. A stale checkout must fail closed.
push_main() {
  GV_PUSH_TOKEN=$token git -c credential.helper= \
    -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GV_PUSH_TOKEN"; }; f' \
    push https://github.com/gentaron/genesisvault.git HEAD:refs/heads/main
}
push_main

# Hand off only after the article is on main. A failed handoff must never
# trigger another article generation. The brief command deduplicates by slug.
if [[ -n ${LINEAR_API_KEY:-} ]]; then
  bun run video:brief --date "$day" || echo 'Linear handoff failed; inspect the daily log' >&2
  git add data/video-briefs.json
  if ! git diff --staged --quiet; then
    git -c user.email=action@github.com -c user.name='Mina Eureka Ernst [Bot]' \
      commit -m "chore: 動画ブリーフ台帳を更新 $day"
    push_main
  fi
fi
