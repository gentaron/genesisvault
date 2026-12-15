#!/usr/bin/env bash
set -euo pipefail
day=${1:?Missing UTC day}
# A successful editorial hold is final too. Commit its marker with the ledger.
echo "$day" > docs/agent-runs/last-completed
git add src/content/posts/*.md docs/agent-runs/ data/continuity-ledger.json data/trend-radar.json
for p in data/finance-pulse.json data/published-titles.json data/thumbnails.json data/vault docs/selection-runs docs/gate-runs prompts/ideaz public/art; do
  if [[ -e "$p" ]]; then git add "$p"; fi
done
if git diff --staged --quiet; then exit 0; fi
msg="chore: 観測・審査ログ $day"
if git diff --staged --name-only | grep '^src/content/posts/' >/dev/null; then
  msg="New post: $day — Multi-Agent AI Pipeline"
fi
git -c user.email=action@github.com -c user.name='Mina Eureka Ernst [Bot]' commit -m "$msg"
