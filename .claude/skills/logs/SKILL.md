---
name: logs
description: |
  Read mp-express-proxy's production logs (Cloud Run express-proxy in mixpanel-gtm-training). Use when AK says "logs",
  "check the logs", "what failed", "why did X error", or pastes an error alert; or on /logs. Read-only.
---

# logs

Cloud Run service `express-proxy`, project `mixpanel-gtm-training`, region `us-central1`. Cloud Logging keeps 30 days.

The request log holds other people's data: full URLs with query strings, referrers and client addresses. Each command here
leaves those out. Keep it that way.

## App lines: the last day

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="express-proxy" AND logName=~"run.googleapis.com%2F(stdout|stderr)$"' \
  --project=mixpanel-gtm-training --limit=50 --freshness=24h --format=json \
  | jq -r '.[] | [.timestamp, .severity, ((.jsonPayload.message // .textPayload // "") | gsub("\\?[^ ]*"; "") | .[0:300]), (.jsonPayload.error // "" | tostring | .[0:200])] | @tsv'
```

Errors only: add `AND severity>=ERROR` inside the quotes. A stack trace on plain stderr can have no severity, so also read the
lines without that filter.

## Failed requests: counts by status, method and path

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="express-proxy" AND logName=~"run.googleapis.com%2Frequests$" AND httpRequest.status>=400' \
  --project=mixpanel-gtm-training --limit=500 --freshness=24h --format=json \
  | jq -r '.[] | [.httpRequest.status, .httpRequest.requestMethod, (.httpRequest.requestUrl | split("?")[0] | sub("https?://[^/]+"; ""))] | @tsv' \
  | sort | uniq -c | sort -rn | head -30
```

`httpRequest.status>=500` shows only our bugs and upstream failures.

## Common lines

| Line | Meaning |
|---|---|
| `[region] eu POST /track/ -> <host>` | normal: a request with a region prefix |
| `[express] 4xx <method> <path>` (WARNING) | a bad request from a client. It posts no alert |
| `[upstream] /<type> request failed` (ERROR) | Mixpanel failed after all the retries. The client got a 500 |
| `[HPM] Error occurred while proxying request <path> to <host> [<code>]` | `/record`, `/flags` or an SDK file failed on the way to Mixpanel |
| `[slack-alerts] post failed` (WARNING) | an alert did not reach Slack |
| 404 on `/etc/passwd`, `/login` and the like | scanners. Ignore them |

The logs show nothing for a revision that did not start: read `gcloud run services describe express-proxy --region us-central1
--project mixpanel-gtm-training --format='value(status.conditions)'`. No app lines at all is normal for a quiet hour: a request
with no prefix logs nothing.

## Rules

- Read-only. Never change a service or a log setting from this skill.
- Never print or save a raw request entry, a query string, a referrer, a client address or a token. This repo is public: put no
  log line in a commit, a PR or `MEMORY.md`.
