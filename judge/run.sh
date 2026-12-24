#!/bin/sh
# Builds and starts the judge against the local API. Set JUDGE_RUNTIME=runsc to use gVisor.
# Two judges on one machine need different JUDGE_NAMEs: at the start, each removes containers with its own name.
set -eu
cd "$(dirname "$0")"
. ../.env
make images
go build -o /tmp/code-arena-judge ./worker
export JUDGE_TOKEN API_URL="${API_URL:-http://localhost:4000}" JUDGE_NAME="${JUDGE_NAME:-local}" \
  JUDGE_SLOTS="${JUDGE_SLOTS:-2}" JUDGE_RUNTIME="${JUDGE_RUNTIME:-runc}"
exec /tmp/code-arena-judge
