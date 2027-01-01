#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Signs a frozen OM web release with the online key and stages it on the website repository, in one run.
# Publishing to omchat.app is a separate step on GitHub (om-web-publish.yml in lonunjie/hq), which this script only prints.
#
#   deploy/release-sign-and-stage.sh <version> <commit> [website checkout]     e.g.  deploy/release-sign-and-stage.sh 0.2.0 dd4771ed
#
# Run it from an OM checkout on the machine that holds the agents' vault (deploy/CUTOVER.md, step 1). It:
#   1. checks the tools, fetches, and checks that <commit> (frozen by an agent after make verify) is on origin/main and carries <version>;
#   1b. stops unless that exact commit has passed its checks on GitHub, running first the ones that have not run (require-checks.mjs:
#      verify, browser, Android emulator, real phones, iOS Simulator; this can take over an hour). There is no way past it, except
#      that an iOS Simulator check GitHub had no Mac for does not hold the release;
#   2. builds that commit in a fresh temporary worktree and signs it with the online key read in memory from the vault
#      (build/release.mjs --sign-from-vault --append-digest-log), then runs the release's own verify.mjs --require-signed;
#   2b. builds and signs the relay release of the same commit (infra/cloudflare-home/release/build.mjs, same key and log rules) when its
#      version is not logged yet, so the "Sign in to Cloudflare" setup (ADR-0349) can fetch it from public/relay-release/ on the web
#      release's own origin (VITE_OM_RELAY_RELEASE_URL). A relay version already logged is not signed again: the copy the website
#      already serves is checked against the log and kept. The vault may ask for its password once for each signing;
#   3. tags the commit om-web-<version>, commits the new digest-log line to OM main and pushes both;
#   4. stages the signed site on the branch release/om-web-<version> of the website checkout (default ../om.lonunjie.org,
#      cloned if missing): public/ and the setup pass-through's functions/ (ADR-0353), checking the commit holds every file of
#      the release's functions/, and pushes that branch (om.lonunjie.org's own Pages project builds a preview of it);
#   5. stops there and prints the next commands: the GitHub workflow that previews and publishes to omchat.app with its own
#      Cloudflare token, and, after publishing, the push that moves the website's main to the branch (the next release builds on it).
# With OM_PAGES_LOCAL=1 it uploads from this machine instead (pages-omchat.sh, which mints a token with cf-mint):
#   5a. uploads the preview and requires /cf-setup/client/v4/accounts?per_page=50 to answer JSON 401 "Sign in again." (an HTML
#       page means Pages is not running functions/); if it does not, it stops there and does not offer to go live;
#   5b. asks before going live: typing "go live" fast-forwards the website's main to that branch, pushes it and uploads it to
#       omchat.app (the production deploy). Anything else stops there; the preview branch stays for a later merge.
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
for t in git node pnpm zip curl gh; do command -v "$t" >/dev/null || die "$t is not installed"; done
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

say "Checking that this commit passed its checks"
node "$om/deploy/require-checks.mjs" "$commit" --checkout "$om" || die "nothing was built or signed"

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
# Keep a copy in this checkout (git-ignored): deploy/android-release.sh packages it, and the temporary worktree is removed below.
mkdir -p "$om/apps/web/release"
rm -rf "$om/apps/web/release/$tag"
cp -R "$folder" "$om/apps/web/release/$tag"

say "Building and signing the relay release, if its version is new"
relay_version=$(node -p 'require(process.argv[1]).version' "$work/om/infra/cloudflare-home/package.json")
relay_log="$work/om/deploy/release-log/relay-digests.jsonl"
relay_folder=""
if grep -q "\"version\":\"$relay_version\"" "$relay_log" 2>/dev/null; then
  printf 'relay %s is already logged; the website copy is checked and kept\n' "$relay_version"
else
  (cd "$work/om" && node infra/cloudflare-home/release/build.mjs --sign-from-vault --append-digest-log --out "$work/relay")
  relay_folder="$work/relay/om-relay-$relay_version"
  [ -f "$relay_folder/relay-manifest.json" ] && [ -f "$relay_folder/relay/worker.js" ] || die "the relay release $relay_version was not produced"
fi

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
if [ -n "$relay_folder" ]; then
  relay_line=$(tail -n 1 "$relay_log")
  case $relay_line in *"\"version\":\"$relay_version\""*) ;; *) die "the relay digest log's last line is not for $relay_version";; esac
  [ "$(tail -n 2 "$relay_log" | head -n 1)" = "$(tail -n 1 "$om/deploy/release-log/relay-digests.jsonl")" ] \
    || die "OM main's relay digest log moved since $commit; append the line from $relay_log by hand"
  printf '%s\n' "$relay_line" >> "$om/deploy/release-log/relay-digests.jsonl"
  git -C "$om" add deploy/release-log/relay-digests.jsonl
