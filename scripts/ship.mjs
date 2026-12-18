#!/usr/bin/env node
// ship: follow a GitHub pull request through checks, merge and deploy, with no model in the loop.
// One file, Node 18+, no npm packages. Needs git and gh (logged in). Copy it into a repo as scripts/ship.mjs.
//
// Every command prints one compact JSON line on stdout and exits non-zero with a reason.
// Progress goes to stderr, one short line per state change. gh output never streams.
// Exit codes: 0 ok, 1 failed (checks, deploy, gh error), 2 bad usage, 3 blocked (GitHub refused), 4 timeout.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `ship: follow a GitHub pull request through checks, merge and deploy. One JSON line on stdout.

Usage:
  ship pr [--base B] [--title T] [--body-file F] [--draft]
  ship status [<pr>]
  ship watch [<pr>] [--merge [squash|merge|rebase]] [--after-merge auto|none|<workflow file>]
             [--checks all|none|<name,name>] [--timeout 45m] [--sync <main checkout>] [--quiet]
             [--admin-if-review]
  ship watch-all <file>

Common option: --repo <dir> runs in <dir> instead of the current folder.
<pr> is a number or a PR URL. Without it, ship uses the PR of the current branch.

Commands:
  pr         git push -u origin HEAD, then open a PR for the branch if it has none.
             Prints {"result":"pr","pr":N,"url":...,"head":sha,"base":B,"created":bool}.
  status     One snapshot: state, checks passed/total/failed, review decision, mergeable.
  watch      Polls the PR every 15 s (backing off to 60 s) until every non-skipped check on the head passes.
             An empty check list never passes: ship waits 3 minutes for checks to appear. A repo with no
             workflows at all records "no_ci" and goes on.
             A failed check prints {"result":"checks_failed","failed":[{"name","url","log_tail"}]} (exit 1).
             Without --merge, green ends the watch: {"result":"green"} (exit 0).
             --merge merges with the given method, else the first one the repo allows (squash, merge,
             rebase), then deletes the remote branch. GitHub refusing prints {"result":"blocked"} (exit 3).
             No --admin, except --admin-if-review: when every check passed, GitHub reports BLOCKED with review
             required (or no decision), and every pull_request ruleset on the base lets you bypass it, ship
             retries the merge with --admin and adds "admin":true. Anything else stays blocked.
             --after-merge auto (default with --merge) waits for every workflow run on the base branch at the
             merge commit (2 minutes for runs to appear; none records "no_deploy_runs"). A workflow file
             waits for that workflow only. A failed run prints {"result":"deploy_failed"} (exit 1).
             --sync <dir> runs git pull --ff-only in <dir> after success, only if <dir> is on the base branch
             and has no uncommitted changes. Success prints {"result":"shipped",...,"synced":bool}.
             --timeout (s, m or h; default 45m) prints {"result":"timeout","stage":...} (exit 4).
             A GitHub rate limit reply stops at once, with no retry: {"result":"rate_limited","reset":...}
             (exit 4; a secondary limit gives an estimated reset 5 minutes ahead).
  watch-all  Each line of <file>: <dir> <pr> [watch flags]. Runs one watch per line, 8 at a time, prints each
             final JSON line as it finishes, then {"result":"summary","shipped":n,"green":n,"failed":n,
             "blocked":n,"timeout":n,"rate_limited":n}. Exit 0 only if every line shipped (or ended green without
             --merge); 1 if any failed or blocked; else 4. After a rate limit, it starts no more lines.

Status hook: if SHIP_NOTIFY is set, ship runs it with sh -c at each state change, with SHIP_STATE
(checks, green, merging, deploying, shipped, failed, blocked, timeout), SHIP_STATUS (at most 40 chars),
SHIP_URL, SHIP_REPO (owner/name) and SHIP_PR. Its exit code is ignored; it is stopped after 5 s.

Tuning (seconds): SHIP_POLL_MIN (15), SHIP_POLL_MAX (60), SHIP_CHECKS_WAIT (180), SHIP_RUNS_WAIT (120).

