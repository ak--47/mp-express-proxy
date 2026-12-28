---
name: verify
description: |
  Run mp-express-proxy's fixed checks before a commit, PR or deploy: typecheck, lint, unit tests with the memory cap, and
  the live and delivery tests when the change needs them. Use when AK says "verify", "run checks", "check everything",
  before /deploy or /wrap, or after a change. Reports each check pass or fail.
---

# verify

Run every check, in this order. Stop at the first failure, fix the cause, then run the checks again from the top.

## 1. Types

```bash
npm run typecheck
```

## 2. Lint

```bash
npm run lint
```

Zero errors and zero warnings.

## 3. Unit tests and the memory cap

```bash
npm test
```

No network. `tests/unit/memory-cap.test.js` runs the `MEMORY.md` cap check, and `tests/unit/deploy-needed.test.js` checks which
files start a deploy.

## 4. Tests against real Mixpanel

These send real events to the test projects, and need the values in `.env` (names in `.env.example`).

```bash
npm run test:live        # before each push that changes code; CI runs it too
npm run test:delivery    # only for a change to routing or forwarding; never in CI
```

- A docs-only change needs neither.
- `test:delivery` can fail for a reason outside the change. Read `TODO.md` for a known one, and show the exact error.
- `npm run test:browser` drives the demo page in headless Chrome. Run it when `demo/` or the SDK routes change.

## Rules

- Never add a disable comment, `any`, `@ts-ignore` or a skipped test to make a check pass. Fix the cause.
- A route change needs a check in `tests/contract.js`.
- `Cannot find module` or `command not found`: run `npm ci`, then run the checks again.
- No `.env`: say which checks did not run. Never print a value from it.
- Report each check with its result: pass, or fail with the first error lines.
