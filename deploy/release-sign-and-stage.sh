#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Signs a frozen OM web release with the online key and stages it on the website repository, in one run.
#
#   deploy/release-sign-and-stage.sh <version> <commit> [website checkout]     e.g.  deploy/release-sign-and-stage.sh 0.2.0 dd4771ed
#
# Run it from an OM checkout on the machine that holds the agents' vault (deploy/CUTOVER.md, step 1). It:
#   1. checks the tools, fetches, and checks that <commit> (frozen by an agent after make verify) is on origin/main and carries <version>;
#   2. builds that commit in a fresh temporary worktree and signs it with the online key read in memory from the vault
#      (build/release.mjs --sign-from-vault --append-digest-log), then runs the release's own verify.mjs --require-signed;
#   3. tags the commit om-web-<version>, commits the new digest-log line to OM main and pushes both;
#   4. stages the signed site on the branch release/om-web-<version> of the website checkout (default ../om.lonunjie.org,
#      cloned if missing) and pushes that branch, so Pages builds a preview;
#   5. asks before going live: typing "go live" fast-forwards the website's main to that branch and pushes it (the production deploy).
#      Anything else stops there; the preview branch stays for a later merge.
# It never touches a root key, the PQ seed or a Ledger, and never writes the online key to disk.
set -euo pipefail

die() { printf 'release: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }

[ $# -ge 2 ] || die "usage: deploy/release-sign-and-stage.sh <version> <commit> [website checkout]"
version=$1
want=$2
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "the version must look like 1.2.3"
tag="om-web-$version"

om=$(git rev-parse --show-toplevel 2>/dev/null) || die "run this from an OM checkout"
[ -f "$om/apps/web/build/release.mjs" ] || die "$om is not an OM checkout"
site=${3:-"$om/../om.lonunjie.org"}

say "Checking tools"
for t in git node pnpm zip; do command -v "$t" >/dev/null || die "$t is not installed"; done
node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 24 ] || die "Node 24 or newer is needed (found $(node -v))"
[ -z "$(git -C "$om" status --porcelain)" ] || die "the OM checkout has uncommitted changes; commit or stash them first"

say "Fetching and checking commit $want"
git -C "$om" fetch -q origin --tags
commit=$(git -C "$om" rev-parse -q --verify "$want^{commit}") || die "commit $want is not known; is it pushed to origin/main?"
git -C "$om" merge-base --is-ancestor "$commit" origin/main || die "commit $commit is not on origin/main"
git -C "$om" show "$commit:apps/web/package.json" | grep -q "\"version\": \"$version\"" || die "commit $commit does not carry version $version"
if existing=$(git -C "$om" rev-parse -q --verify "refs/tags/$tag^{commit}"); then
  [ "$existing" = "$commit" ] || die "tag $tag already exists on another commit ($existing)"
fi
printf 'release %s is commit %s\n' "$version" "$commit"

work=$(mktemp -d)
cleanup() { git -C "$om" worktree remove --force "$work/om" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
git -C "$om" worktree add -q --detach "$work/om" "$commit"

say "Building and signing (the vault may ask for its password)"
(cd "$work/om" && pnpm install --frozen-lockfile)
(cd "$work/om/apps/web" && node build/release.mjs --sign-from-vault --append-digest-log)
folder="$work/om/apps/web/release/$tag"
[ -d "$folder" ] || die "the release folder $tag was not produced"
(cd "$folder" && node verify.mjs --require-signed --require-provenance)

say "Recording the digest-log line on OM main"
line=$(tail -n 1 "$work/om/deploy/release-log/digests.jsonl")
case $line in *"\"version\":\"$version\""*) ;; *) die "the digest log's last line is not for $version";; esac
git -C "$om" checkout -q main
git -C "$om" pull -q --rebase origin main
# The log is a chain: the signed line follows the frozen commit's last line, so main's log must still end there.
[ "$(tail -n 2 "$work/om/deploy/release-log/digests.jsonl" | head -n 1)" = "$(tail -n 1 "$om/deploy/release-log/digests.jsonl")" ] \
  || die "OM main's digest log moved since $commit; append the line from $work by hand"
printf '%s\n' "$line" >> "$om/deploy/release-log/digests.jsonl"
git -C "$om" add deploy/release-log/digests.jsonl
git -C "$om" commit -q -m "release log: om-web $version" \
  -m "Signed with deploy/release-sign-and-stage.sh from a clean worktree of $commit (tag $tag); the release verified signed with provenance. Log-line append only, no code change. The mapped design documents were not re-read for this line." \
  -m "Design-Read: constitution_governance, discovery_first_contact, metadata_privacy, provider_deployment_supply_chain, relay_reachability" -m "Design-Departures: none"
git -C "$om" push -q origin HEAD:main
git -C "$om" rev-parse -q --verify "refs/tags/$tag" >/dev/null || git -C "$om" tag -a "$tag" -m "om-web $version (beta, signed): notes in docs/releases/$tag.md" "$commit"
git -C "$om" push -q origin "refs/tags/$tag"

say "Staging on the website repository"
if [ ! -d "$site/.git" ]; then git clone -q https://github.com/lonunjie/om.lonunjie.org "$site"; fi
[ -z "$(git -C "$site" status --porcelain)" ] || die "the website checkout has uncommitted changes"
branch="release/$tag"
git -C "$site" fetch -q origin
git -C "$site" checkout -q -B "$branch" origin/main
node "$work/om/deploy/site-stage.mjs" "$folder" "$site"
git -C "$site" add -A public
git -C "$site" commit -q -m "om-web $version (signed): see docs/releases/$tag.md in the OM repository"
git -C "$site" push -q -u origin "$branch"
alias=$(printf '%s' "$branch" | tr '/.' '--')
printf '\nPreview: https://%s.om-lonunjie.pages.dev (Cloudflare Pages builds it within a few minutes)\n' "$alias"
printf 'Check it as deploy/CUTOVER.md step 4 says: it loads, shows version %s in Help, and the update check passes.\n' "$version"

say "Go live?"
printf 'Type "go live" to publish %s to om.lonunjie.org now. Anything else stops here; the preview branch stays.\n> ' "$version"
read -r answer
if [ "$answer" != "go live" ]; then printf 'Stopped before going live. Later: git -C %q checkout main && git -C %q merge --ff-only %s && git -C %q push origin main\n' "$site" "$site" "$branch" "$site"; exit 0; fi
git -C "$site" checkout -q main
git -C "$site" pull -q --ff-only origin main
git -C "$site" merge -q --ff-only "$branch"
git -C "$site" push -q origin main
printf '\nPublished om-web %s. Installed copies update on their next check.\n' "$version"
