# MEMORY

Running log of shipped work + decisions. Newest first. Update every
session: what shipped, what was decided, what broke and how it was
fixed.

## decisions

- 2026-11-30: Cloud Run is the only host. CD deploys through `scripts/deploy.sh` (no-traffic candidate, smoke, promote, smoke, auto rollback). Browser tests stay local. See [plans/completed/2026-11-30-cloud-run-only-ci-cd.md](plans/completed/2026-11-30-cloud-run-only-ci-cd.md).

## shipped

- 2026-11-30: CI/CD (`.github/workflows/ci.yml`), live + smoke tests, Node 24, other hosts archived, region routing `/us` `/eu` `/in` ([plans/region-routing.md](plans/region-routing.md), EU acceptance still open).
