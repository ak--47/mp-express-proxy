---
name: deploy
description: Ship local changes on main to production. Runs the local test gate, puts the changes in a PR (or reuses the open one), hands CI, the squash merge and the CD deploy to scripts/ship.mjs, then checks /ping.
disable-model-invocation: true
allowed-tools: Bash
---

# Deploy

The one interactive ship path for this repo. A merge to `main` deploys to production: the `CI / CD`
workflow (`.github/workflows/ci.yml`) re-runs the tests on the push, then its `deploy` job runs
`scripts/deploy.sh` (no-traffic candidate, smoke, promote, smoke, rollback on failure).

**A docs-only merge deploys nothing.** The push run still tests, and its `deploy` job is skipped. That is a success.
`scripts/deploy-needed.sh` holds the list of docs paths. If an earlier deploy failed, a docs-only merge does not retry it:
re-run the failed one.

This proxy carries live tracking (~1.3M requests/month). A bad merge is a production incident.

The name is `deploy`, not `ship`: Claude Code has a built-in `/ship`, and a built-in shadows a project
skill of the same name.

## 1. Preflight

```bash
git rev-parse --abbrev-ref HEAD   # main, or a branch with an open PR
git status --porcelain            # empty AND no open PR for this branch -> "nothing to ship", stop
gh auth status
git fetch origin main
```

On `main`, compare `HEAD` with `origin/main`:

- equal: proceed.
- behind: `git stash -u && git pull --ff-only origin main && git stash pop`. A pop conflict: stop, show it.
- ahead: list `git log --oneline origin/main..HEAD` and ask before carrying those commits into the PR.
- diverged: stop. The user resolves it.

On another branch: check for an open PR with `gh pr view --json number,state,url`. If one is open,
reuse it (commit and push to that branch, skip step 4). Never pull `main` into the branch unasked.

## 2. Local gate (stop on any failure)

From AGENTS.md "Before you push":

```bash
npm test                 # unit, no network
npm run test:live        # real Mixpanel; needs MIXPANEL_TOKEN in .env
npm run test:delivery    # only if the change touches routing or forwarding (server.js routes, makeRequest, parser)
```

- Quote the failing test name and assertion. Do not create a branch.
- `test:delivery` can fail for reasons outside the diff (Query API rate limit 429, a service-account
  permission 403). Show the exact error, say whether the send side passed, and ask the user before
  shipping without it.
- A route change also needs a check in `tests/contract.js` (the smoke gate). If the diff adds or
  changes a route and that file is untouched, stop and say so.

## 3. Review the diff for repo rules

Read `git diff`. Stop and report if any of these is true:

- A log line, alert or error message can carry a body, query string, header or token.
- A request value can choose an upstream host.
- A client error now returns 5xx, or a status, header or route visible to clients changed without the task asking.
- The diff touches `archive/`, or adds a secret (`.env`, keys, webhook URLs) anywhere, `plans/` included.

## 4. Branch, commit, push, PR

```bash
git checkout -b claude/<3-5-word-slug>-<YYYYMMDD-HHMM>
git add <explicit files>          # never -A or .
git diff --name-only              # must be empty: nothing tracked left unstaged
git commit -m "<type>: <subject under 70 chars>"
git push -u origin HEAD
gh pr create --base main --title "<subject>" --body "<summary bullets + which local suites passed>"
```

Add to `MEMORY.md` only a decision with its reason, or something learned that git does not show. Most ships need no entry.
Remove a finished task from `TODO.md`.

## 5. CI, merge, deploy: `scripts/ship.mjs`

Run this in the background (Claude Code: the Bash tool's `run_in_background`). It follows the required
checks, the squash merge and the `CI / CD` push run (tests, then `deploy`) with no model, then prints one
JSON line. Read only that line; do not poll yourself.

```bash
node scripts/ship.mjs watch <pr> --merge squash \
  --checks "Unit tests,Live tests (real Mixpanel),Docker build" \
  --sync "$(git worktree list | head -1 | cut -d' ' -f1)"
```

`--checks` names the required checks: `npm audit` reports only and does not block.

- `shipped`: merged, remote branch deleted, the push run passed. If `synced` is false, run
  `git checkout main && git pull --ff-only origin main && git branch -D <branch>`. Go to step 6.
- `checks_failed`: read `log_tail` of each `failed` check. Explain the failing step and the cause in
  plain words. If the fix is clear, commit and push to the same branch, then run `watch` again. Stop
  after 2 failed fix attempts and hand off with the PR and run URLs.
- `deploy_failed`: read `log_tail`. `scripts/deploy.sh` rolls back by itself when the live smoke fails.
  Check `/ping` (step 6) and report which commit is serving. A failure on `main` also posts to #fde
  (`notify-failure` job).
- `blocked`: tell the user why GitHub refused. `timeout`: report the `stage`.

Never push to `main` directly. `enforce_admins` is off, so an admin push would succeed and skip the PR checks.
Never "fix" a deploy with a bare `gcloud run deploy` or `gcloud builds submit`. Re-run the workflow
(`gh run rerun <run-id> --failed`) or `npm run deploy`.

## 6. Check /ping

```bash
curl -s https://express-proxy-lmozz6xkha-uc.a.run.app/ping   # "commit" must equal merge_sha
```

After a docs-only merge, `commit` stays at the last deployed commit. Check only that `/ping` answers.

## 7. Report

```
Shipped: <subject>
PR:      <url>
Deploy:  <run url>
Live:    /ping commit <sha7> (matches merge), or "docs only, no deploy"
Skipped: <any local suite not run, and why>
```
