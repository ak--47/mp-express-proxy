# MEMORY

Running log of shipped work + decisions. Newest first. Update every
session: what shipped, what was decided, what broke and how it was
fixed.

## decisions

- 2026-12-26: success metrics come from Cloud Monitoring and Cloud Run request logs; no Mixpanel tracking in the proxy. See [docs/success-metrics.md](docs/success-metrics.md).

- 2026-11-30: Cloud Run is the only host. CD deploys through `scripts/deploy.sh` (no-traffic candidate, smoke, promote, smoke, auto rollback). Browser tests stay local. See [plans/completed/2026-11-30-cloud-run-only-ci-cd.md](plans/completed/2026-11-30-cloud-run-only-ci-cd.md).

## shipped

- 2026-12-18: `/deploy` hands CI, the squash merge and the CD run to `scripts/ship.mjs` (vendored copy, kept unchanged, out of oxlint), run in the background; it gates on the 3 required checks only, not `npm audit`.

- 2026-12-18: AWS Lambda dropped for good: `archive/lambda.yml` and the AWS deploy scripts deleted. Memory cap 5,000 words, `MEMORY.md` read on demand, `scripts/check-memory-cap.mjs` runs in `npm test`.

- 2026-12-08: runtime account moved off the default compute account (stolen token, account disabled; every request was 500 because instances could not read the Slack secret) to `express-proxy-prod-ak` (only `secretAccessor` on `fde-slack-alert-webhook`). `cloudbuild.yaml` passes `--service-account`. Detail: [plans/service-account.md](plans/service-account.md).

- 2026-12-06: oxlint (type-aware, `typeCheck`) with `@cloudflare/oxlint-config`, `jsconfig.json` + `npm run typecheck` (TS 7, checkJs, strict off), both in CI. Fixed a crash: a throw in a /track /engage /groups handler (e.g. `?ip=1` on a record with no `properties`) was an unhandled rejection, so the process exited; it now goes to the error handler (500 + alert). Rules kept off and why: [oxlint.config.mts](oxlint.config.mts).

- 2026-12-03: upstream retry for /track, /engage, /groups ([server.js](server.js) `UPSTREAM_*`). Cause: 3 × 500 at 17:05 UTC when api.mixpanel.com hung 9 s and sent an HTML page; `fetch-retry` had `retryOn: []` (network errors only) and `.json()` threw on the HTML. Now: 3 attempts, 10 s timeout each, retry on network error, timeout, 429, 502, 503, 504; a non-JSON answer logs the upstream status. Added the `/deploy` skill ([.claude/skills/deploy/SKILL.md](.claude/skills/deploy/SKILL.md)). Open: `test:delivery` reads back fail with 403 "Service account auth is limited to ingestion-api"; the service account in `.env` lost Query API access.

- 2026-11-30: live in express-proxy-00043-siw (PR #7, first CD deploy). Delivery tests (`npm run test:delivery`, local) read events back from US 3978471 and EU 3561632. The Export API allows 60 queries/hour per project and ran into 429, so the suite verifies with the Query API (segmentation by `$insert_id`), one call per region every 10 s.

- 2026-11-30: CI/CD (`.github/workflows/ci.yml`), live + smoke tests, Node 24, other hosts archived, region routing `/us` `/eu` `/in` ([plans/completed/2026-11-30-region-routing.md](plans/completed/2026-11-30-region-routing.md), EU acceptance still open).
