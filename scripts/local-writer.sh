#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d)
cd "$dir"
curl -fsSL --retry 2 --max-time 300 -o writer.gguf https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf
echo '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597  writer.gguf' | sha256sum -c -
echo 'FROM /weights/writer.gguf' > Modelfile
docker run -d --name gv-writer --memory=7g --cpus=3 --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:11434:11434 -v "$dir:/weights:ro" -e OLLAMA_NUM_PARALLEL=1 ollama/ollama:0.12.6
for i in {1..30}; do curl -fsS http://127.0.0.1:11434/api/version && break; sleep 1; done
docker exec gv-writer ollama create gv-qwen -f /weights/Modelfile >/dev/null 2>&1
echo 'GV_LOCAL_WRITER=1' >> "$GITHUB_ENV"
