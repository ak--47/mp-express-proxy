// Route behavior with no network: the Mixpanel API hosts are a local fake (apiHosts), and no test here touches a CDN.
const express = require('express');
const { startProxy, listen, trackRecord, formBody } = require('../helpers');

/**
 * One fake server for all three Mixpanel API hosts: host <region> is <fake>/<region>-host,
 * so each request records which region it reached.
 */
async function startFakeMixpanel() {
	const received = [];
	const app = express();
	app.use(express.json({ limit: '10mb' }));
	app.post('/:host/:type', (req, res) => {
		received.push({ host: req.params.host, type: req.params.type, query: req.query, body: req.body, auth: req.headers.authorization });
		res.json({ status: 1, error: null });
	});
	// pass-through routes: echo what arrived
	app.all(['/:host/record', '/:host/flags', '/:host/flags/'], (req, res) => {
		received.push({ host: req.params.host, type: req.path.split('/')[2], method: req.method, query: req.query, auth: req.headers.authorization });
		res.json({ code: 200, status: 'OK' });
	});
	const server = await listen(app);
	const hosts = { us: `${server.url}/us-host`, eu: `${server.url}/eu-host`, in: `${server.url}/in-host` };
	return { ...server, received, hosts };
}

let fake, proxy, forced;

beforeAll(async () => {
	fake = await startFakeMixpanel();
	proxy = await startProxy({ apiHosts: fake.hosts });
	forced = await startProxy({ apiHosts: fake.hosts, token: 'forced-token-0000' });
});

afterAll(async () => {
	await Promise.all([fake.close(), proxy.close(), forced.close()]);
});

beforeEach(() => { fake.received.length = 0; });

describe('health', () => {
	test.each(['GET', 'POST', 'PUT'])('%s /ping', async method => {
		const res = await fetch(`${proxy.url}/ping`, { method });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({ status: 'OK', message: 'pong', version: require('../../package.json').version, commit: 'local' });
	});

	test('GET /', async () => {
		const res = await fetch(`${proxy.url}/`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 'OK' });
	});

	test.each(['GET', 'POST'])('%s /decide is deprecated (299)', async method => {
		const res = await fetch(`${proxy.url}/decide`, { method });
		expect(res.status).toBe(299);
		expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
		expect((await res.json()).error).toBe('the /decide endpoint is deprecated');
	});
});

