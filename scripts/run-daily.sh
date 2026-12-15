#!/usr/bin/env bash
# Production only. CircleCI attaches the restricted context on main.
set -euo pipefail
case ${1:-circleci} in
  circleci) exec bash scripts/daily-backup.sh ;;
  instabox) ;;
  *) echo 'Expected circleci or instabox' >&2; exit 2 ;;
esac

: "${INSTABOX_API_KEY:?Missing InstaBox key}" "${GV_PUSH_TOKEN:?Missing repository token}"
export RUN_URL=${CIRCLE_BUILD_URL:-${RUN_URL:-}}
# Use a fresh machine, never an existing personal workspace. Bound its lifetime
# even if the caller disconnects before the cleanup handler runs.
cli=(npx --yes instabox@0.8.730)
box=$("${cli[@]}" create --template agent-browser --secrets none --delete-after 35m --ready-timeout 2m --json |
  node -pe 'const {id}=JSON.parse(require("fs").readFileSync(0)); if (!id) process.exit(1); id')
trap '"${cli[@]}" rm "$box" --yes' EXIT

# SSH supports the full 30-minute job. Pass only approved variables via stdin,
# never the local checkout, .env, CircleCI credentials or the InstaBox API key.
{
  echo 'set -euo pipefail'
  for key in LINEAR_API_KEY RUN_URL GV_PUSH_TOKEN GEMINI_API_KEY GROQ_API_KEY CEREBRAS_API_KEY OPENROUTER_API_KEY HF_TOKEN CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN TYPESAFE_API_KEY QAIZ_BASE_URL GV_LINEAR_AUTOSTART; do
    if [[ -n ${!key:-} ]]; then printf 'export %s=%q\n' "$key" "${!key}"; fi
  done
  cat <<'REMOTE'
git -c credential.helper= \
  -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GV_PUSH_TOKEN"; }; f' \
  clone --depth 1 --branch main https://github.com/gentaron/genesisvault.git job
cd job
timeout 30m bash scripts/daily-backup.sh
REMOTE
} | "${cli[@]}" ssh "$box" --no-paste -- bash -s
