// Live: a local proxy (in-process) against real Mixpanel and the real CDN.
// Sends test data to the project behind MIXPANEL_TOKEN (.env locally, a GitHub secret in CI).
const { startProxy, requireToken, trackRecord } = require('../helpers');
const { describeProxyContract, TIMEOUT } = require('../contract');

let proxy;
beforeAll(async () => { proxy = await startProxy(); });
afterAll(async () => { await proxy.close(); });

describe('live: client-token mode (as deployed)', () => {
	describeProxyContract(() => proxy.url);
});

describe('live: forced-token mode', () => {
	let forced;
	beforeAll(async () => { forced = await startProxy({ token: requireToken() }); });
	afterAll(async () => { await forced.close(); });

	test('a client with an empty token still lands in the project', async () => {
		const res = await fetch(`${forced.url}/track`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(trackRecord('', 'proxy test: forced token'))
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ error: null, status: 1 });
	}, TIMEOUT);
});