describe('forwarding to /track, /engage, /groups', () => {
	test('form body (base64) is decoded and forwarded with verbose=1', async () => {
		const record = trackRecord('client-token');
		const res = await fetch(`${proxy.url}/track`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: formBody(record)
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 1, error: null });
		expect(fake.received).toHaveLength(1);
		expect(fake.received[0].type).toBe('track');
		expect(fake.received[0].query.verbose).toBe('1');
		expect(fake.received[0].body).toEqual([record]);
	});

	test('JSON body is forwarded as an array', async () => {
		const record = trackRecord('client-token');
		await fetch(`${proxy.url}/track`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify([record, record])
		});
		expect(fake.received[0].body).toEqual([record, record]);
	});

	test('without forced-token mode, the client token passes through', async () => {
		await fetch(`${proxy.url}/engage`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ $token: 'client-token', $distinct_id: 'u1', $set: { a: 1 } })
		});
		expect(fake.received[0].type).toBe('engage');
		expect(fake.received[0].body[0].$token).toBe('client-token');
	});

	test('forced-token mode overwrites the token on track, engage and groups', async () => {
		const post = (type, body) => fetch(`${forced.url}/${type}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
		});
		await post('track', trackRecord(''));
		await post('engage', { $token: '', $distinct_id: 'u1', $set: { a: 1 } });
		await post('groups', { $token: '', $group_key: 'company', $group_id: 'c1', $set: { a: 1 } });
		const byType = Object.fromEntries(fake.received.map(r => [r.type, r.body[0]]));
		expect(byType.track.properties.token).toBe('forced-token-0000');
		expect(byType.engage.$token).toBe('forced-token-0000');
		expect(byType.groups.$token).toBe('forced-token-0000');
	});

	test('?ip=1 adds the client IP from x-forwarded-for', async () => {
		await fetch(`${proxy.url}/track?ip=1`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
			body: JSON.stringify(trackRecord('client-token'))
		});
		expect(fake.received[0].body[0].properties.ip).toBe('203.0.113.7');
	});

	test('an upstream failure returns 500, not a crash', async () => {
		const dead = await startProxy({ apiHosts: { us: 'http://127.0.0.1:1' } });
		const err = jest.spyOn(console, 'error').mockImplementation(() => { });
		try {
			const res = await fetch(`${dead.url}/track`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trackRecord('t'))
			});
			expect(res.status).toBe(500);
			expect(await res.text()).toBe('An error occurred calling /track');
		} finally {
			err.mockRestore();
			await dead.close();
		}
	}, 20_000);

	test('a handler error (?ip=1 on a record with no properties) returns 500, not an unhandled rejection', async () => {
		const err = jest.spyOn(console, 'error').mockImplementation(() => { });
		try {
			const res = await fetch(`${proxy.url}/track?ip=1`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'no properties' })
			});
			expect(res.status).toBe(500);
			expect(fake.received).toHaveLength(0);
		} finally {
			err.mockRestore();
		}
	});
});

describe('upstream retry (/track, /engage, /groups)', () => {
	const HTML_502 = '\n<html><head><title>502 Server Error</title></head></html>';

	/**
	 * A fake upstream that answers with the next step in `script`, then the last step forever.
	 * A step is a status code (with the HTML page for 5xx, JSON otherwise) or 'hang' (never answers).
	 * @param {(number|'hang')[]} script
	 */
	async function startFlaky(script) {
		let hits = 0;
		const server = await listen((req, res) => {
			const step = script[Math.min(hits, script.length - 1)];
			hits++;
			req.resume();
			if (step === 'hang') return;
			if (step >= 500) { res.writeHead(step, { 'Content-Type': 'text/html' }); return res.end(HTML_502); }
			res.writeHead(step, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(step === 200 ? { status: 1, error: null } : { status: 0, error: 'bad request' }));
		});
		return { ...server, hits: () => hits };
	}

	/** @param {(number|'hang')[]} script */
	async function run(script) {
		const upstream = await startFlaky(script);
		const p = await startProxy({ apiHosts: { us: upstream.url }, upstreamRetryDelayMs: 1, upstreamTimeoutMs: 300 });
		const err = jest.spyOn(console, 'error').mockImplementation(() => { });
		try {
			const res = await fetch(`${p.url}/track`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trackRecord('t'))
			});
			return { status: res.status, body: await res.text(), hits: upstream.hits(), logged: err.mock.calls.map(c => String(c[0])).join('\n') };
		} finally {
			err.mockRestore();
			await Promise.all([p.close(), upstream.close()]);
		}
	}

	test('a 502 HTML page is retried, and the batch lands on a later attempt', async () => {
		const r = await run([502, 503, 200]);
		expect(r.status).toBe(200);
		expect(JSON.parse(r.body)).toEqual({ status: 1, error: null });
		expect(r.hits).toBe(3);
	});

	test('a hung attempt times out and is retried', async () => {
		const r = await run(['hang', 200]);
		expect(r.status).toBe(200);
		expect(r.hits).toBe(2);
	});

	test('after 3 failed attempts: 500, and the log names the upstream status (not a JSON parse error)', async () => {
		const r = await run([504]);
		expect(r.status).toBe(500);
		expect(r.body).toBe('An error occurred calling /track');
		expect(r.hits).toBe(3);
		expect(r.logged).toContain('upstream answered 504');
		expect(r.logged).not.toContain('<html>');
	});

	test('a 400 JSON answer is not retried and passes through as before', async () => {
		const r = await run([400]);
		expect(r.status).toBe(200);
		expect(JSON.parse(r.body)).toEqual({ status: 0, error: 'bad request' });
		expect(r.hits).toBe(1);
	});
});

describe('region routing (plans/completed/2026-11-30-region-routing.md)', () => {
	let log;
	beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => { }); });
	afterEach(() => log.mockRestore());

	const postTrack = (url, path) => fetch(`${url}${path}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trackRecord('client-token'))
	});

	test.each([['/us', 'us-host'], ['/eu', 'eu-host'], ['/in', 'in-host'], ['', 'us-host']])('POST %s/track -> %s', async (prefix, host) => {
		const res = await postTrack(proxy.url, `${prefix}/track`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 1, error: null });
		expect(fake.received).toHaveLength(1);
		expect(fake.received[0]).toMatchObject({ host, type: 'track' });
	});

	test.each(['engage', 'groups'])('POST /eu/%s -> eu', async type => {
		await fetch(`${proxy.url}/eu/${type}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ $token: 't', $distinct_id: 'u' })
		});
		expect(fake.received[0]).toMatchObject({ host: 'eu-host', type });
	});

	test('POST /eu/record keeps the query string and the Authorization header, prefix stripped', async () => {
		const res = await fetch(`${proxy.url}/eu/record?format=body&x=1`, {
			method: 'POST', headers: { Authorization: 'Basic abc', 'Content-Type': 'application/json' }, body: '{"seq":0}'
		});
		expect(res.status).toBe(200);
		expect(fake.received[0]).toMatchObject({ host: 'eu-host', type: 'record', query: { format: 'body', x: '1' }, auth: 'Basic abc' });
	});

	test('GET /in/flags/ (the SDK path, trailing slash) -> in', async () => {
		const res = await fetch(`${proxy.url}/in/flags/?context=%7B%7D`, { headers: { Authorization: 'Basic abc' } });
		expect(res.status).toBe(200);
		expect(fake.received[0]).toMatchObject({ host: 'in-host', type: 'flags', method: 'GET', query: { context: '{}' } });
	});

	test('unprefixed /record and /flags use the default region', async () => {
		await fetch(`${proxy.url}/record`, { method: 'POST', body: '{}' });
		await fetch(`${proxy.url}/flags`);
		expect(fake.received.map(r => `${r.host} ${r.type}`)).toEqual(['us-host record', 'us-host flags']);
	});

	test('REGION=EU makes unprefixed routes go to eu; /us still pins us', async () => {
		const eu = await startProxy({ apiHosts: fake.hosts, region: 'EU' });
		try {
			await postTrack(eu.url, '/track');
			await postTrack(eu.url, '/us/track');
			expect(fake.received.map(r => r.host)).toEqual(['eu-host', 'us-host']);
		} finally { await eu.close(); }
	});

	test('an unknown REGION falls back to us', async () => {
		const xx = await startProxy({ apiHosts: fake.hosts, region: 'mars' });
		try {
			await postTrack(xx.url, '/track');
			expect(fake.received[0].host).toBe('us-host');
		} finally { await xx.close(); }
	});

	test.each(['/xx/track', '/EU/track', '/eu/eu/track'])('%s forwards nowhere (404)', async path => {
		const res = await postTrack(proxy.url, path);
		expect(res.status).toBe(404);
		expect(fake.received).toHaveLength(0);
	});

	test('/eu/ping reports the region and upstream host; /ping does not', async () => {
		const res = await fetch(`${proxy.url}/eu/ping`);
		expect(await res.json()).toMatchObject({ status: 'OK', message: 'pong', region: 'eu', upstream: new URL(fake.hosts.eu).host });
		const plain = await (await fetch(`${proxy.url}/ping`)).json();
		expect(plain).not.toHaveProperty('region');
	});

	test('a prefixed request logs its resolved region (route only, no query)', async () => {
		await fetch(`${proxy.url}/eu/record?secret=1`, { method: 'POST', body: '{}' });
		const lines = log.mock.calls.map(c => c[0]).filter(l => String(l).includes('[region]'));
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0])).toEqual({ severity: 'INFO', message: `[region] eu POST /record -> ${new URL(fake.hosts.eu).host}` });
	});

	test('preflight on a prefixed route gets CORS', async () => {
		const res = await fetch(`${proxy.url}/eu/track`, {
			method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST' }
		});
		expect(res.status).toBe(204);
		expect(res.headers.get('access-control-allow-origin')).toBe('https://example.com');
	});

	test('the SDK files have no region prefix', async () => {
		const res = await fetch(`${proxy.url}/eu/lib.min.js`);
		expect(res.status).toBe(404);
	});
});

describe('client errors are 4xx, never 500', () => {
	let warn;
	beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => { }); });
	afterEach(() => warn.mockRestore());

	test('Content-Encoding: br -> 415', async () => {
		const res = await fetch(`${proxy.url}/track`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'br' },
			body: 'x'
		});
		expect(res.status).toBe(415);
		expect(fake.received).toHaveLength(0);
	});

	test('malformed JSON -> 400', async () => {
		const res = await fetch(`${proxy.url}/track`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"event":'
		});
		expect(res.status).toBe(400);
	});

	test('a bad /libs path -> 400 before any upstream call', async () => {
		const res = await fetch(`${proxy.url}/libs/%2e%2e%2f%2e%2e%2fetc/passwd`);
		expect(res.status).toBe(400);
		expect(await res.text()).toBe('invalid lib path');
	});
});

describe('CORS', () => {
	test('reflects any Origin with credentials', async () => {
		const res = await fetch(`${proxy.url}/ping`, { headers: { Origin: 'https://example.com' } });
		expect(res.headers.get('access-control-allow-origin')).toBe('https://example.com');
		expect(res.headers.get('access-control-allow-credentials')).toBe('true');
		expect(res.headers.get('vary')).toMatch(/Origin/);
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
	});

	test('preflight echoes the requested method and headers with 204', async () => {
		const res = await fetch(`${proxy.url}/track`, {
			method: 'OPTIONS',
			headers: {
				Origin: 'https://example.com',
				'Access-Control-Request-Method': 'POST',
				'Access-Control-Request-Headers': 'content-type'
			}
		});
		expect(res.status).toBe(204);
		expect(res.headers.get('access-control-allow-methods')).toBe('POST,OPTIONS');
		expect(res.headers.get('access-control-allow-headers')).toBe('content-type');
	});
});
