#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Uploads a staged website checkout (public/ and functions/) to the Pages project of omchat.app (ADR-0416), which lives in
# OM's own Cloudflare account and takes direct uploads; om.lonunjie.org keeps deploying from the website repository.
#   deploy/pages-omchat.sh <website checkout> <branch>     branch main = production, any other = preview
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: pages-omchat.sh <website checkout> <branch>" >&2; exit 2; }
om=$(cd "$(dirname "$0")/.." && pwd)
wrangler=$om/infra/cloudflare-home/node_modules/.bin/wrangler
[ -x "$wrangler" ] || { echo "run pnpm install first: $wrangler is missing" >&2; exit 1; }
token=$(cf-mint --profile lonunjie token-mint --permission 'Pages Write' --ttl 900 --name omchat-deploy)
CLOUDFLARE_API_TOKEN=$(printf '%s' "$token" | node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(0,"utf8")).result.value)')
CLOUDFLARE_ACCOUNT_ID=$(printf '%s' "$token" | node -e 'process.stdout.write(Object.keys(JSON.parse(require("node:fs").readFileSync(0,"utf8")).result.policies[0].resources)[0].split(".").pop())')
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
cd "$1"
"$wrangler" pages deploy public --project-name omchat --branch "$2" --commit-dirty=true
