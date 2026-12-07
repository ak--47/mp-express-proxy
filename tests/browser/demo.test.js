// Browser (local only, not in CI): the real Mixpanel SDK in headless Chrome, loaded from the
// proxy, on demo/index.html. The demo calls mixpanel.init(""), so the proxy runs in
// forced-token mode with MIXPANEL_TOKEN. Needs Chrome for Puppeteer (npx puppeteer browsers install chrome).
// Puppeteer is ESM-only, so this suite loads it with import() (npm run test:browser sets --experimental-vm-modules).
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createApp } = require('../../server');
const { requireToken } = require('../helpers');

// demo/index.html hard-codes these ports
const PROXY_PORT = 8080;
const DEMO_PORT = 3000;
const PROXY = `http://localhost:${PROXY_PORT}`;
const DEMO = `http://localhost:${DEMO_PORT}`;
const TIMEOUT = 60_000;

const servers = [];
let browser;

function serve(handler, port) {
	return new Promise((resolve, reject) => {
		const s = http.createServer(handler);
		s.on('error', reject);
		s.listen(port, () => { servers.push(s); resolve(s); });
	});
}

beforeAll(async () => {
	await serve(createApp({ runtime: 'test', token: requireToken() }), PROXY_PORT);
	const demo = express();
	demo.use(express.static(path.join(__dirname, '../../demo')));
	await serve(demo, DEMO_PORT);
	const { default: puppeteer } = await import('puppeteer');
	browser = await puppeteer.launch({ headless: true });
}, TIMEOUT);

afterAll(async () => {
	await browser?.close();
	await Promise.all(servers.map(s => new Promise(r => { s.closeAllConnections(); s.close(r); })));
});

/** Open the demo and record every proxy response and every failed request. */
async function openDemo() {
	const page = await browser.newPage();
	const proxyResponses = [];
	const failed = [];
	page.on('response', res => {
		if (res.url().startsWith(PROXY)) proxyResponses.push(res);
	});
	page.on('requestfailed', req => failed.push(`${req.method()} ${req.url()}: ${req.failure()?.errorText}`));
	await page.goto(DEMO, { waitUntil: 'networkidle0' });
	await page.waitForFunction(() => {
		const { mixpanel } = /** @type {Window & { mixpanel?: { __loaded?: boolean } }} */ (window);
		return mixpanel && mixpanel.__loaded;
	}, { timeout: 20_000 });
	return { page, proxyResponses, failed };
}

/** Wait for a POST to `route` on the proxy and return its parsed JSON body. */
async function waitForPost(page, route) {
	const res = await page.waitForResponse(r => r.url().startsWith(`${PROXY}${route}`) && r.request().method() === 'POST', { timeout: 20_000 });
	expect(res.status()).toBe(200);
	return res.json();
}

test('page renders and the SDK loads from the proxy', async () => {
	const { page, proxyResponses, failed } = await openDemo();
	expect(await page.title()).toBe('mixpanel token hiding proxy');
	expect(await page.$eval('h1', h => h.textContent)).toBe("let's test our proxy in real-life!");
	const lib = proxyResponses.find(r => r.url().startsWith(`${PROXY}/lib.min.js`));
	expect(lib?.status()).toBe(200);
	expect(failed).toEqual([]);
	await page.close();
}, TIMEOUT);

test('a click is tracked through the proxy', async () => {
	const { page, failed } = await openDemo();
	const body = waitForPost(page, '/track');
	await page.click('#clickMe');
	const json = await body;
	expect(json).toMatchObject({ status: 1 });
	expect(failed).toEqual([]);
	await page.close();
}, TIMEOUT);

test('identify + profile set go through /engage', async () => {
	const { page, failed } = await openDemo();
	const body = waitForPost(page, '/engage');
	await page.click('#profileSet');
	await page.click('#identify');
	const json = await body;
	expect(json).toMatchObject({ status: 1 });
	expect(failed).toEqual([]);
	await page.close();
}, TIMEOUT);
