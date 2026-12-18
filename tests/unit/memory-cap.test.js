// MEMORY.md word cap (see the Memory section of AGENTS.md): scripts/check-memory-cap.mjs exits 1 when a file is over.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('every MEMORY.md is under its word cap', () => {
	const root = path.join(__dirname, '..', '..');
	const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-memory-cap.mjs'), root], { encoding: 'utf8' });
	expect(result.stdout + result.stderr).toBe('');
	expect(result.status).toBe(0);
});
