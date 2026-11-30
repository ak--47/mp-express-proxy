# MEMORY

Running log of shipped work + decisions. Newest first. Update every
session: what shipped, what was decided, what broke and how it was
fixed.

## decisions

- 2026-11-30: Cloud Run is the only host. CD deploys through `scripts/deploy.sh` (no-traffic candidate, smoke, promote, smoke, auto rollback). Browser tests stay local. See [plans/completed/2026-11-30-cloud-run-only-ci-cd.md](plans/completed/2026-11-30-cloud-run-only-ci-cd.md).

## shipped

- 2026-11-30: live in express-proxy-00043-siw (PR #7, first CD deploy). Delivery tests (`npm run test:delivery`, local) read events back from US 3978471 and EU 3561632. The Export API allows 60 queries/hour per project: fast polling ran into 429, so the suite now does one batched query per region every 15 s.

- 2026-11-30: CI/CD (`.github/workflows/ci.yml`), live + smoke tests, Node 24, other hosts archived, region routing `/us` `/eu` `/in` ([plans/region-routing.md](plans/region-routing.md), EU acceptance still open).
