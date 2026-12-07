import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	// archive/ holds code for retired hosts and stays out of every change (AGENTS.md); demo/ is a static page.
	ignorePatterns: [...cloudflare.ignorePatterns, 'archive/**', 'demo/**'],
	options: { typeAware: true, typeCheck: true },
	// Temporarily off for the migration baseline; each rule is evaluated in its own commit.
	rules: {
		// Kept off: the 3 chains run over arrays of a few items; filter().map() reads clearer than iterator helpers or a reducer.
		'quality/no-array-filter-map': 'off',
		'curly': 'off',
		'no-console': 'off',
		'quality/no-conditional-empty-object-spread': 'off',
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
