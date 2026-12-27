# Success metrics doc (2026-12-26)

## Scope

Write down what this service measures: request volume, speed and the sites that send requests. Docs only. No code, config or workflow change, and no Mixpanel tracking.

## Changed

- New [docs/success-metrics.md](../../docs/success-metrics.md): metric, source and property.
- One line in [MEMORY.md](../../MEMORY.md).

## Checks

- `npm run typecheck`: pass.
- `npm run lint`: pass.
- `npm test`: pass, 70 tests (includes the memory cap).
- `npm run test:live` and `npm run test:delivery`: not run locally (no `.env`; no route or forwarding change).
