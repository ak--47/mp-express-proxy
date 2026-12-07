// Delivery (local only, not in CI): send events through the proxy, then read them back out of
// Mixpanel with the Query API (segmentation by $insert_id). This proves that data lands in the right project in the right region.
//
//   npm run test:delivery                                   # a local proxy
//   DELIVERY_URL=https://express-proxy-lmozz6xkha-uc.a.run.app npm run test:delivery   # a deployed proxy
//
// Needs in .env: MIXPANEL_TOKEN (US project), MIXPANEL_EU_TOKEN (EU project), and a service account
// that can read both projects: MP_SERVICE_ACCOUNT, MP_SERVICE_SECRET. The Query API usually sees an event in 10-60 s.
const { startProxy, trackRecord, formBody } = require('../helpers');

const PROJECTS = {
	us: { id: process.env.MIXPANEL_PROJECT_ID || '3978471', token: process.env.MIXPANEL_TOKEN, queryHost: 'https://mixpanel.com' },
	eu: { id: process.env.MIXPANEL_EU_PROJECT_ID || '3561632', token: process.env.MIXPANEL_EU_TOKEN, queryHost: 'https://eu.mixpanel.com' }
};
const SA = process.env.MP_SERVICE_ACCOUNT;
const SECRET = process.env.MP_SERVICE_SECRET;
const EVENT = 'proxy delivery test';
const POLL_MS = 10_000;
const DEADLINE_MS = 180_000;

const missing = ['MIXPANEL_TOKEN', 'MIXPANEL_EU_TOKEN', 'MP_SERVICE_ACCOUNT', 'MP_SERVICE_SECRET'].filter(k => !process.env[k]);
if (missing.length) throw new Error(`delivery tests need these in .env: ${missing.join(', ')}`);

/** YYYY-MM-DD, offset by days from today (UTC). */
const day = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

// The Query API allows 60 queries per hour per project: poll slowly, one call per region per round.
// (The Export API has the same limit and ran out first in practice, so this suite uses segmentation.)
const pollers = {};

/**
 * Resolve once the event with this $insert_id is counted in its project, or reject after the deadline.
 * $insert_id is unique per sent event, so a count under it proves that exact event landed.
 */
function waitForEvent(region, insertId) {
	pollers[region] ??= pollRegion(region);
	return pollers[region].then(found => {
		if (!found.ids.has(insertId)) throw new Error(`event ${insertId} did not reach the ${region} project ${PROJECTS[region].id} in ${DEADLINE_MS / 1000}s (last query answer: ${found.last})`);
	});
}

/** Poll one region until every event sent to it is counted, or the deadline passes. */
async function pollRegion(region) {
	const p = PROJECTS[region];
	const wanted = sent.filter(s => s.region === region).map(s => s.insertId);
	// Today and yesterday (UTC): the test projects use US time zones, behind UTC, and a to_date after
	// the project's today is rejected.
	const params = new URLSearchParams({
		project_id: p.id,
		event: EVENT,
		from_date: day(-1),
		to_date: day(0),
		unit: 'day',
		on: 'properties["$insert_id"]',
		limit: '10000'
	});
	const auth = `Basic ${Buffer.from(`${SA}:${SECRET}`).toString('base64')}`;
	const ids = new Set();
	let last = 'no query answer yet';
	const start = Date.now();
	while (Date.now() - start < DEADLINE_MS) {
		await new Promise(r => { setTimeout(r, POLL_MS); });
		const res = await fetch(`${p.queryHost}/api/query/segmentation?${params}`, { headers: { Authorization: auth } });
		const text = await res.text();
		last = `${res.status} ${text.slice(0, 80)}`;
		if (res.status === 429) continue; // rate limited: wait for the next round
		if (!res.ok) throw new Error(`query ${region} failed: ${last}`);
		for (const id of Object.keys(JSON.parse(text).data.values)) ids.add(id);
		if (wanted.every(id => ids.has(id))) break;
	}
	return { ids, last };
}

let proxy;
const baseUrl = () => (process.env.DELIVERY_URL || proxy.url).replace(/\/+$/, '');

beforeAll(async () => {
	if (!process.env.DELIVERY_URL) proxy = await startProxy();
});
afterAll(async () => { await proxy?.close(); });

/** What the suite sent: { route, region, encoding, insertId, status, answer } */
const sent = [];

// [route, region of the project, how the SDK sends it]
const CASES = [
	['/track', 'us', 'form'],
	['/us/track', 'us', 'beacon'],
	['/eu/track', 'eu', 'form'],
	['/eu/track', 'eu', 'json']
];

describe(`delivery through ${process.env.DELIVERY_URL || 'a local proxy'}`, () => {
	// Send everything first, then wait for all of it, so the suite takes one query delay, not four.

	beforeAll(async () => {
		for (const [route, region, encoding] of CASES) {
			const record = trackRecord(PROJECTS[region].token, EVENT);
			record.properties.route = route;
			record.properties.encoding = encoding;
			const body = encoding === 'json' ? JSON.stringify([record]) : formBody(record);
			const contentType = { form: 'application/x-www-form-urlencoded', beacon: 'text/plain;charset=UTF-8', json: 'application/json' }[encoding];
			const res = await fetch(`${baseUrl()}${route}`, { method: 'POST', headers: { 'Content-Type': contentType }, body });
			const answer = await res.json();
			sent.push({ route, region, encoding, insertId: record.properties.$insert_id, status: res.status, answer });
		}
	}, 60_000);

	test.each(CASES.map((c, i) => {
		/** @type {[string, string, string, number]} */
		const row = [c[0], c[1], c[2], i];
		return row;
	}))('%s (%s project, %s) lands in Mixpanel', async (route, region, encoding, i) => {
		const s = sent[i];
		expect(s.status).toBe(200);
		expect(s.answer).toEqual({ error: null, status: 1 });
		await waitForEvent(region, s.insertId);
	}, DEADLINE_MS + 20_000);
});

describe('EU project: replay and flags reach api-eu', () => {
	const eu = () => `Basic ${Buffer.from(`${PROJECTS.eu.token}:`).toString('base64')}`;

	// api-eu knows the EU token (200); api.mixpanel.com does not (401). The status proves the route.
	test.each([['/eu', 200], ['/us', 401], ['', 401]])('GET %s/flags/ with the EU token -> %i', async (prefix, status) => {
		const context = encodeURIComponent(JSON.stringify({ distinct_id: 'proxy-test-user' }));
		const res = await fetch(`${baseUrl()}${prefix}/flags/?context=${context}`, { headers: { Authorization: eu() } });
		expect(res.status).toBe(status);
	}, 30_000);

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
	}, 30_000);
});
