#!/usr/bin/env bash
# One-time setup, run by the project owner in Google Cloud Shell (a phone browser is enough):
#   bash <(curl -sfL https://raw.githubusercontent.com/lonunjie/om/main/tools/testlab_setup.sh)
# Lets .github/workflows/android.yml on main run Firebase Test Lab without any key. Safe to run again. Prints no secrets.
# It works in a project of its own (om-testlab-NNNNN, made here, no billing). On the free plan Test Lab needs the Editor role
# (it writes to Google's own results bucket; a bucket of our own would need billing), and Editor reaches everything in a project.
set -euo pipefail
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
REPO_ID=1382481275   # github.com/lonunjie/om, the number that stays the same if the name changes
try() { for _ in 1 2 3 4 5; do "$@" && return 0; sleep 10; done; return 1; }   # new things take a moment to exist everywhere

P=${1:-$(gcloud projects list --filter='projectId:om-testlab-* AND lifecycleState:ACTIVE' --format='value(projectId)' | head -n1)}
if [ -z "$P" ]; then
  P="om-testlab-$((RANDOM + 10000))"
  gcloud projects create "$P" --name="OM Test Lab"
fi
echo "Project: $P"
gcloud services enable testing.googleapis.com toolresults.googleapis.com iam.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com cloudresourcemanager.googleapis.com firebase.googleapis.com --project "$P"
NUM=$(gcloud projects describe "$P" --format='value(projectNumber)')
SA="om-testlab@$P.iam.gserviceaccount.com"

others=$(gcloud iam service-accounts list --project "$P" --format='value(email)' |
  grep -v -e "^om-testlab@" -e "^firebase-adminsdk" -e "compute@developer" -e "appspot" || true)
if [ -n "$others" ]; then
  echo "Stopped: this project already has other service accounts, which this setup could then control:"
  echo "$others"
  echo "Run it again without a project ID, and it makes a project just for tests."
  exit 1
fi

# Add Firebase to the project (the free Spark plan), if it is not there yet.
api="https://firebase.googleapis.com/v1beta1/projects/$P"
auth=(-H "Authorization: Bearer $(gcloud auth print-access-token)" -H "x-goog-user-project: $P")
if ! curl -sf "${auth[@]}" "$api" >/dev/null; then
  try curl -sf -X POST "${auth[@]}" "$api:addFirebase" >/dev/null ||
    echo "NOTE: Firebase could not be added from here. Add it at console.firebase.google.com (project $P, Analytics off)."
fi

gcloud iam service-accounts describe "$SA" --project "$P" >/dev/null 2>&1 ||
  gcloud iam service-accounts create om-testlab --display-name="OM Test Lab from GitHub" --project "$P"
try gcloud projects add-iam-policy-binding "$P" --member="serviceAccount:$SA" --role=roles/editor --condition=None >/dev/null

gcloud iam workload-identity-pools describe github --location=global --project "$P" >/dev/null 2>&1 ||
  try gcloud iam workload-identity-pools create github --location=global --project "$P"
rule="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.job_workflow_ref == 'lonunjie/om/.github/workflows/android.yml@refs/heads/main'"
verb=create-oidc   # pool and provider IDs must be 4 to 32 of a-z, 0-9 and -
gcloud iam workload-identity-pools providers describe om-github --location=global --workload-identity-pool=github --project "$P" >/dev/null 2>&1 && verb=update-oidc
try gcloud iam workload-identity-pools providers "$verb" om-github --location=global --workload-identity-pool=github --project "$P" \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="$rule"
try gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$P" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID" >/dev/null

echo
echo "Done. Both of these are public, not secrets:"
echo "  project ID:     $P"
echo "  project number: $NUM"
