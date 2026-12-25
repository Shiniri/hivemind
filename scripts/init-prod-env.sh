#!/usr/bin/env bash
# Writes .env for docker-compose.prod.yml: random database passwords, Cortecs models.
# Prompts for the Cortecs API key without showing it. Never overwrites an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -e .env ]; then
  echo ".env already exists; not touching it." >&2
  exit 1
fi

secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

read -rsp 'Cortecs API key: ' key
echo
if [ -z "$key" ]; then
  echo 'No key entered; nothing written.' >&2
  exit 1
fi

umask 077
cat > .env <<ENV
POSTGRES_USER=hivemind
POSTGRES_PASSWORD=$(secret)
POSTGRES_DB=hivemind
HIVEMIND_APP_PASSWORD=$(secret)
HIVEMIND_CONSOLIDATOR_PASSWORD=$(secret)

EMBEDDING_BASE_URL=https://api.cortecs.ai/v1
EMBEDDING_API_KEY='$key'
EMBEDDING_MODEL=bge-m3
EMBEDDING_DIMENSIONS=1024

LLM_BASE_URL=https://api.cortecs.ai/v1
LLM_API_KEY='$key'
LLM_MODEL=qwen3.8-27b
# Without this the model never sees the answer schema.
LLM_STRUCTURED_OUTPUTS=true
# Reasoning models can take longer than the 30s default.
MODEL_TIMEOUT_MS=120000
ENV
echo 'Wrote .env (readable only by you).'
