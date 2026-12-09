# Runtime service account

Cloud Run `express-proxy` (project `mixpanel-gtm-training`, `us-central1`) runs as
`express-proxy-prod-ak@mixpanel-gtm-training.iam.gserviceaccount.com`. Until 2026-12-08 it ran as the
default compute account (`1078767167468-compute@developer.gserviceaccount.com`). A token for that account
was stolen on 2026-12-08, and the account is now disabled. With it disabled, new instances could not start
(they could not read the Slack webhook secret), so every request returned 500.

[cloudbuild.yaml](../cloudbuild.yaml) passes `--service-account` on every deploy, so a redeploy keeps the account.

## What the service calls with its runtime identity

- The code calls no Google API. `package.json` has no `@google-cloud/*`, `google-auth-library` or
  `googleapis` dependency, and nothing reads the metadata server. Logs go to stdout.
- Secret Manager, at revision start (not in code): `cloudbuild.yaml` `--update-secrets=SLACK_ALERT_WEBHOOK_URL=fde-slack-alert-webhook:latest`.
  Cloud Run reads the secret as the runtime account. The app reads the env var at `components/slackAlerts.js:104`.
  Role: `roles/secretmanager.secretAccessor` on secret `fde-slack-alert-webhook` only.
- Outbound calls go to Mixpanel hosts and Slack over plain HTTPS. No ID tokens.

## Roles

| Role | Scope |
|---|---|
| `roles/secretmanager.secretAccessor` | secret `fde-slack-alert-webhook` |
| `roles/iam.serviceAccountTokenCreator` (for `user:aaron.krivitzky@mixpanel.com`, local impersonation) | the account itself |

No project-level roles.

## Callers

Public (`allUsers` has `run.invoker`). Browsers, AK's sites and the Chrome extension. No caller signs as the compute account.

## Deployers

CD (`.github/workflows/ci.yml` -> `scripts/deploy.sh` -> Cloud Build) uses `github-actions-deployer` and the
Cloud Build account. Both already hold project-wide `roles/iam.serviceAccountUser`, so they can deploy as this account.

## Follow-ups

- Plain env secrets: `MIXPANEL_TOKEN` is a plain env var (empty in prod today). Move it to Secret Manager if it is ever set.
- Key-file credentials in env: none.
- The `customer-sites` repo (`inuit/proxy/scripts/gcp-run-deploy.sh`) deploys to the same service name by default.
  It now passes the same `--service-account`.

## Local runs, no keys
AK holds `roles/iam.serviceAccountTokenCreator` on `express-proxy-prod-ak`. To run locally as the service's own account:
```
gcloud auth application-default login --impersonate-service-account=express-proxy-prod-ak@mixpanel-gtm-training.iam.gserviceaccount.com
```
The gitignored `.env` holds the same email as `GCP_SERVICE_ACCOUNT`. Never create a key for this account.
