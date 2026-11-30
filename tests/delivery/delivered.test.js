// Delivery (local only, not in CI): send events through the proxy, then read them back out of
// Mixpanel with the Export API. This proves that data lands in the right project in the right region.
//
//   npm run test:delivery                                   # a local proxy
//   DELIVERY_URL=https://express-proxy-lmozz6xkha-uc.a.run.app npm run test:delivery   # a deployed proxy
//
// Needs in .env: MIXPANEL_TOKEN (US project), MIXPANEL_EU_TOKEN (EU project), and a service account
// that can read both projects: MP_SERVICE_ACCOUNT, MP_SERVICE_SECRET. Export usually sees an event in 30-60 s.
const { startProxy, trackRecord, formBody } = require('../helpers');

const PROJECTS = {
	us: { id: process.env.MIXPANEL_PROJECT_ID || '3978471', token: process.env.MIXPANEL_TOKEN, exportHost: 'https://data.mixpanel.com' },
	eu: { id: process.env.MIXPANEL_EU_PROJECT_ID || '3561632', token: process.env.MIXPANEL_EU_TOKEN, exportHost: 'https://data-eu.mixpanel.com' }
};
const SA = process.env.MP_SERVICE_ACCOUNT;
const SECRET = process.env.MP_SERVICE_SECRET;
const EVENT = 'proxy delivery test';
const POLL_MS = 15000;
const DEADLINE_MS = 180000;

const missing = ['MIXPANEL_TOKEN', 'MIXPANEL_EU_TOKEN', 'MP_SERVICE_ACCOUNT', 'MP_SERVICE_SECRET'].filter(k => !process.env[k]);
if (missing.length) throw new Error(`delivery tests need these in .env: ${missing.join(', ')}`);

/** YYYY-MM-DD, offset by days from today (UTC). */
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// Every event in this run carries this id, so one export call per region finds all of them.
// The Export API allows 60 queries per hour: poll slowly, one call per region per round.
const BATCH = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const pollers = {};

/**
 * Resolve with the exported event once the event with this $insert_id shows up, or reject after the deadline.
 * The date range is yesterday to today (UTC). Export rejects a to_date after the project's today, and the
 * test projects use US time zones (behind UTC), so an event's project date is never after the UTC date.
 * @returns {Promise<object>}
 */
function waitForEvent(region, insertId) {
	pollers[region] ??= pollRegion(region);
	return pollers[region].then(found => {
		const hit = found.get(insertId);
		if (!hit) throw new Error(`event ${insertId} did not reach the ${region} project ${PROJECTS[region].id} in ${DEADLINE_MS / 1000}s (last export answer: ${found.last})`);
		return hit;
	});
}

/** Poll one region until every event sent to it is exported, or the deadline passes. */
async function pollRegion(region) {
	const p = PROJECTS[region];
	const expected = CASES.filter(c => c[1] === region).length;
	const params = new URLSearchParams({
		project_id: p.id,
		from_date: day(-1),
		to_date: day(0),
		event: JSON.stringify([EVENT]),
		where: `properties["batch"] == "${BATCH}"`
	});
	const auth = `Basic ${Buffer.from(`${SA}:${SECRET}`).toString('base64')}`;
	const found = new Map();
	let last = 'no export answer yet';
	const start = Date.now();
	while (Date.now() - start < DEADLINE_MS) {
		await new Promise(r => setTimeout(r, POLL_MS));
		const res = await fetch(`${p.exportHost}/api/2.0/export?${params}`, { headers: { Authorization: auth } });
		const text = await res.text();
		last = `${res.status} ${text.slice(0, 80)}`;
		if (res.status === 429) continue; // rate limited: wait for the next round
		if (!res.ok) throw new Error(`export ${region} failed: ${res.status} ${text.slice(0, 200)}`);
		for (const line of text.split('\n').filter(Boolean)) {
			const e = JSON.parse(line);
			found.set(e.properties.$insert_id, e);
		}
		if (found.size >= expected) break;
	}
	found.last = last;
	return found;
}

let proxy;
const baseUrl = () => (process.env.DELIVERY_URL || proxy.url).replace(/\/+$/, '');

beforeAll(async () => {
	if (!process.env.DELIVERY_URL) proxy = await startProxy();
});
afterAll(async () => { await proxy?.close(); });

// [route, region of the project, how the SDK sends it]
const CASES = [
	['/track', 'us', 'form'],
	['/us/track', 'us', 'beacon'],
	['/eu/track', 'eu', 'form'],
	['/eu/track', 'eu', 'json']
];

describe(`delivery through ${process.env.DELIVERY_URL || 'a local proxy'}`, () => {
	// Send everything first, then wait for all of it, so the suite takes one export delay, not four.
	const sent = [];

	beforeAll(async () => {
		for (const [route, region, encoding] of CASES) {
			const record = trackRecord(PROJECTS[region].token, EVENT);
			record.properties.route = route;
			record.properties.encoding = encoding;
			record.properties.batch = BATCH;
			const body = encoding === 'json' ? JSON.stringify([record]) : formBody(record);
			const contentType = { form: 'application/x-www-form-urlencoded', beacon: 'text/plain;charset=UTF-8', json: 'application/json' }[encoding];
			const res = await fetch(`${baseUrl()}${route}`, { method: 'POST', headers: { 'Content-Type': contentType }, body });
			const answer = await res.json();
			sent.push({ route, region, encoding, insertId: record.properties.$insert_id, status: res.status, answer });
		}
	}, 60000);

	test.each(CASES.map((c, i) => [...c, i]))('%s (%s project, %s) lands in Mixpanel', async (route, region, encoding, i) => {
		const s = sent[i];
		expect(s.status).toBe(200);
		expect(s.answer).toEqual({ error: null, status: 1 });
		const event = await waitForEvent(region, s.insertId);
		expect(event.event).toBe(EVENT);
		expect(event.properties.route).toBe(route);
		expect(event.properties.encoding).toBe(encoding);
	}, DEADLINE_MS + 20000);
});

describe('EU project: replay and flags reach api-eu', () => {
	const eu = () => `Basic ${Buffer.from(`${PROJECTS.eu.token}:`).toString('base64')}`;

	// api-eu knows the EU token (200); api.mixpanel.com does not (401). The status proves the route.
	test.each([['/eu', 200], ['/us', 401], ['', 401]])('GET %s/flags/ with the EU token -> %i', async (prefix, status) => {
		const context = encodeURIComponent(JSON.stringify({ distinct_id: 'proxy-test-user' }));
		const res = await fetch(`${baseUrl()}${prefix}/flags/?context=${context}`, { headers: { Authorization: eu() } });
		expect(res.status).toBe(status);
	}, 30000);

	test('POST /eu/record with the EU token -> 200 from api-eu', async () => {
		const now = Date.now();
		const res = await fetch(`${baseUrl()}/eu/record?format=body`, {
			method: 'POST',
			headers: { Authorization: eu(), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				distinct_id: 'proxy-test-user',
				events: [{ type: 4, data: { href: 'https://example.com/', width: 1280, height: 720 }, timestamp: now }],
				seq: 0, batch_start_time: now / 1000, replay_id: `proxytest${now.toString(36)}`,
				replay_length_ms: 1000, replay_start_time: now / 1000, $device_id: 'proxy-test-device'
			})
		});
		expect(res.status).toBe(200);
		expect(JSON.parse(await res.text())).toEqual({ code: 200, status: 'OK' });
	}, 30000);
});
