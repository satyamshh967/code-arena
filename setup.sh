#!/bin/sh
# Creates .env with random secrets, once. The address you give becomes the organiser when it signs in.
set -eu
cd "$(dirname "$0")"
[ -e .env ] && { echo ".env already exists"; exit 0; }
case ${1:-} in ?*@?*) ;; *) echo "usage: sh setup.sh you@example.com"; exit 1 ;; esac
umask 077
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
{ echo "POSTGRES_PASSWORD=$(random)"; echo "JUDGE_TOKEN=$(random)"; echo "ORGANISER_EMAIL=$1"; } > .env
echo "Created .env"
