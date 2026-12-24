#!/bin/sh
# Creates .env with random secrets, once.
set -eu
cd "$(dirname "$0")"
[ -e .env ] && { echo ".env already exists"; exit 0; }
umask 077
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
{ echo "POSTGRES_PASSWORD=$(random)"; echo "API_TOKEN=$(random)"; echo "JUDGE_TOKEN=$(random)"; } > .env
echo "Created .env"
