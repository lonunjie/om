#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Builds the Android app around a SIGNED web release, signs it with the upload key and uploads it to a Google Play track, in one run
# on the operator's machine (emeth4). Setup, and the steps only the operator can do, are in deploy/ANDROID_PLAY.md.
#
#   deploy/android-release.sh <web release> [options]
#
# It first stops unless this checkout's commit has passed its checks on GitHub, running the ones that have not run
# (require-checks.mjs; can take over an hour). A --dry-run is not stopped: it signs and uploads nothing.
#
#   <web release>   0.4.1 | a release folder | om-web-0.4.1.zip
#                   A version number is taken from apps/web/release/ (where release-sign-and-stage.sh keeps it), else from the
#                   website repository's branch release/om-web-<version>.
#   --keystore <file>    the upload keystore (or OM_UPLOAD_KEYSTORE)
#   --alias <name>       its key alias (default om-upload)
#   --play-key <file>    the Play service account key, JSON (or OM_PLAY_KEY)
#   --track <name>       internal (default), alpha, beta, production or a closed track's name
#   --build <0-99>       build number inside one web version (default 0); raise it to upload the same version again
#   --notes <text>       release notes, up to 500 characters
#   --draft              leave the release as a draft for the rollout button in Play Console
#   --out <folder>       where the signed bundle goes (default ~/om-android/<version>-<version code>)
#   --website <checkout> website repository (default ../om.lonunjie.org, cloned if missing)
#   --sign-only          build and sign, no upload
#   --dry-run            check the release, the tools and Play access, and build; sign nothing, upload nothing
#
# The release is verified with this checkout's verify-release.mjs, and android-sign.sh refuses to sign unless every web file in the
# app is that release's. The keystore password is typed at jarsigner's prompt: never an argument, never in the environment, never
# on disk. The keystore and the service account key stay where they are; neither may be inside this checkout.
set -euo pipefail

die() { printf 'android-release: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
usage() { sed -n '4,34p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

[ $# -ge 1 ] || usage
release=$1
shift
keystore=${OM_UPLOAD_KEYSTORE:-} alias=om-upload play_key=${OM_PLAY_KEY:-} track=internal build=0 notes="" draft="" out="" website="" sign_only="" dry=""
while [ $# -gt 0 ]; do
  case $1 in
    --keystore | --alias | --play-key | --track | --build | --notes | --out | --website)
      [ $# -ge 2 ] || die "$1 needs a value"
      case $1 in
        --keystore) keystore=$2 ;;
        --alias) alias=$2 ;;
        --play-key) play_key=$2 ;;
        --track) track=$2 ;;
        --build) build=$2 ;;
        --notes) notes=$2 ;;
        --out) out=$2 ;;
        --website) website=$2 ;;
      esac
      shift 2
      ;;
    --draft) draft=1; shift ;;
    --sign-only) sign_only=1; shift ;;
    --dry-run) dry=1; shift ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ $build =~ ^[0-9]{1,2}$ ]] || die "--build must be 0 to 99"
