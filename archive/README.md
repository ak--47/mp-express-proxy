# archive/

Not maintained. Kept for reference only. The service runs on Cloud Run only (see the root README).

- `scripts/`, `lambda.yml`, `.funcignore`: old deploy files for AWS Lambda, Azure Functions and Cloud Functions, and the old direct Cloud Run script. `server.js` no longer has the `PLATFORM` switch these depended on, so they do not work as is.
- `app.json`: the old Cloud Run deploy button config.
- `performance/`: the old Artillery load test and its last report.
- `mock-site/`: a manual test page.
