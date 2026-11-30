# Region routing: one proxy instance for US, EU and IN projects

Status: COMPLETED 2026-11-30. Shipped in PR #7 (`ingestionRouter` in `server.js`).
Tests: `tests/unit/app.test.js` (each region, no-prefix default, unknown prefix, case, logging) and
`tests/contract.js` (live: `/<region>/ping`, `/us/track`, `/<region>/flags/` reaches the right host).
`tests/delivery` (local) sends through `/track`, `/us/track`, `/eu/track` and finds each event in its
project with the Query API, and checks `/eu/record` and `/eu/flags/` with the EU token.
Live 2026-11-30 in revision express-proxy-00043-siw. `DELIVERY_URL=<live> npm run test:delivery`
passed 8/8 on the live URL: EU events in project 3561632, US events in 3978471. Real SDK traffic
(`POST /eu/track/`) gets 200 from api-eu on 00043; the 73 earlier 404s were all on 00040.
Not checked: PayPanel's own project 4054566 (our service account cannot read it). Its SDK traffic
gets 200 from api-eu, so look in the EU UI if a doubt comes up.

Written 2026-11-30 from customer-artifacts, where the first client
(PayPanel, an EU project) already sends traffic in this shape.

## Problem

The proxy picks its upstream once, at boot, from the `REGION` env var
(`server.js:33`, `BASE_URL`). The one live instance (`express-proxy`, `REGION=US`) can only
forward to `api.mixpanel.com`. A project with
[EU residency](https://docs.mixpanel.com/docs/privacy/eu-residency) must send to
`api-eu.mixpanel.com`, and a project with
[India residency](https://docs.mixpanel.com/docs/privacy/in-residency) must send to
`api-in.mixpanel.com`. Today that means one Cloud Run service per region.

## Contract: the region rides in the path

A client puts the region as the first path segment. The proxy strips it and forwards the rest
to that region's API host.

| Request to the proxy | Forwarded to |
|---|---|
| `POST /eu/track?…` | `https://api-eu.mixpanel.com/track?…` |
| `POST /eu/engage`, `/eu/groups` | `https://api-eu.mixpanel.com/engage`, `/groups` |
| `POST /eu/record?…` | `https://api-eu.mixpanel.com/record?…` |
| `GET` or `POST /eu/flags/?…` | `https://api-eu.mixpanel.com/flags/?…` |
| `/in/<same routes>` | `https://api-in.mixpanel.com/<route>` |
| `/us/<same routes>` | `https://api.mixpanel.com/<route>` |
| `/<route>` (no prefix) | unchanged: the instance's `REGION` default |

Rules:

- Accept exactly `us`, `eu`, `in`, lowercase. Any other first segment keeps today's behavior,
  so `/track` and `/lib.min.js` are unaffected.
- Forward the query string, the body and the request headers exactly as the unprefixed route
  does today. `/record` carries an `Authorization: Basic <token>:` header that must survive.
- The prefixed routes go through the same handlers as the unprefixed ones: `handleMixpanelData`
  for track, engage and groups (it builds `endpointUrl` from `BASE_URL` at `server.js:184`, so
  it needs the per-request host), and the `createProxyMiddleware` passthroughs for record and
  flags (they need a per-request `target`, for example `router`).
- `/lib.min.js`, `/lib.js` and `/libs/*` stay region-free. The SDK files come from
  `cdn.mxpnl.com` for every region.
- CORS: the prefixed routes need the same CORS handling as today's routes, preflight included.
- Log the resolved region on each forwarded request, so a misrouted project shows in the logs.
  (Built for prefixed requests only: unprefixed requests always go to the default region.)
- `/eu/ping` (and the other two) answers like `/ping`, plus the resolved upstream host. Clients
  and probes use it to check that a region path is live.

## Why a path prefix, and not a query param or a header

The SDK has three request paths, and only `api_host` reaches all of them. Line numbers are from
`mixpanel-browser` 2.86.0, `dist/mixpanel.cjs.js`:

| Option | track, engage, groups | record (Session Replay) | flags |
|---|---|---|---|
| `api_host` (path prefix) | yes: `get_api_host('events')` + route (32383) | yes: `get_api_host('record')` + route (24058) | yes: `get_api_host('flags')` + `flags/` (31392) |
| `api_extra_query_params` | yes: `_send_request` adds them (31874) | no | no |
| a custom header | the SDK has no option for one | no | no |

So `api_host: 'https://express-proxy-lmozz6xkha-uc.a.run.app/eu'` sends every request type
through the proxy with the region in the path. The SDK needs no change and no patch.

## What the client sends today

customer-artifacts, `customers/field-engineering/paypanel/app-src/web/`:

- `build.env.json`: `NEXT_PUBLIC_MIXPANEL_PROXY=https://express-proxy-lmozz6xkha-uc.a.run.app`,
  `NEXT_PUBLIC_MIXPANEL_REGION=EU`.
- `src/tracking/client.ts`: `api_host` = `${proxy}/${region.toLowerCase()}`, so
  `https://express-proxy-lmozz6xkha-uc.a.run.app/eu`.
- The SDK loads from `https://express-proxy-lmozz6xkha-uc.a.run.app/lib.min.js`. The recorder
  loads same-origin from `artifacts.mixpanel.org/shared/recorder.min.js`.
- Project 4054566 (EU). The token is in customer-artifacts, not here (public repo).

Until this ships, those requests answer 404 (probed 2026-11-30: `/eu/track`, `/eu/flags/` and
`/eu/record` all 404). PayPanel's events, replays and flags are lost in that window.

## Acceptance

1. `POST /eu/track?verbose=1` with a test event answers `{"status":1,"error":null}`, and the
   event shows in project 4054566 (EU). Check in the EU UI or the EU query API.
2. `POST /eu/record` with a real replay batch answers 200 from `api-eu`. A PayPanel session
   then shows a replay in the EU project.
3. `GET /eu/flags/?…` answers with the project's flags (not 404, not an empty US answer).
4. `/track`, `/record`, `/flags/` with no prefix behave exactly as before on the US instance.
   Fixpanel (`artifacts.mixpanel.org/mixpanel/mxp/fixpanel/`, US project 4063730) is the
   regression check.
5. `/xx/track` (unknown region) does not forward anywhere new.
6. Tests cover each region, the no-prefix default, and an unknown prefix.