build=$((10#$build))

om=$(cd "$(dirname "$0")/.." && pwd -P)
[ -f "$om/apps/android/app/build.gradle" ] || die "$om is not an OM checkout"
website=${website:-"$om/../om.lonunjie.org"}

# A secret must be a file outside this checkout, so that it can never be committed.
secret() {
  local what=$1 file=$2 real
  [ -f "$file" ] || die "no such $what: $file"
  real=$(node -p 'require("node:fs").realpathSync(process.argv[1])' "$file")
  case $real in "$om"/*) die "the $what is inside the OM checkout; keep it in the vault, never in a repository" ;; esac
  if [ -n "$(find "$real" -perm -004 2>/dev/null)" ]; then printf 'WARNING: the %s can be read by every user of this computer: chmod 600 %s\n' "$what" "$file" >&2; fi
}

say "Checking tools"
for t in git node unzip java jarsigner keytool gradle; do command -v "$t" >/dev/null || die "$t is not installed (see deploy/ANDROID_PLAY.md, 'The computer')"; done
node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 24 ] || die "Node 24 or newer is needed to check the release signature (found $(node -v))"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
[ -n "$sdk" ] && [ -d "$sdk" ] || die "set ANDROID_HOME to the Android SDK (see deploy/ANDROID_PLAY.md, 'The computer')"
export ANDROID_HOME=$sdk
if [ -z "$dry" ]; then
  [ -n "$keystore" ] || die "give --keystore <upload keystore> or set OM_UPLOAD_KEYSTORE"
  [ -n "$sign_only" ] || [ -n "$play_key" ] || die "give --play-key <service account json> or set OM_PLAY_KEY (or use --sign-only)"
  [ -z "$(git -C "$om" status --porcelain)" ] || die "the OM checkout has uncommitted changes; commit or stash them first"
fi
[ -z "$keystore" ] || secret "keystore" "$keystore"
[ -z "$play_key" ] || secret "Play service account key" "$play_key"

if [ -z "$dry" ]; then
  say "Checking that this commit passed its checks"
  command -v gh >/dev/null || die "gh is not installed; it reads and starts the checks"
  node "$om/deploy/require-checks.mjs" HEAD --checkout "$om" || die "nothing was built or signed"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

say "The web release"
from_zip() {
  mkdir -p "$work/zip"
  unzip -q "$1" -d "$work/zip"
  folder=$(find "$work/zip" -mindepth 1 -maxdepth 1 -type d | head -n 1)
  [ -n "$folder" ] || die "$1 holds no release folder"
}
# The website repository holds exactly the release's site/ as public/, plus the relay release it serves. The signed manifest
# inside covers every file, so the folder rebuilt from it verifies only if it is that release.
from_website() {
  local version=$1 branch="release/om-web-$1"
  if [ ! -d "$website/.git" ]; then
    git clone -q https://github.com/lonunjie/om.lonunjie.org "$work/website"
    website="$work/website"
  fi
  git -C "$website" fetch -q origin "$branch" || die "the website repository has no branch $branch; give the release folder or zip instead"
  folder="$work/om-web-$version"
  mkdir -p "$folder/site"
  git -C "$website" archive --format=tar FETCH_HEAD public | tar -x -C "$work" || die "cannot read public/ of $branch"
  rm -rf "$work/public/relay-release"
  cp -R "$work/public/." "$folder/site/"
  (
    cd "$folder"
    node -e '
      const { createHash } = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
      fs.writeFileSync("SHA256SUMS", walk("site").sort().map((p) => createHash("sha256").update(fs.readFileSync(p)).digest("hex") + "  " + p + "\n").join(""));
    '
  )
  printf 'taken from the website repository, branch %s\n' "$branch"
}
if [[ $release =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  if [ -d "$om/apps/web/release/om-web-$release" ]; then folder="$om/apps/web/release/om-web-$release"
  elif [ -f "$om/apps/web/release/om-web-$release.zip" ]; then from_zip "$om/apps/web/release/om-web-$release.zip"
  else from_website "$release"; fi
elif [ -d "$release" ]; then folder=$(cd "$release" && pwd)
elif [ -f "$release" ]; then from_zip "$release"
else die "not a version number, release folder or zip: $release"; fi

node "$om/apps/web/build/verify-release.mjs" "$folder" --require-signed
version=$(node -p 'require(process.argv[1]).version' "$folder/site/bundle-manifest.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "the release's version is not 1.2.3: $version"
if [[ $release =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$release" != "$version" ]; then die "asked for $release but the release is $version"; fi
IFS=. read -r major minor patch <<<"$version"
code=$(((10#$major * 10000 + 10#$minor * 100 + 10#$patch) * 100 + build))
printf 'web release %s, app version code %s, track %s\n' "$version" "$code" "$track"
package=$(sed -n 's/^[[:space:]]*applicationId[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' "$om/apps/android/app/build.gradle")
if ! grep -rqF -- "$package" "$folder/site/assets"; then
  printf 'WARNING: web release %s does not know the app name %s, so a sign-in started in the app will not come back into it.\n' "$version" "$package"
fi
out=${out:-"$HOME/om-android/$version-$code"}

upload_args=(--version-code "$code" --track "$track")
if [ -n "$play_key" ] && [ -z "$sign_only" ]; then
  say "Checking Play access (changes nothing)"
  node "$om/deploy/play-upload.mjs" check --key "$play_key" "${upload_args[@]}"
fi

say "Building the app (commit $(git -C "$om" rev-parse --short HEAD))"
gradle -p "$om/apps/android" --no-daemon -q clean :app:bundleRelease "-PomWebDir=$folder/site" "-PomBuild=$build"
aab="$om/apps/android/app/build/outputs/bundle/release/app-release.aab"
[ -f "$aab" ] || die "Gradle produced no bundle at $aab"

if [ -n "$dry" ]; then
  say "Dry run done"
  printf 'The release verifies and the app builds. Nothing was signed or uploaded.\n'
  [ -n "$keystore" ] || printf 'No keystore was given: signing was not checked.\n'
  [ -n "$play_key" ] || printf 'No Play key was given: Play access was not checked.\n'
  exit 0
fi

mkdir -p "$out"
signed="$out/om-$version-$code.aab"
"$om/deploy/android-sign.sh" "$aab" "$keystore" "$alias" --signed-web "$folder" --out "$signed"

if [ -n "$sign_only" ]; then
  say "Signed, not uploaded"
  printf 'Upload this file by hand: %s\n' "$signed"
  exit 0
fi

if [ "$track" != internal ]; then
  say "This goes past internal testing"
  printf 'Type the track name "%s" to upload version %s to it. Anything else stops here.\n> ' "$track" "$version"
  read -r answer
  [ "$answer" = "$track" ] || die "not uploaded; the signed bundle is $signed"
fi

say "Uploading to Play"
node "$om/deploy/play-upload.mjs" upload --key "$play_key" "${upload_args[@]}" --aab "$signed" --name "$version ($code)" ${notes:+--notes "$notes"} ${draft:+--draft}
printf '\nSigned bundle kept at %s\n' "$signed"
