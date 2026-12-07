import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	// archive/ holds code for retired hosts and stays out of every change (AGENTS.md); demo/ is a static page.
	ignorePatterns: [...cloudflare.ignorePatterns, 'archive/**', 'demo/**'],
	options: { typeAware: true, typeCheck: true },
	rules: {
		// The code base uses one-line `if (x) return y;` throughout; braces are required only when the body spans lines.
		curly: ['error', 'multi-line'],
		// Kept off: the 3 chains run over arrays of a few items; filter().map() reads clearer than iterator helpers or a reducer.
		'quality/no-array-filter-map': 'off',
		// Temporarily off for the migration baseline; each rule is evaluated in its own commit.
		'no-console': 'off',
		'typescript/no-require-imports': 'off',
	},
	overrides: [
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
