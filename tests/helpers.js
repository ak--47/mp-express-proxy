// Shared test helpers. No globals, no child processes: each suite starts its own server on a free port.
require('dotenv').config();
const http = require('http');
const { createApp } = require('../server');

/**
 * Start the proxy in-process on a random free port.
 * @param {Parameters<typeof createApp>[0]} [opts]
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
function startProxy(opts = {}) {
	return listen(createApp({ runtime: 'test', ...opts }));
}

/**
 * Listen on a random port and return the base URL and a close function.
 * @param {import('http').RequestListener | import('express').Express} handler
 */
function listen(handler) {
	return new Promise((resolve, reject) => {
		const server = http.createServer(handler);
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (typeof address !== 'object' || address === null) return reject(new Error(`expected a TCP address, got ${address}`));
			const { port } = address;
			resolve({
				url: `http://127.0.0.1:${port}`,
				close: () => /** @type {Promise<void>} */ (new Promise(res => { server.closeAllConnections(); server.close(() => res()); }))
			});
		});
	});
}

/**
 * The project token for live and smoke tests. Throws (never skips) when unset, so a missing
 * secret fails the run instead of passing it with zero coverage.
 */
function requireToken() {
	const token = process.env.MIXPANEL_TOKEN;
	if (!token) throw new Error('MIXPANEL_TOKEN is not set. Live and smoke tests need it (local: .env, CI: GitHub secret).');
	return token;
}

/** A realistic SDK track record. `token` is what the client sends. */
function trackRecord(token, event = 'proxy test') {
	return {
		event,
		properties: {
			token,
			distinct_id: 'proxy-test-user',
			$device_id: 'proxy-test-device',
			$insert_id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
			time: Date.now(),
			mp_lib: 'web',
			$lib_version: '2.60.0',
			source: process.env.GITHUB_ACTIONS ? 'github-actions' : 'local',
			run_id: process.env.GITHUB_RUN_ID || 'local'
		}
	};
}

/** The SDK's form encoding: data=<urlencoded base64 JSON>. */
function formBody(payload) {
	return `data=${encodeURIComponent(Buffer.from(JSON.stringify(payload)).toString('base64'))}`;
}

module.exports = { startProxy, listen, requireToken, trackRecord, formBody };
