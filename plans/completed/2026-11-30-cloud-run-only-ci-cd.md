# Cloud Run only, CI/CD, live tests (2026-11-30)

Shipped on branch `ops/ci-cd-cloud-run-only`.

## Decisions (AK, 2026-11-30)

- One host: Cloud Run `express-proxy`. Other hosts (Lambda, Azure, Cloud Functions), the deploy button, and the load test moved to `archive/`.
- Deploy safety: no-traffic `candidate` revision, smoke, then 100% traffic, smoke again, roll back on failure (`scripts/deploy.sh`).
- `main` requires CI to pass (branch protection).
- Node 24.
- Browser (Puppeteer) tests are local only.
- GCP auth in CI: the JSON key of `github-actions-deployer@mixpanel-gtm-training` as the `GCP_SA_KEY` secret (same pattern as cerebros). Workload Identity Federation is not used.
- CI failures on `main` post to #fde (`SLACK_ALERT_WEBHOOK_URL` secret, the same webhook as the runtime alerts).

## What changed

- `server.js`: `createApp(opts)` factory (no listen on require), `PLATFORM` switch and unused `FRONTEND_URL` removed, `/ping` reports `commit`, region routing (see `2026-11-30-region-routing.md`).
- Tests: `tests/unit` (no network), `tests/live` and `tests/smoke` share `tests/contract.js`, `tests/browser` (local). The old Jest global setup that spawned `npm run dev` is gone.
- Images are tagged with the commit SHA (was `:latest`), so each revision can be rolled back to.
- Dependencies: 3 host adapters and 5 dev tools removed; `npm audit` reports 0.
