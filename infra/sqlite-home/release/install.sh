#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Installs an OM Beacon on Debian 12+ or Ubuntu 22.04+ (x86-64 or ARM64). Generated into each release by release/build.mjs.
#
#   sudo sh install.sh --domain beacon.example.org [--setup-value <value OM shows>] [--no-reboot] [--no-caddy]
#
# It installs Caddy (HTTPS), automatic OS security updates and the Beacon. The Beacon is downloaded as a release signed by OM's release keys
# and refused unless the signature holds. This script itself is trusted as you fetched it: read it, or compare it with the release's copy.
set -eu
[ "$(id -u)" = 0 ] || { echo "Run this with sudo." >&2; exit 1; }
. /etc/os-release
case "${ID:-} ${ID_LIKE:-}" in *debian*|*ubuntu*) ;; *) echo "This installer supports Debian and Ubuntu." >&2; exit 1 ;; esac
case "$(uname -m)" in
  x86_64) arch=x64; sum=@SHA_X64@ ;;
  aarch64|arm64) arch=arm64; sum=@SHA_ARM64@ ;;
  *) echo "This processor is not supported (x86-64 or ARM64 only)." >&2; exit 1 ;;
esac
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q caddy ca-certificates curl unattended-upgrades qrencode
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
name=node-v@NODE@-linux-$arch
curl -fsSL --proto '=https' -o "$work/node.tar.gz" "https://nodejs.org/dist/v@NODE@/$name.tar.gz"
echo "$sum  $work/node.tar.gz" | sha256sum -c - >/dev/null
tar -xzf "$work/node.tar.gz" -C "$work" "$name/bin/node"
cat > "$work/verify-chain.mjs" <<'OM_VERIFY_CHAIN'
@VERIFY@
OM_VERIFY_CHAIN
cat > "$work/ctl.mjs" <<'OM_CTL'
@CTL@
OM_CTL
"$work/$name/bin/node" "$work/ctl.mjs" install "$@"
