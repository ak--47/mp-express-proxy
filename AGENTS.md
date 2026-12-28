# AGENTS.md

A public proxy for the Mixpanel JS SDK. It is a critical service: AK's sites, AK's Chrome extension and team demos send live tracking through it (~1.3M requests/month). [README.md](README.md) holds the routes, config, tests and deploy flow.

## Where it runs

One place only: Cloud Run `express-proxy`, project `mixpanel-gtm-training`, `us-central1`. [cloudbuild.yaml](cloudbuild.yaml) is the complete live config. Old deploy files for Azure Functions and Cloud Functions sit in [archive/](archive/): leave it out of every change.

## Ship path

Merge to `main` deploys to production. A merge that changes only docs does not: [scripts/deploy-needed.sh](scripts/deploy-needed.sh) holds the list. When the service starts to read a file on that list, take the file off it. [scripts/deploy.sh](scripts/deploy.sh) deploys a no-traffic `candidate` revision, smoke-tests it, moves traffic, and smoke-tests again (rolling back on failure). Every route change therefore needs a check in [tests/contract.js](tests/contract.js): that file is the smoke gate for every deploy.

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
- **Public repo.** Secrets live in GitHub Actions secrets (`MIXPANEL_TOKEN`, `SLACK_ALERT_WEBHOOK_URL`; CI deploys through Workload Identity Federation, no key) and Secret Manager (`fde-slack-alert-webhook`). Commit none of them, and none in `MEMORY.md` or `TODO.md`.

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

<!-- ak-repo-setup:plans v5 -->
## Plans

Specs and plans for work on this repo go in `plans/`, not in root files or an ad-hoc `docs/` folder. Research and raw material go in
`research/`. One file (`<yyyy-mm-dd>-<desc>.md`) or one folder per effort. Move it whole when its state changes.

- `plans/active/`: work in progress. Parked work stays here, with `Parked <yyyy-mm-dd>: waits for <what>` at the top.
- `plans/completed/`: shipped. First move each open item to `TODO.md`: nobody reads a completed plan for work.
- `plans/abandoned/`: stopped. Add one line at the top: the date and why.
- The folder is the state. The top of a plan says only what comes next. Correct it in the commit that does the work: a
  stale "not started" makes a later session build it again.
- Code names a plan by its name (`2026-01-02-x.md` section 3), never by its path: comments and test titles too. The path changes when
  the plan moves, and that edit to a source file deploys the service.
- `plans/` is local only (gitignored).
<!-- /ak-repo-setup:plans -->

<!-- ak-repo-setup:research v5 -->
## Research

`research/` at the repo root is local only: git ignores it, always. Make the folder when you need it.

- **Put here:** anything sensitive (customer data, quotes, revenue, Slack or call text), raw files and exports, research notes, and scratch work.
- **Keep out of git:** never `git add -f` a file from it, and never copy sensitive text from it into a commit, a PR, `MEMORY.md` or `TODO.md`.
- Research that leads to work on this repo: write the plan in `plans/`, with no sensitive text.
  Nothing tracked may depend on a file in `research/`: another clone does not have it.
<!-- /ak-repo-setup:research -->

<!-- ak-repo-setup:todo v5 -->
## TODO

[TODO.md](TODO.md) holds small tasks for later: each fits in one session and needs no plan. Newest first, one
`## <task> (<priority>; noted <yyyy-mm-dd>)` section each. Remove a task when it ships. A task that needs a spec
becomes a plan in `plans/active/`.
<!-- /ak-repo-setup:todo -->

<!-- ak-repo-setup:memory v5 -->
## Memory

[MEMORY.md](MEMORY.md) says why this repo is the way it is. Git says what changed. Never write the same thing in both.
For what shipped and when, read `git log`, merged PRs and releases, not `MEMORY.md`.

- **Add** a decision and its reason (who made it, what was rejected), or something learned that the code does not show (a
  measured fact, an outside limit, a dead end). Never secrets or customer data.
- **Never add** what shipped, a release, files changed, versions, PR lists or test counts. Most commits and releases need no entry.
- **Read it** before you change behavior a past decision set. Never `@`-import it.
- **A reversed decision**: add a new entry that says what it replaces. Move the old one to the archive.
- **It archives itself** at 5,000 words: move whole entries word for word, oldest first, into
  `memory-archive/YYYY-MM.md`, and never edit them there. Look there for early choices. Run `node scripts/check-memory-cap.mjs`
  before each commit.
<!-- /ak-repo-setup:memory -->

## Memory notes

- The cap check runs in `npm test` (`tests/unit/memory-cap.test.js`), so CI runs it.
- This repo is public. `MEMORY.md`, `TODO.md` and `memory-archive/` are readable by anyone: no customer name, internal URL or
  person's detail.

<!-- ak-repo-setup:guardrails v5 -->
## Guardrails

- No AI attribution in any commit, tag, PR, issue or release: no Co-Authored-By trailer for an AI tool, no
  "Generated with" footer. `.claude/hooks/block-ai-attribution.sh` blocks it, and `.claude/settings.json` turns
  Claude Code's attribution off.
- oxlint lints each JS or TS file an agent writes (`.claude/hooks/oxlint-on-edit.sh`). Fix what it reports.
  Repo rules and overrides go in `oxlint.config.mts`; ak-repo-setup never rewrites that file.
- The hook files in `.claude/hooks/` come from ak-repo-setup. Do not edit them here. Change them in ak-repo-setup,
  then run its apply in this repo.
<!-- /ak-repo-setup:guardrails -->
