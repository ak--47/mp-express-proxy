// A row-level Mixpanel proxy server which receives data from Mixpanel's JS Lib.
// Hosted on Cloud Run only: service express-proxy, project mixpanel-gtm-training, us-central1.
// by ak@mixpanel.com

// DEPENDENCIES
require('dotenv').config();
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const bodyParser = require('body-parser');
// fetch-retry's index.d.ts declares `export default`, but index.js sets `module.exports = fn`: require() returns the function itself.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the library's own types are wrong for require(); this names the real runtime shape
const fetchRetry = /** @type {typeof import('fetch-retry').default} */ (/** @type {unknown} */ (require('fetch-retry')));
const setupCORS = require('./components/corsConfig');
const { parseSDKData } = require('./components/parser');
const { version } = require('./package.json');
const slackAlerts = require('./components/slackAlerts');
const { hpmLogProvider } = require('./components/slackAlerts');
const proxyLogProvider = hpmLogProvider(slackAlerts);

// custom SDK builds: /libs/mixpanel-2.83.0-ve-alpha-1.min.js -> https://cdn.mxpnl.com/libs/mixpanel-2.83.0-ve-alpha-1.min.js
const LIB_FILE = /^\/libs\/[A-Za-z0-9._-]+\.js(\.map)?$/;

/**
 * Read the runtime config from the environment.
 * @param {NodeJS.ProcessEnv} env
 */
function configFromEnv(env = process.env) {
	let runtime = env.RUNTIME || 'unknown';
	if (env.NODE_ENV) runtime = env.NODE_ENV; // more common
	let token = env.MIXPANEL_TOKEN || '';
	if (token === 'none') token = '';
	return {
		port: Number(env.PORT || 8080),
		region: env.REGION || 'US',
		commit: env.SERVICE_VERSION || 'local',
		runtime,
		token
	};
}

// Mixpanel ingestion hosts by data residency region. https://docs.mixpanel.com/docs/privacy/eu-residency
const API_HOSTS = {
	us: 'https://api.mixpanel.com',
	eu: 'https://api-eu.mixpanel.com',
	in: 'https://api-in.mixpanel.com'
};
/** @typedef {keyof typeof API_HOSTS} Region */

// Upstream retry for /track, /engage, /groups. Retry only when the batch most likely never landed:
// a network error, an attempt timeout, 429, or a gateway error (502/503/504). A plain 500 or a 4xx is not retried.
// /track dedupes on $insert_id, so a retry after a timeout that did land does not double count.
const UPSTREAM_RETRIES = 2; // 3 attempts in all
const UPSTREAM_RETRY_STATUS = new Set([429, 502, 503, 504]);
const UPSTREAM_ATTEMPT_TIMEOUT_MS = 10_000;
const UPSTREAM_RETRY_DELAY_MS = 250; // doubles per retry: 250, 500
/**
 * @param {string} name
 * @returns {name is Region}
 */
const isRegion = name => Object.hasOwn(API_HOSTS, name);
const REGIONS = Object.keys(API_HOSTS).filter(isRegion);

/**
 * Build the proxy app. No side effects: it does not listen and installs no process handlers.
 *
 * Region routing (plans/completed/2026-11-30-region-routing.md): a client can put the region first in the path,
 * e.g. api_host: '<proxy>/eu'. /eu/track, /eu/engage, /eu/groups, /eu/record, /eu/flags and
 * /eu/ping go to api-eu.mixpanel.com (same for /us and /in). Routes with no prefix use the
 * instance's default region (REGION). The SDK files (/lib.min.js, /lib.js, /libs/*) have no region.
 *
 * @param {object} [opts]
 * @param {string} [opts.token] forced-token mode: if set, overwrite the token on every /track, /engage, /groups record
 * @param {string} [opts.region] the default region for unprefixed routes: 'US', 'EU' or 'IN' (anything else: US)
 * @param {string} [opts.runtime] 'prod', 'dev', ...
 * @param {string} [opts.commit] the deployed git commit, reported by /ping
 * @param {Partial<Record<Region, string>>} [opts.apiHosts] override the Mixpanel API hosts (tests point them at a local fake)
 * @param {number} [opts.upstreamTimeoutMs] per-attempt timeout for /track, /engage, /groups (tests shorten it)
 * @param {number} [opts.upstreamRetryDelayMs] first retry delay; doubles per retry (tests shorten it)
 */
