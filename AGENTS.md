# AGENTS.md

A public proxy for the Mixpanel JS SDK. It is a critical service: AK's sites, AK's Chrome extension and team demos send live tracking through it (~1.3M requests/month). [README.md](README.md) holds the routes, config, tests and deploy flow.

## Where it runs

One place only: Cloud Run `express-proxy`, project `mixpanel-gtm-training`, `us-central1`. [cloudbuild.yaml](cloudbuild.yaml) is the complete live config. Old deploy files for Azure Functions and Cloud Functions sit in [archive/](archive/): leave it out of every change.

## Ship path

Merge to `main` deploys to production. [scripts/deploy.sh](scripts/deploy.sh) deploys a no-traffic `candidate` revision, smoke-tests it, moves traffic, and smoke-tests again (rolling back on failure). Every route change therefore needs a check in [tests/contract.js](tests/contract.js): that file is the smoke gate for every deploy.

Before you push:
- `npm run typecheck`, `npm run lint` and `npm test` are green (no network).
- `npm run test:live` is green (real Mixpanel; needs `MIXPANEL_TOKEN` in `.env`).
- For a change to routing or forwarding: `npm run test:delivery` is green. It finds the events in the US and EU test projects with the Query API, the only check that proves data landed.
- Behavior visible to clients (a route, a status code, a header) is unchanged unless the task asks for the change.

Deploy only through `scripts/deploy.sh` (CD, or `npm run deploy`). A bare `gcloud run deploy` or `gcloud builds submit` skips the smoke gate and leaves the `candidate` tag on a stale revision.

## Rules for this code

- **Privacy.** The proxy carries other people's tracking data. Logs and Slack alerts carry the route, status and error only: never a body, query string, header or token. [components/slackAlerts.js](components/slackAlerts.js) `scrub()` is the last line of defense, not the first.
- **Fixed upstreams.** Upstream hosts are constants (`API_HOSTS`, `cdn.mxpnl.com`). No request value may choose a host; a region prefix only picks one of the 3 constants.
- **Client errors are 4xx.** A bad request from a client logs a WARNING and posts no alert. 5xx means our bug or an upstream failure, and it alerts #fde.
- **Public repo.** Secrets live in GitHub Actions secrets (`MIXPANEL_TOKEN`, `SLACK_ALERT_WEBHOOK_URL`; CI deploys through Workload Identity Federation, no key) and Secret Manager (`fde-slack-alert-webhook`). Commit none of them, and none in `plans/` or `MEMORY.md`.

## Linting and types

- Run `npm run lint` and `npm run typecheck` before you call work done. CI runs both.
- oxlint ([oxlint.config.mts](oxlint.config.mts)) runs type-aware rules and the TypeScript 7 type check (`jsconfig.json`, checkJs). A hook in [.claude/settings.json](.claude/settings.json) lints each JS file you edit.
- Do not add disable comments, `any`, `@ts-ignore` or `{Object}` to get past an error. Fix the cause or write a real typedef.
- TS7 reads JSDoc `{object}` as the real `object` type, which has no properties. Describe a shape with `@typedef`.
- Rules that are off have their reasons in `oxlint.config.mts`.

## Gotchas

- `http-proxy-middleware` v2 forwards `req.originalUrl`, not the mount-relative path. A passthrough mounted under a prefix needs a `pathRewrite` that strips the prefix (see `ingestionRouter` in [server.js](server.js)).
- Express matches mount paths case-insensitively. The region prefix check compares `req.baseUrl` so only lowercase `/us`, `/eu`, `/in` match.
- Mixpanel `/track?verbose=1` answers `status: 1` even for an unknown token. Only `/record` and `/flags` prove that a token is valid, so the contract tests use them for that.
- Puppeteer is ESM-only. The browser suite loads it with `import()`; `npm run test:browser` sets `--experimental-vm-modules`.

## Planning & Artifacts

Specs, implementation plans, research notes, and working context docs live in `./plans/`. Write ALL new planning artifacts there, not as root-level TODO/NOTES files or ad-hoc docs/ folders.

- `./plans/`: active work (flat files, or one subfolder per larger effort: spec.md, handoff.md, research/).
- `./plans/completed/`: finished plans, moved here whole once shipped.
- `./plans/` is version-controlled in a public repo: never put secrets, tokens, or customer data in these docs.

## Memory

**[MEMORY.md](MEMORY.md)** at the repo root is the running log of shipped work and decisions. Newest first. Read it before you change behavior that a past decision set, or when a task refers to earlier work. Update it every time you ship: what shipped, what was decided, what broke and how it was fixed. Open `memory-archive/` only when a task needs history older than the live file.

**MEMORY.md is capped at 5,000 words, and an entry is an index, not a record**: date, what shipped or was decided, and a link to the spec, deliverable, or plan carrying the real detail. When the file passes 5,000 words, sweep it: promote anything durable out of the entries about to leave, then move whole entries verbatim, oldest first, into `memory-archive/YYYY-MM.md`. Archived entries are never edited or rewritten.

`scripts/check-memory-cap.mjs` enforces the cap; it runs in `npm test` (`tests/unit/memory-cap.test.js`), so CI runs it.
