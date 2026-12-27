# Success metrics: mp-express-proxy

## What this service measures

The proxy sends no Mixpanel events about itself. Every metric comes from data that Cloud Run already records for the `express-proxy` service. No code change is needed.

| Metric | Event | Property | State |
| --- | --- | --- | --- |
| Requests | Cloud Monitoring `run.googleapis.com/request_count` | `response_code_class` | have |
| Time per request | Cloud Monitoring `run.googleapis.com/request_latencies` | distribution | have |
| Sites that send requests | Cloud Run request log (`run.googleapis.com/requests`) | host of `httpRequest.referer` | have |
| Requests by site | the same log | host of `httpRequest.referer` | have (estimate from a sample) |
| Share of requests with no referrer | the same log | `httpRequest.referer` empty | have (estimate from a sample) |

## How to read them

- Requests and time per request count every request, preflights included.
- The site metrics read a 1 in 10 sample: `sample(insertId, 0.1)`. A site with very few requests can be missed. Two known scanner user agents are left out. Other automated probes can still count.
- A browser often sends only the origin as the referrer across origins. So the metric is the host, not the page.
- A request with no referrer names no site. It counts as not set.
- Request logs are kept for 30 days, so the site metrics cannot look further back.
- Health comes from time per request only. A request count or an error count does not set it.

## Privacy

The site metrics use the referrer host only. They use no request body, query string, token or client address.