function createApp(opts = {}) {
	const { token: MIXPANEL_TOKEN = '', runtime: RUNTIME = 'unknown' } = opts;
	const hosts = { ...API_HOSTS, ...opts.apiHosts };
	const requested = String(opts.region || 'US').toLowerCase();
	const DEFAULT_REGION = isRegion(requested) ? requested : 'us';
	const app = express();
	const logLevel = RUNTIME === 'dev' ? 'debug' : 'error';
	// the deployed commit (cloudbuild.yaml sets SERVICE_VERSION to the image tag); smoke tests check it
	const COMMIT = opts.commit || 'local';

	// each attempt gets its own timeout signal; fetch-retry reuses one init object across attempts
	const attemptTimeoutMs = opts.upstreamTimeoutMs ?? UPSTREAM_ATTEMPT_TIMEOUT_MS;
	const retryDelayMs = opts.upstreamRetryDelayMs ?? UPSTREAM_RETRY_DELAY_MS;
	const fetch = fetchRetry((url, init) => global.fetch(url, { ...init, signal: AbortSignal.timeout(attemptTimeoutMs) }), {
		retries: UPSTREAM_RETRIES,
		retryDelay: attempt => retryDelayMs * 2 ** attempt,
		retryOn: (attempt, error, response) => attempt < UPSTREAM_RETRIES && (error !== null || UPSTREAM_RETRY_STATUS.has(response.status))
	});

	// MIDDLEWARE (CORS first, so prefixed routes and their preflights get it too)
	setupCORS(app);

	// SDK FILES (region-free: cdn.mxpnl.com serves every region)
	app.use('/lib.min.js', createProxyMiddleware({
		target: 'https://cdn.mxpnl.com/libs/mixpanel-2-latest.min.js',
		changeOrigin: true,
		pathRewrite: { '^/lib.min.js': '' },
		logLevel,
		logProvider: proxyLogProvider
	}));

	app.use('/lib.js', createProxyMiddleware({
		target: 'https://cdn.mxpnl.com/libs/mixpanel-2-latest.js',
		changeOrigin: true,
		pathRewrite: { '^/lib.js': '' },
		logLevel,
		logProvider: proxyLogProvider
	}));

	app.use('/libs', (req, res, next) => {
		const path = (req.originalUrl || req.url).split('?')[0];
		if (!LIB_FILE.test(path)) return res.status(400).send('invalid lib path');
		next();
	}, createProxyMiddleware({
		target: 'https://cdn.mxpnl.com',
		changeOrigin: true,
		logLevel,
		logProvider: proxyLogProvider
	}));

	// INGESTION: /us, /eu, /in pin the region; no prefix uses the default region.
	// Only exact lowercase prefixes match, so /xx/track still 404s and forwards nowhere.
	for (const region of REGIONS) app.use(`/${region}`, ingestionRouter(region, true));
	app.use(ingestionRouter(DEFAULT_REGION, false));

	app.all('/', (req, res) => res.status(200).json({ status: "OK" }));
	app.all('/decide', (req, res) => res.status(299).send({ error: "the /decide endpoint is deprecated" }));

	/**
	 * The ingestion routes for one region.
	 * @param {Region} region
	 * @param {boolean} prefixed true when mounted at /<region>
	 */
	function ingestionRouter(region, prefixed) {
		const baseUrl = hosts[region];
		const upstream = new URL(baseUrl).host;
		const router = express.Router();

		// Express matches mount paths case-insensitively; the contract is lowercase only, so /EU/... skips this router.
		// Then one INFO line per prefixed request, so a misrouted project shows in the logs (route only: no query, body or headers).
		if (prefixed) {
			router.use((req, res, next) => {
				if (req.baseUrl !== `/${region}`) return next('router');
				console.log(JSON.stringify({ severity: 'INFO', message: `[region] ${region} ${req.method} ${req.path} -> ${upstream}` }));
				next();
			});
		}

		// pass-through (streamed, not parsed). hpm forwards req.originalUrl, so strip the /<region> prefix.
		/** @type {import('http-proxy-middleware').Options} */
		const passthroughOptions = {
			target: baseUrl,
			changeOrigin: true,
			logLevel,
			logProvider: proxyLogProvider
		};
		if (prefixed) passthroughOptions.pathRewrite = { [`^/${region}/`]: '/' };
		const passthrough = createProxyMiddleware(passthroughOptions);
		router.use('/record', passthrough);
		router.use('/flags', passthrough);

		// PARSERS
		router.use(bodyParser.json({ limit: '10mb' }));
		router.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
		router.use(bodyParser.text({ type: 'text/plain', limit: '10mb' }));

		// ROUTES (Express 4 ignores a handler's promise: hand a rejection to the error handler, not to unhandledRejection)
		router.post('/track', (req, res, next) => { handleMixpanelData('track', baseUrl, req, res).catch(next); }); //? https://developer.mixpanel.com/reference/track-event
		router.post('/engage', (req, res, next) => { handleMixpanelData('engage', baseUrl, req, res).catch(next); }); //? https://developer.mixpanel.com/reference/engage
		router.post('/groups', (req, res, next) => { handleMixpanelData('groups', baseUrl, req, res).catch(next); }); //? https://developer.mixpanel.com/reference/groups
		router.all('/ping', (req, res) => {
			/** @type {{ status: string, message: string, version: string, commit: string, region?: Region, upstream?: string }} */
			const body = { status: "OK", message: "pong", version, commit: COMMIT };
			if (prefixed) {
				body.region = region;
				body.upstream = upstream;
			}
			res.status(200).json(body);
		});
		return router;
	}

	// CATCHING ERRORS (after the routes, so route errors reach it as well as body-parser's)
	app.use((err, req, res, next) => {
		// 4xx = the client sent something unreadable (bad JSON, too large, unsupported encoding); not ours to fix.
		const rawStatus = Number(err?.status || err?.statusCode);
		const errStatus = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
		const firstLine = String(err?.message || err).split('\n')[0];
		if (errStatus < 500) {
			// a client mistake: a structured WARNING line (plain stderr would read as ERROR on Cloud Run), no stack, no alert.
			// body-parser's err.type (e.g. encoding.unsupported) never quotes the body; a JSON parse message can.
			console.warn(JSON.stringify({ severity: 'WARNING', message: `[express] ${errStatus} ${req.method} ${req.path}`, error: err?.type || firstLine }));
			return res.status(errStatus).send(`Something went wrong!\n\n${err?.message || err}`);
		}
		console.error(err?.stack || err);
		// never the body, headers or query string: only route + error
		slackAlerts.notify({
			message: `[express] ${firstLine}`,
			component: 'express',
			path: `${req.method} ${req.path}`,
			status: errStatus,
			error: err
		});
		res.status(errStatus).send(`Something went wrong!\n\n${err?.message || err}`);
	});

	/**
	 * this function handles the incoming data from the Mixpanel JS lib via .track() .people.set() and .group.set()
	 * @param  {'track' | 'engage' | 'groups'} type
	 * @param  {string} baseUrl the region's Mixpanel API host
	 * @param  {import('express').Request} req
	 * @param  {import('express').Response} res
	 */
	async function handleMixpanelData(type, baseUrl, req, res) {
		if (!type) return res.status(400).send('No type provided');
		if (!req.body) return res.status(400).send('No data provided');

		const data = parseSDKData(req.body?.data || req.body);

		const endUserIp = req.headers['x-forwarded-for'] || req?.socket?.remoteAddress || req?.connection?.remoteAddress;

		// mutate the data
		data.forEach(record => {

			// include token
			if (MIXPANEL_TOKEN) {
				if (type === 'track') record.properties.token = MIXPANEL_TOKEN;
				if (type === 'engage') record.$token = MIXPANEL_TOKEN;
				if (type === 'groups') record.$token = MIXPANEL_TOKEN;
			}

			// include the IP address for geo-location
			if (req.query.ip === '1') {
				if (type === 'track') record.properties.ip = endUserIp;
				if (type === 'engage') record.$ip = endUserIp;
				if (type === 'groups') record.$ip = endUserIp;
			}
		});

		const endpointUrl = `${baseUrl}/${type}?verbose=1`;

		try {
			const flushData = await makeRequest(endpointUrl, data);
			res.send(flushData);
		}

		catch (error) {
			if (RUNTIME === 'dev') console.error(error);
			// no payload, token or headers: the route and the error only
			console.error(JSON.stringify({ severity: 'ERROR', message: `[upstream] /${type} request failed`, error: String(error?.message || error) }));
			slackAlerts.notify({ message: `[upstream] /${type} request failed`, component: 'upstream', path: `POST /${type}`, status: 500, error });
			res.status(500).send(`An error occurred calling /${type}`);
		}
	}

	/**
	 * sends a POST request to the given URL with the given data
	 * @param  {string} url
	 * @param  {Object[]} data
	 */
	async function makeRequest(url, data) {
		if (RUNTIME === 'dev') console.log(`\nrequest to ${shortUrl(url)} with data:\n${pp(data)} ${sep()}`);

		const request = await fetch(url, {
			method: 'POST',
			body: JSON.stringify(data),
			headers: {
				'Content-Type': 'application/json'
			},
		});

		const { status = 0, statusText = "" } = request;
		const text = await request.text();
		let response;
		try {
			response = JSON.parse(text);
		} catch {
			// e.g. a load balancer's HTML error page; name the status, never quote the body
			throw new Error(`upstream answered ${status} ${statusText} with a non-JSON body`);
		}

		if (RUNTIME === 'dev') console.log(`got ${status} ${statusText} from ${shortUrl(url)}:\n${pp(response)} ${sep()}`);

		return response;
	}

	return app;
}

