// A push that changes only docs starts no deploy: scripts/deploy-needed.sh decides, and .github/workflows/ci.yml obeys it.
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const script = path.join(root, 'scripts', 'deploy-needed.sh');
/** @param {string} file */
const read = file => readFileSync(path.join(root, file), 'utf8');

/** @type {string} */
let repo;
let edits = 0;

/** @param {string[]} args */
const git = (...args) =>
	execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();

/** @param {string} file */
const edit = file => {
	mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
	edits += 1;
	writeFileSync(path.join(repo, file), `edit ${edits}\n`);
};

const commit = () => {
	git('add', '-A', '-f');
	git('commit', '-q', '--allow-empty', '-m', 'test');
	return git('rev-parse', 'HEAD');
};

/**
 * @param {string} before
 * @param {string} after
 */
const decide = (before, after) => {
	const { status, stdout } = spawnSync(script, [before, after], { cwd: repo, encoding: 'utf8' });
	return { status, stdout: stdout.trim() };
};

/** @param {string[]} files */
const push = (...files) => {
	const before = git('rev-parse', 'HEAD');
	files.forEach(edit);
	return decide(before, commit()).stdout;
};

beforeAll(() => {
	repo = mkdtempSync(path.join(tmpdir(), 'deploy-needed-'));
	git('init', '-q');
	edit('server.js');
	commit();
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const docs = [
	'README.md',
	'MEMORY.md',
	'TODO.md',
	'docs/a/b.md',
	'plans/active/x.md',
	'memory-archive/2026-12.md',
	'.claude/settings.json',
	'.claude/skills/deploy/SKILL.md',
	'.agents/x.md',
	'.ak-repo-setup.json',
];

test.each(docs)('%s alone starts no deploy', file => {
	expect(push(file)).toBe('deploy=false');
});

test('all the docs in one push start no deploy', () => {
	expect(push(...docs)).toBe('deploy=false');
});

// What reaches the image: the "!" lines of .dockerignore, an allowlist.
const allowed = read('.dockerignore').split('\n').filter(line => line.startsWith('!')).map(line => line.slice(1));
const inImage = execFileSync('git', ['ls-files', '--', ...allowed], { cwd: root, encoding: 'utf8' }).trim().split('\n');

test('.dockerignore leaves out everything, then allows the source', () => {
	expect(read('.dockerignore').split('\n')[0]).toBe('*');
	expect(inImage).toEqual(expect.arrayContaining(['server.js', 'package.json', 'components/parser.js']));
});

test.each([...inImage, 'components/notes.md', 'Dockerfile', '.dockerignore', 'cloudbuild.yaml', '.github/workflows/ci.yml', 'scripts/deploy.sh'])('%s deploys', file => {
	expect(push(file)).toBe('deploy=true');
});

test('docs and source in one push deploy', () => {
	expect(push('README.md', 'server.js')).toBe('deploy=true');
});

test('a source file moved into docs/ deploys', () => {
	const before = git('rev-parse', 'HEAD');
	mkdirSync(path.join(repo, 'docs'), { recursive: true });
	renameSync(path.join(repo, 'server.js'), path.join(repo, 'docs', 'server.js'));
	expect(decide(before, commit()).stdout).toBe('deploy=true');
});

test('a push with no earlier commit, or no changed file, deploys', () => {
	const head = git('rev-parse', 'HEAD');
	expect(decide('0'.repeat(40), head).stdout).toBe('deploy=true');
	expect(decide(head, head).stdout).toBe('deploy=true');
});

test('a failed diff fails the script, and never answers', () => {
	const result = decide(git('rev-parse', 'HEAD'), 'f'.repeat(40));
	expect(result.status).not.toBe(0);
	expect(result.stdout).toBe('');
});

test('ci.yml asks the script, and the deploy job obeys', () => {
	const workflow = read('.github/workflows/ci.yml');
	expect(workflow).toContain('./scripts/deploy-needed.sh "$BEFORE" "$GITHUB_SHA" >> "$GITHUB_OUTPUT"');
	const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'), workflow.indexOf('\n  notify-failure:\n'));
	expect(deploy).toContain('needs: [changes, unit, live, docker]');
	expect(deploy).toMatch(/\n {4}if: .*needs\.changes\.outputs\.deploy == 'true'/);
});

test('.gcloudignore keeps the docs out of the upload', () => {
	const lines = read('.gcloudignore').split('\n');
	expect(lines).toEqual(expect.arrayContaining(['/*.md', '/docs/', 'plans', 'memory-archive', '.claude', '.agents', '.ak-repo-setup.json']));
});
