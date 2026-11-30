#!/usr/bin/env bash
# Deploy express-proxy to Cloud Run. The only deploy path, used by CD (.github/workflows/ci.yml)
# and by hand (`npm run deploy`).
#
#   1. Cloud Build builds the image (tag = commit SHA) and deploys it as a NO-TRAFFIC revision
#      tagged `candidate` (cloudbuild.yaml).
#   2. The smoke suite runs against the candidate URL. If it fails, traffic never moves.
#   3. Traffic moves 100% to the candidate revision.
#   4. The smoke suite runs against the live URL. If it fails, traffic goes back to the previous revision.
#
# Needs: gcloud (authenticated), jq, node + npm deps, MIXPANEL_TOKEN (env or .env).
# Set PROMOTE=false to stop after step 2 (the candidate stays deployed with no traffic).
set -Eeuo pipefail

PROJECT="mixpanel-gtm-training"
REGION="us-central1"
SERVICE="express-proxy"
PROMOTE="${PROMOTE:-true}"

cd "$(dirname "$0")/.."

# Deploy only committed code, so the commit SHA on the revision names exactly what runs.
if [[ -z "${CI:-}" && -n "$(git status --porcelain)" ]]; then
  echo "error: the working tree has uncommitted changes. Commit or stash them, then deploy." >&2
  exit 1
fi
SHA="${DEPLOY_SHA:-$(git rev-parse HEAD)}"

describe() { gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format=json; }
smoke() { SMOKE_URL="$1" EXPECT_COMMIT="$SHA" npx jest --selectProjects smoke; }

echo "==> build + deploy no-traffic candidate for $SHA"
gcloud builds submit --project "$PROJECT" --config cloudbuild.yaml --substitutions "_TAG=$SHA" .

SVC_JSON="$(describe)"
CANDIDATE_REV="$(jq -r '.status.traffic[] | select(.tag == "candidate") | .revisionName' <<<"$SVC_JSON")"
CANDIDATE_URL="$(jq -r '.status.traffic[] | select(.tag == "candidate") | .url' <<<"$SVC_JSON")"
LIVE_URL="$(jq -r '.status.url' <<<"$SVC_JSON")"
# What serves traffic now, as REV=PERCENT pairs, for the rollback in step 4.
PREVIOUS="$(jq -r '[.status.traffic[] | select((.percent // 0) > 0) | "\(.revisionName)=\(.percent)"] | join(",")' <<<"$SVC_JSON")"
if [[ -z "$CANDIDATE_REV" || -z "$CANDIDATE_URL" || -z "$PREVIOUS" ]]; then
  echo "error: could not read the candidate revision or the current traffic from the service." >&2
  exit 1
fi
echo "candidate: $CANDIDATE_REV at $CANDIDATE_URL"
echo "serving now: $PREVIOUS"

echo "==> smoke: candidate"
smoke "$CANDIDATE_URL"

if [[ "$PROMOTE" != "true" ]]; then
  echo "PROMOTE=$PROMOTE: candidate passed smoke, traffic not moved."
  exit 0
fi

echo "==> promote: 100% to $CANDIDATE_REV"
gcloud run services update-traffic "$SERVICE" --project "$PROJECT" --region "$REGION" --to-revisions "$CANDIDATE_REV=100"

echo "==> smoke: live ($LIVE_URL)"
if ! smoke "$LIVE_URL"; then
  echo "error: live smoke failed after promotion. Rolling traffic back to: $PREVIOUS" >&2
  gcloud run services update-traffic "$SERVICE" --project "$PROJECT" --region "$REGION" --to-revisions "$PREVIOUS"
  exit 1
fi

echo "deployed $SHA ($CANDIDATE_REV) to $LIVE_URL"
