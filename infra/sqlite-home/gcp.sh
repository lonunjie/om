#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Guided OM Beacon on a Google Cloud VM, for Cloud Shell. Safe to run again: what exists is kept. See CLOUD.md for the costs.
#
#   bash gcp.sh --domain beacon.example.org --setup-value <value OM shows> [--region us-central1]
#   bash gcp.sh --delete            removes the VM, address and firewall rule, which ends the charges
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
name=om-beacon region=us-central1 domain="" value="" delete="" yes=""
release="${OM_BEACON_RELEASE_URL:-https://github.com/lonunjie/om/releases/download/beacon-stable}"
while [ $# -gt 0 ]; do
  case $1 in
    --domain) domain=${2:-}; shift 2 ;;
    --setup-value) value=${2:-}; shift 2 ;;
    --region) region=${2:-}; shift 2 ;;
    --delete) delete=1; shift ;;
    --yes) yes=1; shift ;;
    *) die "unknown option: $1" ;;
  esac
done
case $region in us-west1|us-central1|us-east1) ;; *) die "The free VM exists only in us-west1, us-central1 or us-east1." ;; esac
zone=$region-a
command -v gcloud >/dev/null || die "Run this in Google Cloud Shell (https://shell.cloud.google.com)."
project=$(gcloud config get-value project 2>/dev/null) || true
[ -n "$project" ] && [ "$project" != "(unset)" ] || die "Choose a project first: gcloud config set project <project id>"
exists() { gcloud compute "$@" >/dev/null 2>&1; }

if [ -n "$delete" ]; then
  exists instances describe $name --zone=$zone && gcloud compute instances delete $name --zone=$zone --quiet
  exists addresses describe $name --region=$region && gcloud compute addresses delete $name --region=$region --quiet
  exists firewall-rules describe $name-web && gcloud compute firewall-rules delete $name-web --quiet
  say "Removed. Nothing of the Beacon is left to charge for in project $project."
  exit 0
fi

[[ $domain =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "Give the domain name for your Beacon: --domain beacon.example.org"
[[ -z $value || $value =~ ^[0-9a-f]{64}$ ]] || die "The setup value is the 64-character code OM shows."
cat <<COST

This creates, in project $project: one e2-micro VM ($zone) with 30 GB standard disk, a fixed public IPv4 address, and a rule opening ports 80 and 443.
It is NOT free: the public address costs about US\$0.005 an hour, roughly US\$3.60 a month, and more than 1 GB a month of traffic is billed.
Set a budget alert. To stop paying: bash gcp.sh --delete
COST
if [ -z "$yes" ]; then read -r -p "Type yes to create it: " answer; [ "$answer" = yes ] || die "Nothing was created."; fi

say "Turning on Compute Engine"
gcloud services enable compute.googleapis.com
say "Address"
exists addresses describe $name --region=$region || gcloud compute addresses create $name --region=$region
ip=$(gcloud compute addresses describe $name --region=$region --format='value(address)')
say "Virtual machine"
exists instances describe $name --zone=$zone || gcloud compute instances create $name --zone=$zone --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=30GB --boot-disk-type=pd-standard --address=$name --tags=$name
say "Firewall"
exists firewall-rules describe $name-web || gcloud compute firewall-rules create $name-web --allow=tcp:80,tcp:443 --target-tags=$name

say "Point $domain at $ip (an A record, at whoever holds the name)"
for _ in $(seq 1 120); do
  getent ahostsv4 "$domain" | awk '{print $1}' | grep -qx "$ip" && break
  sleep "${OM_BEACON_DNS_WAIT:-10}"
done
getent ahostsv4 "$domain" | awk '{print $1}' | grep -qx "$ip" || die "$domain does not point to $ip yet. Set it, then run the same command again."

say "Installing on the machine"
remote="curl -fsSL -o install.sh '$release/install.sh' && sudo sh install.sh --domain '$domain'${value:+ --setup-value '$value'} && sudo om-beacon check"
for attempt in 1 2 3 4 5 6; do
  gcloud compute ssh $name --zone=$zone --command=true >/dev/null 2>&1 && break
  [ "$attempt" = 6 ] && die "The machine does not accept sign-in yet. Run the same command again in a minute."
  sleep "${OM_BEACON_DNS_WAIT:-10}"
done
gcloud compute ssh $name --zone=$zone --command="$remote"