/**
 * Alert on a crash, then exit as Node would have (status 1). Node's default for
 * an unhandled rejection is also to crash, so both keep their semantics; the
 * only difference is that queued Slack alerts are flushed first (<= 3s).
 * SIGTERM (Cloud Run scale-down / deploy) flushes too, only when alerts are on.
 */
function installCrashAlerts() {
	const crash = (/** @type {string} */ kind) => (/** @type {unknown} */ err) => {
		console.error(errorField(err, 'stack') || err);
		slackAlerts.notify({ message: `[process] ${kind}: ${String(errorField(err, 'message') || err).split('\n')[0]}`, component: 'process', error: err });
		void slackAlerts.flush().finally(() => process.exit(1));
	};
	process.on('uncaughtException', crash('uncaughtException'));
	process.on('unhandledRejection', crash('unhandledRejection'));
	if (slackAlerts.enabled()) {
		process.once('SIGTERM', () => { void slackAlerts.flush().finally(() => process.exit(0)); });
	}
}

// helpers
/**
 * `err.stack` / `err.message` when the thrown value has one (a rejection reason can be anything).
 * @param {unknown} err
 * @param {'stack' | 'message'} key
 * @returns {unknown}
 */
function errorField(err, key) {
	return typeof err === 'object' && err !== null && key in err ? err[key] : undefined;
}

function pp(obj) {
	return JSON.stringify(obj, null, 2);
}

function sep() {
	return `\n--------\n`;
}

function shortUrl(url) {
	return new URL(url).pathname;
}

// START (only when run directly: `node server.js`; tests require() this file and listen themselves)
if (require.main === module) {
	const config = configFromEnv();
	const app = createApp(config);
	installCrashAlerts();
	app.listen(config.port, () => {
		if (config.runtime === 'dev') console.log(`proxy alive on ${config.port}`);
	});
}

module.exports = { createApp, configFromEnv, parseSDKData };