Exit codes: 0 ok, 1 failed, 2 bad usage, 3 blocked, 4 timeout or rate limited.`;

const PR_FIELDS = 'number,url,state,isDraft,headRefOid,headRefName,baseRefName,reviewDecision,mergeable,' +
    'mergeStateStatus,statusCheckRollup,mergeCommit,isCrossRepository';
const RUN_OK = new Set(['success', 'neutral', 'skipped']);
const MAX_PARALLEL = 8;
const GH_RETRIES = 5;

class UsageError extends Error {}
class Fatal extends Error {}
// GitHub refused a call for its rate limit. Never retried: the watch stops and prints rate_limited (exit 4).
class RateLimited extends Error {
    constructor(message, reset, estimated, secondary) {
        super(message);
        Object.assign(this, { reset, estimated, secondary });
    }
}
class Finish extends Error {
    constructor(result, code) {
        super(result.result);
        this.result = result;
        this.code = code;
    }
}

// ---------- small helpers ----------

function envSeconds(name, def) {
    const v = process.env[name];
    if (v === undefined || v === '') return def;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new UsageError(`${name} must be a number of seconds, got: ${v}`);
    return n;
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const lastLine = (s) => (s || '').trim().split('\n').filter(Boolean).pop() || '';
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const tail = (s, n) => s.replace(/\n+$/, '').split('\n').slice(-n).join('\n');
const cap = (s, n) => [...s].slice(0, n).join('');
const short = (sha) => (sha || '').slice(0, 7);
const expandHome = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p);

const RATE_LIMIT = /rate limit|abuse detection|submitted too quickly/i;
const SECONDARY_LIMIT = /secondary rate limit|abuse detection|submitted too quickly/i;

function run(cmd, args, cwd) {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.error) {
        if (r.error.code === 'ENOENT') throw new Fatal(`${cmd} is not installed (or ${cwd} is missing)`);
        throw new Fatal(`${cmd} failed to start: ${r.error.message}`);
    }
    const code = r.status === null ? 1 : r.status;
    if (cmd === 'gh' && code !== 0 && RATE_LIMIT.test(r.stderr || '')) throw rateLimited(r.stderr);
    return { code, out: r.stdout || '', err: r.stderr || '' };
}

// Builds the RateLimited error with the reset time. A primary limit asks GET /rate_limit once (that endpoint
// does not count against the limit). A secondary limit has no reset time in gh's output, and GitHub asks
// clients to wait at least a minute; ship reports an estimate 5 minutes ahead.
function rateLimited(stderr) {
    const reason = lastLine(stripAnsi(stderr));
    const secondary = SECONDARY_LIMIT.test(stderr);
    let reset = null;
    if (!secondary) {
        const r = spawnSync('gh', ['api', 'rate_limit'], { encoding: 'utf8' });
        let data = null;
        if (r.status === 0) {
            try {
                data = JSON.parse(r.stdout);
            } catch {
                data = null; // no JSON: fall back to the estimate below, marked reset_estimated
            }
        }
        const res = data && data.resources && (/graphql/i.test(stderr) ? data.resources.graphql : data.resources.core);
        if (res && res.reset) reset = new Date(res.reset * 1000).toISOString();
    }
    const estimated = !reset;
    if (estimated) reset = new Date(Date.now() + 300 * 1000).toISOString();
    return new RateLimited(reason, reset, estimated, secondary);
}

function must(cmd, args, cwd) {
    const r = run(cmd, args, cwd);
    if (r.code !== 0) {
        throw new Fatal(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${lastLine(r.err) || `exit ${r.code}`}`);
    }
    return r.out;
}

function ghJson(args, cwd) {
    const out = must('gh', args, cwd);
    try {
        return JSON.parse(out);
    } catch {
        throw new Fatal(`gh ${args.slice(0, 2).join(' ')} printed no JSON: ${cap(out.trim(), 200)}`);
    }
}

// ---------- argument parsing ----------

// Parses flags by a spec: { name: 'value' | 'bool' | 'optional' (value only if it does not start with --) }.
function parseArgs(argv, spec, maxPositional) {
    const opts = {};
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-h' || a === '--help') throw new Finish({ help: true }, 0);
        if (a.startsWith('--')) {
            const name = a.slice(2);
            const kind = spec[name];
            if (!kind) throw new UsageError(`unknown option: ${a}`);
            if (kind === 'bool') {
                opts[name] = true;
            } else if (kind === 'optional') {
                const next = argv[i + 1];
                if (next !== undefined && !next.startsWith('--') && /^(squash|merge|rebase|auto)$/.test(next)) {
                    opts[name] = next;
                    i++;
                } else {
                    opts[name] = 'auto';
                }
            } else {
                const next = argv[i + 1];
                if (next === undefined || next.startsWith('--')) throw new UsageError(`${a} needs a value`);
                opts[name] = next;
                i++;
            }
        } else {
            pos.push(a);
        }
    }
    if (pos.length > maxPositional) throw new UsageError(`unexpected argument: ${pos[maxPositional]}`);
    return { opts, pos };
}

function parseDuration(s) {
    const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(s);
    if (!m) throw new UsageError(`--timeout must look like 90s, 45m or 2h, got: ${s}`);
    return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] || 's'];
}

function repoDir(opts) {
    const dir = path.resolve(expandHome(opts.repo || '.'));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`not a folder: ${dir}`);
    return dir;
}

// Finds owner/name and the PR number. A PR URL names its own repo, so it works from any folder.
function resolveTarget(dir, prArg) {
    let repo = null;
    let pr = null;
    if (prArg !== undefined) {
        const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(prArg);
        if (m) {
            repo = m[1];
            pr = Number(m[2]);
        } else if (/^#?\d+$/.test(prArg)) {
            pr = Number(prArg.replace('#', ''));
        } else {
            throw new UsageError(`not a PR number or URL: ${prArg}`);
        }
    }
    if (!repo) repo = ghJson(['repo', 'view', '--json', 'nameWithOwner'], dir).nameWithOwner;
    if (!pr) {
        const r = run('gh', ['pr', 'view', '--json', 'number'], dir);
        if (r.code !== 0) throw new Fatal(`no PR for the current branch in ${dir}; pass a PR number (${lastLine(r.err)})`);
        pr = JSON.parse(r.out).number;
    }
    return { dir, repo, pr, url: `https://github.com/${repo}/pull/${pr}` };
}

