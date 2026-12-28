# MEMORY

Why this repo is the way it is. Git has what changed; never repeat it here. Newest first in each section. The rules
are in the Memory section of `AGENTS.md`.

Entry shape: `- <yyyy-mm-dd>: <what was decided or learned>. Why: <the reason>. Rejected: <what, and why not>.`

## Decisions

- 2026-12-27: a merge that changes only docs, plans, memory or agent files does not deploy (AK). The checks still run.
  Why: these files change often, and none of them reaches the image. `scripts/deploy-needed.sh` holds the list.
- 2026-12-27: `plans/` is local only, and `MEMORY.md` and `TODO.md` stay in git (AK). Why: this repo is public. Git history
  still shows the older plans.
- 2026-12-26: success metrics come from Cloud Monitoring and the Cloud Run request logs. Why: Cloud Run already records
  them, so no code change is needed. Rejected: Mixpanel tracking in the proxy. See [docs/success-metrics.md](docs/success-metrics.md).
- 2026-12-18: AWS Lambda is dropped for good (AK), and its files are deleted, not archived. Why: not recorded.
- 2026-12-13: CI signs in to Google Cloud through Workload Identity Federation. Why: to retire the shared deployer key and
  its GitHub secret. Replaces the 2026-11-30 choice of a JSON key.
- 2026-12-08: the service runs as its own account, `express-proxy-prod-ak`, which can read the Slack webhook secret and
  nothing else. Why: a token for the default compute account was stolen, and that account is disabled. The code calls no
  Google API, so it needs no other role. Never create a key for this account.
- 2026-12-03: `/track`, `/engage` and `/groups` retry a network error, a timeout, 429, 502, 503 and 504. A plain 500 or
  another 4xx is not retried. Why: Mixpanel hung for 9 s and sent an HTML page, and clients got 500s. The old retry covered
  network errors only.
- 2026-11-30: the region is the first part of the path (`/us`, `/eu`, `/in`). Why: `api_host` is the only SDK option that
  reaches events, replay and flags. Rejected: a query parameter (the SDK leaves it off replay and flags), a header (the SDK
  has no option for one). It replaces the need for one service per region.
- 2026-11-30: Cloud Run is the only host (AK). Why: not recorded.
- 2026-11-30: a deploy goes to a revision with no traffic first, and rolls back if the live smoke test fails (AK). Why: not
  recorded.
- 2026-11-30: browser tests run on a local machine only, not in CI (AK). Why: not recorded.

## Learned

- 2026-12-08: a revision whose account cannot read its secret does not start. When the compute account was disabled, new
  instances failed and every request returned 500.
- 2026-12-06: Express 4 ignores the promise of an async handler. A throw in one became an unhandled rejection, and the
  process exited. One bad client record could stop the instance. Pass the rejection to `next()`.
- 2026-11-30: the Mixpanel Export API allows 60 queries an hour for each project, and the delivery tests hit that limit. So
  they find events with the Query API, one call for each region every 10 s.

Archive: [2026-12-before-v2.md](memory-archive/2026-12-before-v2.md)
