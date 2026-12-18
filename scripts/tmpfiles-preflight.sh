#!/usr/bin/env bash
# Pre-flight check for the vault ingest transport (steward -> tmpfiles.org -> GitHub workflow).
# Mirrors the exact fetch_part() logic in tools/ingest-workflow.yml:
#   upload -> fetch file page -> grep signed /dl/ link -> download -> SHA-256 verify.
# Run this if a steward upload ever fails, to check whether tmpfiles.org changed.
set -euo pipefail

bin=/tmp/preflight.bin
head -c 262144 /dev/urandom > "$bin"
expected=$(sha256sum "$bin" | awk '{print $1}')
echo "expect sha: $expected"

resp=$(curl -fsSL --connect-timeout 30 -F "file=@$bin" https://tmpfiles.org/api/v1/upload)
page=$(echo "$resp" | grep -oE 'https://tmpfiles\.org/[0-9A-Za-z]+/[^"]+' | head -1)
echo "file page: $page"
[ -n "$page" ] || { echo "PREFLIGHT FAIL: no page URL in upload response"; exit 1; }

link=$(curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 "$page" \
  | grep -oE 'https://tmpfiles\.org/dl/[0-9]+\.[0-9A-Za-z]+/[^" ]+' | head -1) || true
echo "extracted link: ${link:-<none>}"
[ -n "$link" ] || { echo "PREFLIGHT FAIL: page-scrape regex found no /dl/ link"; exit 1; }

curl -fsSL --connect-timeout 30 -o /tmp/preflight.back "$link"
actual=$(sha256sum /tmp/preflight.back | awk '{print $1}')
echo "actual sha:   $actual"
[ "$actual" = "$expected" ] \
  && echo "PREFLIGHT PASS: page-scrape regex + signed /dl link + byte-identical roundtrip all OK" \
  || { echo "PREFLIGHT FAIL: bytes differ"; exit 1; }
