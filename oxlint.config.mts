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
		'unicorn/prefer-at': 'off',
		'curly': 'off',
		'no-console': 'off',
		'quality/no-array-filter-map': 'off',
		'quality/no-conditional-empty-object-spread': 'off',
		'typescript/no-require-imports': 'off',
		'unicorn/catch-error-name': 'off',
		'unicorn/consistent-function-scoping': 'off',
		'unicorn/no-useless-spread': 'off',
		'unicorn/numeric-separators-style': 'off',
		'unicorn/prefer-string-raw': 'off',
		'unicorn/prefer-string-replace-all': 'off',
		'unicorn/prefer-string-slice': 'off',
	},
	overrides: [
		{
			files: ['tests/**'],
			env: { jest: true },
		},
	],
});
