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
		'curly': 'off',
		'eqeqeq': 'off',
		'no-console': 'off',
		'no-promise-executor-return': 'off',
		'no-unused-vars': 'off',
		'preserve-caught-error': 'off',
		'quality/no-array-filter-map': 'off',
		'quality/no-conditional-empty-object-spread': 'off',
		'typescript/no-floating-promises': 'off',
		'typescript/no-misused-promises': 'off',
		'typescript/no-require-imports': 'off',
		'typescript/no-unnecessary-type-assertion': 'off',
		'typescript/no-unsafe-type-assertion': 'off',
		'unicorn/catch-error-name': 'off',
		'unicorn/consistent-function-scoping': 'off',
		'unicorn/no-useless-spread': 'off',
		'unicorn/numeric-separators-style': 'off',
		'unicorn/prefer-at': 'off',
		'unicorn/prefer-node-protocol': 'off',
		'unicorn/prefer-optional-catch-binding': 'off',
		'unicorn/prefer-set-has': 'off',
		'unicorn/prefer-string-raw': 'off',
		'unicorn/prefer-string-replace-all': 'off',
		'unicorn/prefer-string-slice': 'off',
		'unicorn/text-encoding-identifier-case': 'off',
	},
	overrides: [
		{
			files: ['tests/**'],
			env: { jest: true },
		},
	],
});