let activeReporter = null; // the watch's Reporter, so a rate limit anywhere still runs the status hook
let activeMergeSha = null; // set once merged, so a rate limit after the merge still reports it

const viewPr = (t) => ghJson(['pr', 'view', String(t.pr), '-R', t.repo, '--json', PR_FIELDS], t.dir);

// ---------- checks ----------

function outcomeOf(c) {
    if (c.__typename === 'StatusContext' || (c.state !== undefined && c.status === undefined)) {
        if (c.state === 'SUCCESS') return 'pass';
        if (c.state === 'PENDING' || c.state === 'EXPECTED') return 'pending';
        return 'fail';
    }
    if (c.status !== 'COMPLETED') return 'pending';
    if (c.conclusion === 'SUCCESS' || c.conclusion === 'NEUTRAL') return 'pass';
    if (c.conclusion === 'SKIPPED') return 'skipped';
    return 'fail';
}

// Summarizes the head commit's checks. A re-run check keeps only its newest result.
// filter: null (all checks) or a list of names ("name" or "workflow / name").
function summarize(rollup, filter) {
    const latest = new Map();
    for (const c of rollup || []) {
        const name = c.name || c.context || '?';
        const workflow = c.workflowName || '';
        const key = `${c.__typename || ''}\u0000${workflow}\u0000${name}`;
        const started = c.startedAt || c.createdAt || '';
        const prev = latest.get(key);
        if (!prev || started >= prev.started) {
            latest.set(key, { name, workflow, url: c.detailsUrl || c.targetUrl || '', started, outcome: outcomeOf(c) });
        }
    }
    let all = [...latest.values()];
    const matches = (c, n) => c.name === n || `${c.workflow} / ${c.name}` === n;
    let missing = [];
    if (filter) {
        all = all.filter((c) => filter.some((n) => matches(c, n)));
        missing = filter.filter((n) => !all.some((c) => matches(c, n)));
    }
    const counted = all.filter((c) => c.outcome !== 'skipped');
    return {
        passed: counted.filter((c) => c.outcome === 'pass').length,
        total: counted.length,
        pending: counted.filter((c) => c.outcome === 'pending').length,
        failed: counted.filter((c) => c.outcome === 'fail'),
        missing,
    };
}

// Last 40 lines of the failed steps' log, for a GitHub Actions check. Other checks have no log here.
function logTail(t, url) {
    const m = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url || '');
    if (!m) return '';
    const args = m[2] ? ['run', 'view', '--job', m[2]] : ['run', 'view', m[1]];
    const r = run('gh', [...args, '-R', t.repo, '--log-failed'], t.dir);
    if (r.code !== 0) return `(no log: ${lastLine(r.err) || `gh exit ${r.code}`})`;
    return tail(stripAnsi(r.out), 40);
}

function countWorkflows(t) {
    const r = ghJson(['api', `repos/${t.repo}/actions/workflows?per_page=100`], t.dir);
    return (r.workflows || []).filter((w) => w.state === 'active').length;
}

// ---------- progress and the status hook ----------

class Reporter {
    constructor(t, quiet) {
        this.t = t;
        this.quiet = quiet;
        this.lastLine = '';
        this.lastHook = '';
    }

    // One stderr line when the text changes; the hook when the state or status changes.
    step(state, text, status = text, url = this.t.url) {
        if (!this.quiet && text && text !== this.lastLine) {
            process.stderr.write(`#${this.t.pr} ${text}\n`);
            this.lastLine = text;
        }
        const hookKey = `${state}\u0000${status}`;
        if (hookKey === this.lastHook) return;
        this.lastHook = hookKey;
        const cmd = process.env.SHIP_NOTIFY;
        if (!cmd) return;
        spawnSync('sh', ['-c', cmd], {
            stdio: 'ignore',
            timeout: 5000,
            env: {
                ...process.env,
                SHIP_STATE: state,
                SHIP_STATUS: cap(`#${this.t.pr} ${status}`, 40),
                SHIP_URL: url,
                SHIP_REPO: this.t.repo,
                SHIP_PR: String(this.t.pr),
            },
        });
    }

    finish(state, status, result, code, url) {
        this.step(state, '', status, url);
        throw new Finish(result, code);
    }
}

