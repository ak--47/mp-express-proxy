# TODO

Small tasks for later: each fits in one session and needs no plan. Newest first. Remove a task when it ships.
A task that needs a spec becomes a plan in `plans/active/`.

One section per task: `## <task> (<priority>; noted <yyyy-mm-dd>)`, then what to do and how to check it.

## Give the delivery tests Query API access again (medium priority; noted 2026-12-03)

`npm run test:delivery` sends its events, but the read-back fails: 403 "Service account auth is limited to ingestion-api".
The Mixpanel service account in `.env` lost Query API access. Give it access to the US and EU test projects, or use another
account. Done when `npm run test:delivery` is green.
