# mp-express-proxy

A proxy for the Mixpanel JavaScript SDK. It forwards SDK traffic to Mixpanel ingestion and serves the SDK file from the Mixpanel CDN. Tracking through it is not blocked by ad blockers, and it gives a place to change records before they reach Mixpanel.

It runs in one place only: Cloud Run service [`express-proxy`](https://console.cloud.google.com/run/detail/us-central1/express-proxy/observability/metrics?project=mixpanel-gtm-training), project `mixpanel-gtm-training`, region `us-central1`.

URL: `https://express-proxy-lmozz6xkha-uc.a.run.app`

## Use it

```javascript
const PROXY_URL = 'https://express-proxy-lmozz6xkha-uc.a.run.app';
const MIXPANEL_CUSTOM_LIB_URL = `${PROXY_URL}/lib.min.js`; // set before the Mixpanel snippet
// ...Mixpanel snippet...
mixpanel.init('<your project token>', { api_host: PROXY_URL });
```

For an EU or India residency project, add the region to `api_host`:

```javascript
mixpanel.init('<token>', { api_host: `${PROXY_URL}/eu` }); // or /in, or /us
```

[demo/index.html](demo/index.html) is a full working page.

## Routes

No route has authentication.

| Route | Method | Forwards to |
| --- | --- | --- |
| `/track`, `/engage`, `/groups` | POST | Mixpanel API, after the proxy parses the body |
| `/record`, `/flags` | any | Mixpanel API, streamed as is |
| `/us/…`, `/eu/…`, `/in/…` + the 5 routes above | as above | `api.mixpanel.com`, `api-eu.mixpanel.com`, `api-in.mixpanel.com` |
| `/lib.min.js`, `/lib.js` | GET | `cdn.mxpnl.com` (latest SDK) |
| `/libs/<file>.js` | GET | `cdn.mxpnl.com/libs/`. The file name must match `^[A-Za-z0-9._-]+\.js(\.map)?$`, else 400 |
| `/ping`, `/<region>/ping` | any | none. Returns the version and the deployed commit (plus region and upstream host when prefixed) |
| `/` | any | none (health check) |
| `/decide` | any | none (returns 299, deprecated) |

Routes with no region prefix go to the default region (`REGION`, `US` on the live service). Region prefixes are lowercase only. The SDK files have no region.

## Security and exposure

**Why it is public.** The proxy must accept tracking from any web page:
- AK's sites send tracking through it, so ad blockers do not block it.
- AK's Chrome extension sends tracking through it from any page.
- The team uses it in customer demos (tracking before and after a proxy).

Customers do not use this deployment in production. Mixpanel project tokens are public values. The browser SDK puts the token in every request.

**Fixed upstreams, no SSRF.** The upstream hosts are hard-coded. No request value can set the target host. A region prefix only picks one of the 3 fixed Mixpanel API hosts.

**Any origin is allowed on purpose.** [components/corsConfig.js](components/corsConfig.js) reflects the request `Origin` and allows credentials.

**Forced-token mode.** If `MIXPANEL_TOKEN` is set, the proxy writes that token onto every `/track`, `/engage` and `/groups` record. Clients can then call `mixpanel.init("")`. In this mode, anyone can send data into that one project. The live service has `MIXPANEL_TOKEN` empty, so the mode is off.

**Cost and abuse limits.**
- Body size: 10 MB per request on `/track`, `/engage`, `/groups`. `/record` and `/flags` are not parsed, so only the Cloud Run limit (32 MiB) applies.
- Max instances: 20, concurrency 80, 1 vCPU and 512 MiB each.
- No rate limit in the proxy. Abuse can add junk data to a Mixpanel project. It cannot read project data.

## Configuration

Set in [cloudbuild.yaml](cloudbuild.yaml). `--set-env-vars` replaces the full set, so that file is the complete live config.

| Variable | Live value | Meaning |
| --- | --- | --- |
| `REGION` | `US` | Default region for unprefixed routes: `US`, `EU` or `IN` |
| `MIXPANEL_TOKEN` | empty | Forced-token mode (see above) |
| `RUNTIME` | `prod` | `dev` turns on debug logs |
| `SERVICE_VERSION` | commit SHA | Reported by `/ping` |
| `SLACK_ALERT_WEBHOOK_URL` | Secret Manager `fde-slack-alert-webhook` | Error alerts to #fde. Posts only on Cloud Run in prod. Alerts carry the route, status and error only, never payloads, tokens, headers or query strings |

## Develop

```bash
npm install
cp .env.example .env        # add the test project token
npm run dev                 # proxy on :8080, restarts on change
npm run frontend            # demo page on :3000
```

## Test

| Command | What it does | Network | CI |
| --- | --- | --- | --- |
| `npm run typecheck` | `tsc -p jsconfig.json` (checkJs over server.js, components/, tests/) | none | yes |
| `npm run lint` | oxlint with `@cloudflare/oxlint-config`, type-aware ([oxlint.config.mts](oxlint.config.mts)) | none | yes |
| `npm test` | Unit tests. A local fake stands in for Mixpanel | none | yes |
| `npm run test:live` | A local proxy against real Mixpanel and the CDN | yes, needs `MIXPANEL_TOKEN` | yes |
| `SMOKE_URL=<url> npm run test:smoke` | The live checks against a deployed URL | yes, needs `MIXPANEL_TOKEN` | in deploy |
| `npm run test:browser` | The real SDK in headless Chrome on the demo page | yes, needs `MIXPANEL_TOKEN` | no (local only) |
| `npm run test:delivery` | Sends events through the proxy (`/track`, `/us/track`, `/eu/track`), then finds each one in Mixpanel with the Query API. Also checks EU replay and flags. Set `DELIVERY_URL` to test a deployed proxy | yes, needs the `.env` values in [.env.example](.env.example) | no (local only) |

Test projects: US [3978471](https://mixpanel.com/project/3978471) (`MIXPANEL_TOKEN`), EU [3561632](https://eu.mixpanel.com/project/3561632) (`MIXPANEL_EU_TOKEN`). Test events have `source` = `github-actions` or `local`.

## Deploy

Merge to `main`. [.github/workflows/ci.yml](.github/workflows/ci.yml) runs the tests, then [scripts/deploy.sh](scripts/deploy.sh):

1. Cloud Build builds the image (tag = commit SHA) and deploys a no-traffic revision with the tag `candidate`.
2. The smoke tests run against the candidate URL. If they fail, traffic does not move.
3. Traffic moves 100% to the new revision.
4. The smoke tests run against the live URL. If they fail, traffic goes back to the previous revision.

A merge that changes only docs (root `*.md`, `docs/`, `.claude/` and the like) runs the tests and skips the deploy. [scripts/deploy-needed.sh](scripts/deploy-needed.sh) holds the list.

A failure on `main` posts to #fde. To deploy by hand: `npm run deploy` (needs `gcloud` auth and a clean working tree).

**Roll back:** `gcloud run services update-traffic express-proxy --region us-central1 --project mixpanel-gtm-training --to-revisions <revision>=100`

## Archive

[archive/](archive/) holds the old deploy files for Azure Functions and Cloud Functions, plus the old load test. They are not maintained.