// Polls fn() until it returns a value. fn gets { changed } to say whether to reset the backoff.
// A gh failure is retried; GH_RETRIES failures in a row end the watch.
async function poll(stage, deadline, rep, fn) {
    const min = envSeconds('SHIP_POLL_MIN', 15);
    const max = Math.max(min, envSeconds('SHIP_POLL_MAX', 60));
    let delay = min;
    let failures = 0;
    for (;;) {
        let out;
        try {
            out = await fn();
            failures = 0;
        } catch (e) {
            if (!(e instanceof Fatal)) throw e;
            failures++;
            if (failures >= GH_RETRIES) throw e;
            process.stderr.write(`#${rep.t.pr} ${e.message} (try ${failures}/${GH_RETRIES})\n`);
            out = { changed: false };
        }
        if (out.done) return out.value;
        if (Date.now() >= deadline) {
            rep.finish('timeout', `timeout (${stage})`, { result: 'timeout', pr: rep.t.pr, stage, url: rep.t.url }, 4);
        }
        delay = out.changed ? min : Math.min(max, delay * 1.5);
        await sleep(Math.min(delay, Math.max(0, (deadline - Date.now()) / 1000)));
    }
}

// ---------- watch stages ----------

async function waitChecks(t, o, rep, deadline) {
    const appearWait = envSeconds('SHIP_CHECKS_WAIT', 180) * 1000;
    const start = Date.now();
    let workflows = null;
    let lastKey = '';
    return poll('checks', deadline, rep, async () => {
        const pr = viewPr(t);
        if (pr.state === 'MERGED') return { done: true, value: { pr } };
        if (pr.state === 'CLOSED') {
            rep.finish('blocked', 'blocked: closed', { result: 'blocked', pr: t.pr, reason: 'PR is closed, not merged', url: t.url }, 3);
        }
        if (o.checks === 'none') return { done: true, value: { pr, checks: null } };
        const s = summarize(pr.statusCheckRollup, o.checkFilter);
        if (s.failed.length) {
            const failed = s.failed.map((c) => ({ name: c.name, url: c.url, log_tail: logTail(t, c.url) }));
            process.stderr.write(`#${t.pr} checks failed: ${failed.map((f) => f.name).join(', ')}\n`);
            rep.finish('failed', '✕ checks failed',
                { result: 'checks_failed', pr: t.pr, head: pr.headRefOid, failed, url: t.url }, 1, failed[0].url || t.url);
        }
        if (s.total > 0 && s.pending === 0 && s.missing.length === 0) {
            return { done: true, value: { pr, checks: { passed: s.passed, total: s.total } } };
        }
        if (s.total === 0 && !o.checkFilter) {
            if (workflows === null) workflows = countWorkflows(t);
            if (workflows === 0) {
                rep.step('checks', 'no CI (repo has no workflows)', 'no CI');
                return { done: true, value: { pr, checks: null, noCi: true } };
            }
        }
        if ((s.total === 0 || s.missing.length) && Date.now() - start >= appearWait) {
            const reason = s.missing.length ? `checks never appeared: ${s.missing.join(', ')}` : 'no checks appeared';
            rep.finish('timeout', 'timeout (no checks)',
                { result: 'timeout', pr: t.pr, stage: 'checks_appear', reason, url: t.url }, 4);
        }
        const text = s.total === 0 ? 'checks waiting to start' : `checks ${s.passed}/${s.total}`;
        rep.step('checks', text);
        const key = `${pr.headRefOid} ${s.passed}/${s.total}/${s.pending}`;
        const changed = key !== lastKey;
        lastKey = key;
        return { changed };
    });
}

function mergeMethod(t, wanted) {
    if (wanted && wanted !== 'auto') return wanted;
    const r = ghJson(['repo', 'view', t.repo, '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed'], t.dir);
    if (r.squashMergeAllowed) return 'squash';
    if (r.mergeCommitAllowed) return 'merge';
    if (r.rebaseMergeAllowed) return 'rebase';
    return null;
}

