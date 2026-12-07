// The proxy contract against real Mixpanel. Shared by the live suite (local proxy) and the
// smoke suite (a deployed URL), so both check the same behavior.
const { requireToken, trackRecord, formBody } = require('./helpers');

const TIMEOUT = 30_000;

/**
 * @param {() => string} baseUrl returns the proxy base URL (read lazily, after beforeAll)
 */
function describeProxyContract(baseUrl) {
	const token = requireToken();
	const ok = { error: null, status: 1 };
	const basic = `Basic ${Buffer.from(`${token}:`).toString('base64')}`;

	describe('heartbeat', () => {
		test('GET /ping', async () => {
			const res = await fetch(`${baseUrl()}/ping`);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ status: 'OK', message: 'pong' });
		}, TIMEOUT);
	});

	describe('ingestion (Mixpanel accepts the data)', () => {
		test('POST /track, form body (SDK default)', async () => {
			const res = await fetch(`${baseUrl()}/track`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: formBody(trackRecord(token, 'proxy test: form'))
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);

		test('POST /track, sendBeacon (text/plain)', async () => {
			const res = await fetch(`${baseUrl()}/track`, {
				method: 'POST',
				headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
				body: formBody(trackRecord(token, 'proxy test: beacon'))
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);

		test('POST /track, JSON batch', async () => {
			const res = await fetch(`${baseUrl()}/track`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify([trackRecord(token, 'proxy test: json'), trackRecord(token, 'proxy test: json')])
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);

		test('POST /engage', async () => {
			const res = await fetch(`${baseUrl()}/engage`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: formBody({ $token: token, $distinct_id: 'proxy-test-user', $set: { last_proxy_test: new Date().toISOString() } })
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);

		test('POST /groups', async () => {
			const res = await fetch(`${baseUrl()}/groups`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: formBody({ $token: token, $group_key: 'company', $group_id: 'proxy-test-co', $set: { last_proxy_test: new Date().toISOString() } })
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);
	});

	describe('pass-through routes', () => {
		test('POST /record (session replay)', async () => {
			const now = Date.now();
			const id = `proxytest${now.toString(36)}`;
			const res = await fetch(`${baseUrl()}/record?format=body`, {
				method: 'POST',
				headers: { Authorization: basic, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					distinct_id: 'proxy-test-user',
					events: [{ type: 4, data: { href: 'https://example.com/', width: 1280, height: 720 }, timestamp: now }],
					seq: 0,
					batch_start_time: now / 1000,
					replay_id: id,
					replay_length_ms: 1000,
					replay_start_time: now / 1000,
					$device_id: 'proxy-test-device'
				})
			});
			expect(res.status).toBe(200);
			expect(JSON.parse(await res.text())).toEqual({ code: 200, status: 'OK' });
		}, TIMEOUT);

		test('GET /flags', async () => {
			const context = encodeURIComponent(JSON.stringify({ distinct_id: 'proxy-test-user', device_id: 'proxy-test-device' }));
			const res = await fetch(`${baseUrl()}/flags?context=${context}&token=${token}`, { headers: { Authorization: basic } });
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ code: 200, status: 'OK' });
		}, TIMEOUT);

		test.each(['/lib.min.js', '/lib.js', '/libs/mixpanel-2-latest.min.js'])('GET %s (SDK from the CDN)', async path => {
			const res = await fetch(`${baseUrl()}${path}`);
			expect(res.status).toBe(200);
			expect(res.headers.get('content-type')).toMatch(/javascript/);
			const text = await res.text();
			expect(text.length).toBeGreaterThan(10_000);
			expect(text).toMatch(/mixpanel/i);
		}, TIMEOUT);

		test('GET /libs/<bad path> -> 400', async () => {
			const res = await fetch(`${baseUrl()}/libs/%2e%2e%2f%2e%2e%2fetc/passwd`);
			expect(res.status).toBe(400);
		}, TIMEOUT);
	});

	describe('region routing (/us, /eu, /in prefixes)', () => {
		test.each([['us', 'api.mixpanel.com'], ['eu', 'api-eu.mixpanel.com'], ['in', 'api-in.mixpanel.com']])('GET /%s/ping -> %s', async (region, upstream) => {
			const res = await fetch(`${baseUrl()}/${region}/ping`);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ status: 'OK', region, upstream });
		}, TIMEOUT);

		test('POST /us/track (the test project is US)', async () => {
			const res = await fetch(`${baseUrl()}/us/track`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: formBody(trackRecord(token, 'proxy test: /us prefix'))
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(ok);
		}, TIMEOUT);

		// The token belongs to a US project: api.mixpanel.com knows it (200), api-eu and api-in do not (401).
		// So the status code proves which host the proxy reached, with no data written anywhere.
		test.each([['us', 200], ['eu', 401], ['in', 401]])('GET /%s/flags/ reaches that region (%i)', async (region, status) => {
			const context = encodeURIComponent(JSON.stringify({ distinct_id: 'proxy-test-user' }));
			const res = await fetch(`${baseUrl()}/${region}/flags/?context=${context}`, { headers: { Authorization: basic } });
			expect(res.status).toBe(status);
		}, TIMEOUT);
	});

	describe('CORS', () => {
		test('preflight from any origin -> 204 with the origin reflected', async () => {
			const res = await fetch(`${baseUrl()}/track`, {
				method: 'OPTIONS',
				headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
			});
			expect(res.status).toBe(204);
			expect(res.headers.get('access-control-allow-origin')).toBe('https://example.com');
			expect(res.headers.get('access-control-allow-credentials')).toBe('true');
		}, TIMEOUT);
	});
}

module.exports = { describeProxyContract, TIMEOUT };
