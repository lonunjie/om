#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Runs the browser suite on GitHub (.github/workflows/browser-tests.yml) for the commit you are on, and waits for the result.
# GitHub tests what is pushed, so the tree must be clean and HEAD pushed. If GitHub cannot be used: `make web-e2e-local`.
set -eu
die() { echo "e2e_cloud: $1 (to test here instead: make web-e2e-local)" >&2; exit 2; }
branch=$(git symbolic-ref --short HEAD) || die "not on a branch"
sha=$(git rev-parse HEAD)
[ -z "$(git status --porcelain)" ] || die "there are uncommitted changes"
remote=$(git ls-remote origin "refs/heads/$branch" | cut -f1) || die "GitHub cannot be reached"
[ "$remote" = "$sha" ] || die "HEAD is not what is on GitHub for $branch; push first"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run browser-tests.yml --ref "$branch" || die "the run could not be started"
id=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 5
  id=$(gh run list --workflow browser-tests.yml --commit "$sha" --json databaseId,createdAt --jq "[.[]|select(.createdAt >= \"$since\")][0].databaseId // empty")
  [ -z "$id" ] || break
done
[ -n "$id" ] || die "the run did not appear"
echo "https://github.com/lonunjie/om/actions/runs/$id"
gh run watch "$id" --exit-status --interval 30 >/dev/null && echo "browser tests passed" || { echo "browser tests failed; logs: gh run view $id --log-failed" >&2; exit 1; }