async function doMerge(t, o, rep, deadline, pr, checksGreen) {
    const method = mergeMethod(t, o.merge);
    if (!method) {
        rep.finish('blocked', '✕ blocked', { result: 'blocked', pr: t.pr, reason: 'the repo allows no merge method', url: t.url }, 3);
    }
    rep.step('merging', `merging (${method})`, 'merging');
    // No --delete-branch: in a worktree, gh then tries to check out the base branch, which another checkout
    // holds, and fails. deleteBranch() removes the remote branch after the merge.
    // --match-head-commit merges only the commit whose checks passed.
    const r = run('gh', ['pr', 'merge', String(t.pr), '-R', t.repo, `--${method}`,
        '--match-head-commit', pr.headRefOid], t.dir);
    let admin = false;
    if (r.code !== 0) {
        const after = viewPr(t);
        if (after.state !== 'MERGED') {
            let reason = lastLine(stripAnsi(r.err)) || `gh pr merge exit ${r.code}`;
            process.stderr.write(`#${t.pr} merge refused: ${reason}\n`);
            if (o.adminIfReview) {
                const why = reviewOnlyBlock(t, o, after, checksGreen);
                if (why) {
                    reason += ` (no --admin: ${why})`;
                } else {
                    process.stderr.write(`#${t.pr} the only block is the review rule; merging with --admin\n`);
                    const ra = run('gh', ['pr', 'merge', String(t.pr), '-R', t.repo, `--${method}`, '--admin',
                        '--match-head-commit', pr.headRefOid], t.dir);
                    if (ra.code === 0 || viewPr(t).state === 'MERGED') {
                        admin = true;
                    } else {
                        reason = `--admin refused: ${lastLine(stripAnsi(ra.err)) || `gh pr merge exit ${ra.code}`}`;
                    }
                }
            }
            if (!admin) rep.finish('blocked', `✕ blocked`, { result: 'blocked', pr: t.pr, reason, url: t.url }, 3);
        }
    }
    // A merge queue merges later; wait for the merge commit.
    return poll('merge', deadline, rep, async () => {
        const now = viewPr(t);
        if (now.state === 'MERGED' && now.mergeCommit && now.mergeCommit.oid) return { done: true, value: { pr: now, admin } };
        if (now.state === 'CLOSED') {
            rep.finish('blocked', '✕ blocked', { result: 'blocked', pr: t.pr, reason: 'PR closed without merge', url: t.url }, 3);
        }
        rep.step('merging', 'waiting for the merge commit', 'merging');
        return { changed: false };
    });
}

// Deletes the PR's remote branch after the merge. git push when the folder's origin is the PR's repo, else the
// GitHub API, so ship never deletes a branch of another repo. A branch already gone counts as deleted.
// A failure is reported in the result; it does not undo or fail the merge.
function deleteBranch(t, pr) {
    const branch = pr.headRefName;
    if (pr.isCrossRepository) return { branch_deleted: false, branch_reason: 'the branch is in a fork' };
    const gone = /remote ref does not exist|Reference does not exist|HTTP 422|HTTP 404/i;
    const origin = run('git', ['-C', t.dir, 'remote', 'get-url', 'origin']);
    const url = origin.out.trim().replace(/\.git$/, '').replace(/\/$/, '');
    let r;
    try {
        r = origin.code === 0 && (url.endsWith(`/${t.repo}`) || url.endsWith(`:${t.repo}`))
            ? run('git', ['-C', t.dir, 'push', '--quiet', 'origin', '--delete', branch])
            : run('gh', ['api', '-X', 'DELETE', `repos/${t.repo}/git/refs/heads/${branch}`], t.dir);
    } catch (e) {
        if (!(e instanceof RateLimited)) throw e;
        return { branch_deleted: false, branch_reason: `rate limited: ${e.message}` };
    }
    if (r.code === 0 || gone.test(r.err)) return { branch_deleted: true };
    return { branch_deleted: false, branch_reason: lastLine(stripAnsi(r.err)) || `exit ${r.code}` };
}

// --admin-if-review: returns null when the only thing between a green PR and the merge is a review rule that
// the current user may bypass; else the reason not to use --admin. Every check must have passed (no --checks
// narrowing or skip), GitHub must report BLOCKED with review required or no decision, and every ruleset with a
// pull_request rule on the base branch must allow this user to bypass it. ship uses --admin only after every
// check passed, so a bypass of the checks rules (if the repo allowed one) has nothing left to skip.
function reviewOnlyBlock(t, o, pr, checksGreen) {
    if (!checksGreen) return 'not every check was verified green';
    if (pr.mergeStateStatus !== 'BLOCKED') return `merge state is ${pr.mergeStateStatus}, not BLOCKED`;
    if (pr.reviewDecision && pr.reviewDecision !== 'REVIEW_REQUIRED') return `review decision is ${pr.reviewDecision}`;
    const rules = ghJson(['api', `repos/${t.repo}/rules/branches/${encodeURIComponent(pr.baseRefName)}`], t.dir);
    const ids = [...new Set((rules || []).filter((r) => r.type === 'pull_request').map((r) => r.ruleset_id))];
    if (!ids.length) return 'no ruleset with a pull_request rule on the base branch';
    for (const id of ids) {
        const rs = ghJson(['api', `repos/${t.repo}/rulesets/${id}`], t.dir);
        const bypass = rs.current_user_can_bypass || 'never';
        if (bypass === 'never') return `ruleset ${id} does not let you bypass it`;
    }
    return null;
}

function matchesWorkflow(r, wf) {
    const p = r.path || '';
    return p === wf || p === `.github/workflows/${wf}` || p.endsWith(`/${wf}`) || r.name === wf;
}

