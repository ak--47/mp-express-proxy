import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	// archive/ holds code for retired hosts and stays out of every change (AGENTS.md); demo/ is a static page.
	// scripts/check-memory-cap.mjs is copied unchanged from the setup-planning skill, so it is not edited to fit these rules.
	ignorePatterns: [...cloudflare.ignorePatterns, 'archive/**', 'demo/**', 'scripts/check-memory-cap.mjs'],
	options: { typeAware: true, typeCheck: true },
	rules: {
		// The code base uses one-line `if (x) return y;` throughout; braces are required only when the body spans lines.
		curly: ['error', 'multi-line'],
		// Kept off: the 3 chains run over arrays of a few items; filter().map() reads clearer than iterator helpers or a reducer.
		'quality/no-array-filter-map': 'off',
		// Kept off: the project is CommonJS (no "type": "module"; jest runs CJS). require() is the module system, not a smell.
		'typescript/no-require-imports': 'off',
	},
	overrides: [
		{
			// The proxy logs to stdout/stderr on purpose: Cloud Run turns those lines (often structured JSON) into log entries.
			files: ['server.js', 'components/**'],
			rules: { 'no-console': 'off' },
		},
		{
			files: ['tests/**'],
			env: { jest: true },
			rules: {
				// Test helpers sit beside the describe/test that uses them; hoisting them only hurts readability.
				'unicorn/consistent-function-scoping': 'off',
			},
		},
	],
});
