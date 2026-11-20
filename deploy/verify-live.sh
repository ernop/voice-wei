#!/bin/bash
# Confirms the live app serves the shipped build: VERSION and the header's
# build id (app-version.js) carry the expected number and, given a commit,
# release.json names that commit. The commit check is exact even when a
# deploy does not bump the version. CI runs this as "Verify deployment";
# ./deploy.sh runs it after publishing, and agents run it after a ship
# (without a commit when another push may have landed on top).
#
# Usage: deploy/verify-live.sh APP_URL EXPECTED_VERSION [EXPECTED_COMMIT]
#   e.g. deploy/verify-live.sh https://fuseki.net/voice-wei/ 355

set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
    echo "Usage: $0 APP_URL EXPECTED_VERSION [EXPECTED_COMMIT]" >&2
    exit 2
fi

app_url=${1%/}/
expected=$2
expected_commit=${3-}
number_pattern='^[0-9]+$'
if ! [[ $expected =~ $number_pattern ]]; then
    echo "EXPECTED_VERSION must be a number (got '$expected')" >&2
    exit 2
fi
# release.json holds the full hash; accept a full hash or a prefix of at
# least 7 hex characters so short hashes work without false NOT LIVE reports.
commit_pattern='^[0-9a-f]{7,40}$'
if [ -n "$expected_commit" ] && ! [[ $expected_commit =~ $commit_pattern ]]; then
    echo "EXPECTED_COMMIT must be a 7-40 character hex commit hash (got '$expected_commit')" >&2
    exit 2
fi

not_live() {
    echo "NOT LIVE: $1" >&2
    exit 1
}

cache_bust="cb=$(date +%s)"

live=$(curl -fsS "${app_url}VERSION?$cache_bust" | tr -d '[:space:]')
echo "VERSION: expected $expected, live $live"
[ "$live" = "$expected" ] || not_live "live VERSION is '$live', expected $expected"

header=$(curl -fsS "${app_url}app-version.js?$cache_bust" | sed -nE "s/.*current: '([0-9]+)'.*/\1/p")
echo "Header build id (app-version.js): $header"
[ "$header" = "$expected" ] || not_live "live header build id is '$header', expected $expected"

if [ -n "$expected_commit" ]; then
    release=$(curl -fsS "${app_url}release.json?$cache_bust")
    echo "release.json: $release"
    live_commit=$(printf '%s' "$release" | jq -r '.commit // empty')
    [[ -n "$live_commit" && "$live_commit" == "$expected_commit"* ]] || not_live "live commit is '$live_commit', expected $expected_commit"
fi