async function waitDeploy(t, o, rep, deadline, mergeSha, base) {
    if (o.afterMerge === 'none') return { runs: [] };
    const wf = o.afterMerge === 'auto' ? null : o.afterMerge;
    const appearWait = envSeconds('SHIP_RUNS_WAIT', 120) * 1000;
    const start = Date.now();
    let lastIds = '';
    let settled = false;
    rep.step('deploying', 'deploy waiting for runs', 'deploying');
    return poll('deploy', deadline, rep, async () => {
        const data = ghJson(['api', `repos/${t.repo}/actions/runs?head_sha=${mergeSha}&per_page=100`], t.dir);
        const runs = (data.workflow_runs || [])
            .filter((r) => r.head_branch === base && (!wf || matchesWorkflow(r, wf)));
        if (runs.length === 0) {
            if (Date.now() - start >= appearWait) {
                if (wf) {
                    rep.finish('timeout', 'timeout (no deploy run)',
                        { result: 'timeout', pr: t.pr, stage: 'deploy_appear', reason: `no run of ${wf}`, merge_sha: mergeSha, url: t.url }, 4);
                }
                rep.step('deploying', 'no deploy runs', 'no deploy runs');
                return { done: true, value: { runs: [], noDeployRuns: true } };
            }
            return { changed: false };
        }
        const failed = runs.find((r) => r.status === 'completed' && !RUN_OK.has(r.conclusion));
        if (failed) {
            const tailText = logTail(t, failed.html_url);
            process.stderr.write(`#${t.pr} deploy failed: ${failed.name}\n`);
            rep.finish('failed', '✕ deploy failed', {
                result: 'deploy_failed', pr: t.pr, merge_sha: mergeSha, name: failed.name, conclusion: failed.conclusion,
                run: failed.html_url, log_tail: tailText,
            }, 1, failed.html_url);
        }
        const done = runs.filter((r) => r.status === 'completed').length;
        const ids = runs.map((r) => `${r.id}:${r.status}`).sort().join(',');
        const changed = ids !== lastIds;
        lastIds = ids;
        if (done === runs.length) {
            // A workflow_run trigger can start a new run after these finish. Wait one quiet poll.
            if (settled && !changed) {
                rep.step('deploying', 'deploy ok', 'deploy ok');
                return {
                    done: true,
                    value: { runs: runs.map((r) => ({ name: r.name, workflow: path.basename(r.path || ''), conclusion: r.conclusion, url: r.html_url })) },
                };
            }
            settled = true;
            return { changed: true };
        }
        settled = false;
        rep.step('deploying', `deploy running ${done}/${runs.length}`, `deploying ${done}/${runs.length}`, runs[0].html_url);
        return { changed };
    });
}

function syncCheckout(dir, base) {
    const abs = path.resolve(expandHome(dir));
    const head = run('git', ['-C', abs, 'rev-parse', '--abbrev-ref', 'HEAD']);
    if (head.code !== 0) return { synced: false, sync_reason: `not a git checkout: ${abs}` };
    const branch = head.out.trim();
    if (branch !== base) return { synced: false, sync_reason: `${abs} is on ${branch}, not ${base}` };
    const dirty = run('git', ['-C', abs, 'status', '--porcelain', '--untracked-files=no']);
    if (dirty.code !== 0) return { synced: false, sync_reason: `git status failed: ${lastLine(dirty.err)}` };
    if (dirty.out.trim()) return { synced: false, sync_reason: `${abs} has uncommitted changes` };
    const pull = run('git', ['-C', abs, 'pull', '--ff-only', '--quiet']);
    if (pull.code !== 0) return { synced: false, sync_reason: `git pull --ff-only failed: ${lastLine(pull.err)}` };
    return { synced: true };
}

// ---------- commands ----------

function cmdStatus(argv) {
    const { opts, pos } = parseArgs(argv, { repo: 'value' }, 1);
    const t = resolveTarget(repoDir(opts), pos[0]);
    const pr = viewPr(t);
    const s = summarize(pr.statusCheckRollup, null);
    throw new Finish({
        result: 'status', pr: pr.number, url: pr.url, state: pr.state, draft: pr.isDraft, head: pr.headRefOid,
        base: pr.baseRefName,
        checks: { passed: s.passed, total: s.total, pending: s.pending, failed: s.failed.map((c) => c.name) },
        review: pr.reviewDecision || null, mergeable: pr.mergeable, merge_state: pr.mergeStateStatus,
        merge_sha: pr.mergeCommit ? pr.mergeCommit.oid : null,
    }, 0);
}