fi
# Sigstore's public log takes the signature made above; no key is read. If it is down the release goes on: the next run, or
# `node build/public-log.mjs publish` in apps/web, publishes what is missing.
(cd "$om/apps/web" && node build/public-log.mjs publish) || printf 'NOTE: not everything is on the public log yet; run it again later\n'
[ ! -f "$om/deploy/release-log/public-log.jsonl" ] || git -C "$om" add deploy/release-log/public-log.jsonl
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
if [ -z "$relay_folder" ]; then
  # Keep the relay release the website already serves, after checking it is the logged one (staging clears public/).
  [ -f "$site/public/relay-release/relay-manifest.json" ] \
    || die "relay $relay_version is logged but the website has no public/relay-release/; give infra/cloudflare-home/package.json a new version and run again"
  relay_folder="$work/relay-kept"
  cp -R "$site/public/relay-release" "$relay_folder"
  kept_sha=$(node -e 'const c=require("node:crypto"),f=require("node:fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"))' "$relay_folder/relay-manifest.json")
  grep -q "\"version\":\"$relay_version\".*\"manifestSha256\":\"$kept_sha\"" "$om/deploy/release-log/relay-digests.jsonl" \
    || die "the website's relay release is not the logged relay $relay_version; give infra/cloudflare-home/package.json a new version and run again"
fi
node "$work/om/deploy/site-stage.mjs" "$folder" "$site" --relay "$relay_folder"
git -C "$site" add -A public
# The setup pass-through (ADR-0353) lives in functions/ at the website's root, outside public/. site-stage replaces it from the
# release, so stage it too (also when a release no longer has one and an older copy must be deleted).
if [ -e "$site/functions" ] || [ -n "$(git -C "$site" ls-files functions)" ]; then git -C "$site" add -A functions; fi
git -C "$site" commit -q -m "om-web $version (signed), relay $relay_version: see docs/releases/$tag.md in the OM repository"
# Every file of the release's functions/ must be in the commit: a missing one made 0.3.2's first preview serve the app's HTML page
# where the pass-through should answer.
if [ -d "$folder/functions" ]; then
  while IFS= read -r f; do
    git -C "$site" cat-file -e "HEAD:functions/${f#./}" 2>/dev/null || die "functions/${f#./} of the release is not in the staged commit; nothing was pushed"
  done < <(cd "$folder/functions" && find . -type f)
fi
git -C "$site" push -q -u origin "$branch"
if [ "${OM_PAGES_LOCAL:-}" != "1" ]; then
  say "Signed, tagged, logged and staged. Nothing is on omchat.app yet"
  printf 'Preview on GitHub, check it (deploy/CUTOVER.md step 4), then run it again with action=publish:\n'
  printf '  gh workflow run om-web-publish.yml -R lonunjie/hq -f web_version=%s -f action=preview\n' "$version"
  printf 'After publishing, move the website'\''s main to the published branch:\n'
  printf '  git -C %q fetch && git -C %q push origin origin/%s:main\n' "$site" "$site" "$branch"
  exit 0
fi
"$work/om/deploy/pages-omchat.sh" "$site" "$branch"
alias=$(printf '%s' "$branch" | tr '/.' '--' | cut -c1-28)
preview="https://$alias.omchat-cpt.pages.dev"
printf '\nPreview: %s (Cloudflare Pages builds it within a few minutes)\n' "$preview"
printf 'Check it as deploy/CUTOVER.md step 4 says: it loads, shows version %s in Help, and the update check passes.\n' "$version"

if [ -d "$folder/functions" ]; then
  say "Checking the setup pass-through on the preview (waits for Pages, up to 10 minutes)"
  passed=""
  for _ in $(seq 1 20); do
    reply=$(curl -sS -m 30 -w '\n%{http_code} %{content_type}' "$preview/cf-setup/client/v4/accounts?per_page=50" 2>/dev/null || true)
    case $reply in
      *'Sign in again.'*$'\n401 application/json'*) passed=1; break;;
    esac
    sleep 30
  done
  [ -n "$passed" ] || die "the preview did not answer JSON 401 \"Sign in again.\" at /cf-setup/client/v4/accounts?per_page=50 (last: $(printf '%s' "$reply" | tail -n 1)); an HTML page means Pages is not running functions/. Not going live; the preview branch stays."
  printf 'Pass-through answers JSON 401 "Sign in again." on the preview.\n'
fi

say "Go live?"
printf 'Type "go live" to publish %s to omchat.app now. Anything else stops here; the preview branch stays.\n> ' "$version"
read -r answer
if [ "$answer" != "go live" ]; then printf 'Stopped before going live. Later: git -C %q checkout main && git -C %q merge --ff-only %s && git -C %q push origin main\n' "$site" "$site" "$branch" "$site"; exit 0; fi
git -C "$site" checkout -q main
git -C "$site" pull -q --ff-only origin main
git -C "$site" merge -q --ff-only "$branch"
git -C "$site" push -q origin main
"$work/om/deploy/pages-omchat.sh" "$site" main
printf '\nPublished om-web %s. Installed copies update on their next check.\n' "$version"
