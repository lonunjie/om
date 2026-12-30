#!/usr/bin/env bash
# One-time setup, run by the project owner in Google Cloud Shell (a phone browser is enough):
#   curl -sfL https://raw.githubusercontent.com/lonunjie/om/main/tools/testlab_setup.sh | bash -s PROJECT_ID
# Lets .github/workflows/android.yml on main run Firebase Test Lab without any key. Safe to run again. Prints no secrets.
# Use a Firebase project that holds nothing else: on the free plan Test Lab needs the Editor role (it writes to Google's own
# results bucket; a bucket of our own would need billing), and Editor reaches everything in the project.
set -euo pipefail
P=${1:?give the Firebase project ID}
REPO_ID=1382481275   # github.com/lonunjie/om, the number that stays the same if the name changes
SA="om-testlab@$P.iam.gserviceaccount.com"
NUM=$(gcloud projects describe "$P" --format='value(projectNumber)')

others=$(gcloud iam service-accounts list --project "$P" --format='value(email)' 2>/dev/null |
  grep -v -e "^om-testlab@" -e "^firebase-adminsdk" -e "compute@developer" -e "appspot" || true)
if [ -n "$others" ]; then
  echo "Stopped, nothing changed: this project already has other service accounts, which this setup could then control:"
  echo "$others"
  echo "Create a new Firebase project just for tests (free plan, Analytics off) and run this with its ID."
  exit 1
fi

gcloud services enable testing.googleapis.com toolresults.googleapis.com iam.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com cloudresourcemanager.googleapis.com --project "$P"
gcloud iam service-accounts describe "$SA" --project "$P" >/dev/null 2>&1 ||
  gcloud iam service-accounts create om-testlab --display-name="OM Test Lab from GitHub" --project "$P"
sleep 10   # a new account takes a moment to exist everywhere
gcloud projects add-iam-policy-binding "$P" --member="serviceAccount:$SA" --role=roles/editor --condition=None >/dev/null

gcloud iam workload-identity-pools describe github --location=global --project "$P" >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create github --location=global --project "$P"
rule="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.job_workflow_ref == 'lonunjie/om/.github/workflows/android.yml@refs/heads/main'"
verb=create-oidc
gcloud iam workload-identity-pools providers describe om --location=global --workload-identity-pool=github --project "$P" >/dev/null 2>&1 && verb=update-oidc
gcloud iam workload-identity-pools providers $verb om --location=global --workload-identity-pool=github --project "$P" \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="$rule"
gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$P" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID" >/dev/null

echo
echo "Done. Send back these two (neither is a secret):"
echo "  project ID:     $P"
echo "  project number: $NUM"