function cmdPr(argv) {
    const { opts } = parseArgs(argv, { repo: 'value', base: 'value', title: 'value', 'body-file': 'value', draft: 'bool', quiet: 'bool' }, 0);
    const dir = repoDir(opts);
    if (opts['body-file'] && !existsSync(opts['body-file'])) throw new UsageError(`no such file: ${opts['body-file']}`);
    const branch = must('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim();
    if (branch === 'HEAD') throw new Fatal('detached HEAD: check out a branch first');
    const info = ghJson(['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'], dir);
    const repo = info.nameWithOwner;
    const base = opts.base || (info.defaultBranchRef && info.defaultBranchRef.name);
    if (!base) throw new Fatal('could not find the default branch; pass --base');
    if (branch === base) throw new Fatal(`on ${base}: ship pr needs a feature branch`);

    const push = run('git', ['push', '-u', 'origin', 'HEAD'], dir);
    if (!opts.quiet && push.err.trim()) process.stderr.write(push.err);
    if (push.code !== 0) throw new Fatal(`git push failed: ${lastLine(push.err)}`);
    const head = must('git', ['rev-parse', 'HEAD'], dir).trim();

    const open = ghJson(['pr', 'list', '-R', repo, '--head', branch, '--state', 'open', '--json', 'number,url,baseRefName'], dir);
    if (open.length) {
        const p = open[0];
        throw new Finish({ result: 'pr', pr: p.number, url: p.url, head, base: p.baseRefName, created: false }, 0);
    }
    const args = ['pr', 'create', '-R', repo, '--base', base, '--head', branch];
    if (!opts.title && !opts['body-file']) {
        args.push('--fill');
    } else {
        args.push('--title', opts.title || must('git', ['log', '-1', '--format=%s'], dir).trim());
        if (opts['body-file']) args.push('--body-file', path.resolve(opts['body-file']));
        else args.push('--body', '');
    }
    if (opts.draft) args.push('--draft');
    const out = must('gh', args, dir);
    const m = /https:\/\/github\.com\/\S+\/pull\/(\d+)/.exec(out);
    if (!m) throw new Fatal(`gh pr create printed no PR URL: ${cap(out.trim(), 200)}`);
    throw new Finish({ result: 'pr', pr: Number(m[1]), url: m[0], head, base, created: true }, 0);
}

async function cmdWatch(argv) {
    const { opts, pos } = parseArgs(argv, {
        repo: 'value', merge: 'optional', 'after-merge': 'value', checks: 'value', timeout: 'value', sync: 'value', quiet: 'bool', 'admin-if-review': 'bool',
    }, 1);
    const o = {
        merge: opts.merge || null,
        adminIfReview: !!opts['admin-if-review'],
        afterMerge: opts['after-merge'] || (opts.merge ? 'auto' : 'none'),
        checks: opts.checks || 'all',
        timeout: parseDuration(opts.timeout || '45m'),
        sync: opts.sync || null,
    };
    o.checkFilter = o.checks === 'all' || o.checks === 'none' ? null : o.checks.split(',').map((s) => s.trim()).filter(Boolean);
    if (o.checkFilter && !o.checkFilter.length) throw new UsageError('--checks needs all, none or a list of names');
    if (o.sync && !existsSync(expandHome(o.sync))) throw new UsageError(`--sync: no such folder: ${o.sync}`);
    for (const n of ['SHIP_POLL_MIN', 'SHIP_POLL_MAX', 'SHIP_CHECKS_WAIT', 'SHIP_RUNS_WAIT']) envSeconds(n, 0);

    if (o.adminIfReview && !o.merge) throw new UsageError('--admin-if-review needs --merge');
    const t = resolveTarget(repoDir(opts), pos[0]);
    const rep = new Reporter(t, !!opts.quiet);
    activeReporter = rep;
    const deadline = Date.now() + o.timeout * 1000;

    const c = await waitChecks(t, o, rep, deadline);
    let pr = c.pr;
    let branch = {};
    const checkInfo = c.noCi ? { no_ci: true } : c.checks ? { checks: c.checks } : {};
    if (pr.state !== 'MERGED') {
        rep.step('green', c.noCi ? 'no CI, ready' : c.checks ? 'checks green' : 'checks skipped', c.checks ? 'checks green' : 'ready');
        if (!o.merge) {
            throw new Finish({ result: 'green', pr: t.pr, head: pr.headRefOid, ...checkInfo, url: t.url }, 0);
        }
        const m = await doMerge(t, o, rep, deadline, pr, !!c.checks && o.checks === 'all');
        pr = m.pr;
        if (m.admin) branch.admin = true;
        branch = { ...branch, ...deleteBranch(t, pr) };
        if (!branch.branch_deleted) process.stderr.write(`#${t.pr} branch ${pr.headRefName} not deleted: ${branch.branch_reason}\n`);
    }
    const mergeSha = pr.mergeCommit && pr.mergeCommit.oid;
    if (!mergeSha) throw new Fatal('the PR is merged but GitHub reports no merge commit');
    activeMergeSha = mergeSha;
    rep.step('merging', `merged ${short(mergeSha)}`, `merged ${short(mergeSha)}`);

    const d = await waitDeploy(t, o, rep, deadline, mergeSha, pr.baseRefName);
    const sync = o.sync ? syncCheckout(o.sync, pr.baseRefName) : { synced: false };
    if (o.sync && !opts.quiet) process.stderr.write(`#${t.pr} ${sync.synced ? 'synced' : `not synced: ${sync.sync_reason}`}\n`);
    const result = {
        result: 'shipped', pr: t.pr, merge_sha: mergeSha, ...checkInfo, runs: d.runs,
        ...branch, ...(d.noDeployRuns ? { no_deploy_runs: true } : {}), ...sync, url: t.url,
    };
    rep.finish('shipped', '✓ shipped', result, 0);
}

async function cmdWatchAll(argv) {
    const { pos } = parseArgs(argv, {}, 1);
    if (!pos[0]) throw new UsageError('watch-all needs a file');
    if (!existsSync(pos[0])) throw new UsageError(`no such file: ${pos[0]}`);
    const jobs = [];
    readFileSync(pos[0], 'utf8').split('\n').forEach((line, i) => {
        const words = line.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
        if (!words.length) return;
        if (words.length < 2) throw new UsageError(`${pos[0]}:${i + 1}: expected <dir> <pr> [watch flags]`);
        jobs.push({ dir: expandHome(words[0]), pr: words[1], flags: words.slice(2) });
    });
    if (!jobs.length) throw new UsageError(`${pos[0]} lists no PRs`);

    const self = fileURLToPath(import.meta.url);
    const counts = { shipped: 0, green: 0, failed: 0, blocked: 0, timeout: 0, rate_limited: 0 };
    const bucket = { shipped: 'shipped', green: 'green', blocked: 'blocked', timeout: 'timeout', rate_limited: 'rate_limited' };
    let next = 0;
    let limited = false; // after one watch hits the rate limit, start no more

    const runOne = (job) => new Promise((resolve) => {
        const label = `${path.basename(job.dir)} ${job.pr}`;
        const child = spawn(process.execPath, [self, 'watch', job.pr, '--repo', job.dir, ...job.flags],
            { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let errBuf = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => {
            errBuf += d;
            const lines = errBuf.split('\n');
            errBuf = lines.pop();
            for (const l of lines) process.stderr.write(`[${label}] ${l}\n`);
        });
        child.on('close', (code) => {
            if (errBuf) process.stderr.write(`[${label}] ${errBuf}\n`);
            let result;
            try {
                result = JSON.parse(lastLine(out));
            } catch {
                result = { result: 'error', reason: `ship watch printed no JSON (exit ${code})` };
            }
            result = { dir: job.dir, ...result };
            if (result.pr === undefined) result.pr = job.pr;
            process.stdout.write(`${JSON.stringify(result)}\n`);
            counts[bucket[result.result] || 'failed']++;
            if (result.result === 'rate_limited') limited = true;
            resolve();
        });
    });

    const worker = async () => {
        while (next < jobs.length && !limited) await runOne(jobs[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, jobs.length) }, worker));
    for (; next < jobs.length; next++) {
        const job = jobs[next];
        process.stdout.write(`${JSON.stringify({ dir: job.dir, result: 'rate_limited', pr: job.pr,
            reason: 'not started: another watch hit the GitHub rate limit' })}\n`);
        counts.rate_limited++;
    }
    const code = counts.shipped + counts.green === jobs.length ? 0
        : counts.failed + counts.blocked > 0 ? 1 : 4;
    throw new Finish({ result: 'summary', ...counts }, code);
}

// ---------- main ----------

async function main(argv) {
    const [cmd, ...rest] = argv;
    try {
        switch (cmd) {
            case undefined:
                throw new UsageError('expected a command: pr, status, watch or watch-all');
            case '-h': case '--help': case 'help':
                throw new Finish({ help: true }, 0);
            case 'pr': cmdPr(rest); break;
            case 'status': cmdStatus(rest); break;
            case 'watch': await cmdWatch(rest); break;
            case 'watch-all': await cmdWatchAll(rest); break;
            default:
                throw new UsageError(`unknown command: ${cmd}`);
        }
        throw new Fatal(`${cmd} ended without a result`);
    } catch (e) {
        if (e instanceof Finish) {
            if (e.result.help) {
                process.stdout.write(`${USAGE}\n`);
            } else {
                process.stdout.write(`${JSON.stringify(e.result)}\n`);
            }
            return e.code;
        }
        if (e instanceof UsageError) {
            process.stderr.write(`ship: ${e.message}\n${USAGE.split('\n\n')[1]}\nRun ship --help for details.\n`);
            process.stdout.write(`${JSON.stringify({ result: 'usage_error', reason: e.message })}\n`);
            return 2;
        }
        if (e instanceof RateLimited) {
            const t = activeReporter && activeReporter.t;
            if (activeReporter) activeReporter.step('timeout', `rate limited until ${e.reset}`, 'rate limited');
            else process.stderr.write(`ship: rate limited until ${e.reset}: ${e.message}\n`);
            process.stdout.write(`${JSON.stringify({
                result: 'rate_limited', ...(t ? { pr: t.pr, url: t.url } : {}),
                ...(activeMergeSha ? { merge_sha: activeMergeSha } : {}), reason: e.message, reset: e.reset,
                reset_estimated: e.estimated, secondary: e.secondary,
            })}\n`);
            return 4;
        }
        if (e instanceof Fatal) {
            process.stderr.write(`ship: ${e.message}\n`);
            process.stdout.write(`${JSON.stringify({ result: 'error', reason: e.message })}\n`);
            return 1;
        }
        throw e;
    }
}

process.exitCode = await main(process.argv.slice(2));
