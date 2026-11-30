// Smoke: the same contract as the live suite, against a deployed URL.
//   SMOKE_URL=https://express-proxy-lmozz6xkha-uc.a.run.app npm run test:smoke
// CD runs it against the no-traffic candidate revision before it gets traffic, then against the live URL.
const { describeProxyContract } = require('../contract');

const SMOKE_URL = (process.env.SMOKE_URL || '').replace(/\/+$/, '');
if (!SMOKE_URL) throw new Error('SMOKE_URL is not set. Example: SMOKE_URL=https://express-proxy-lmozz6xkha-uc.a.run.app npm run test:smoke');

describe(`smoke: ${SMOKE_URL}`, () => {
	describeProxyContract(() => SMOKE_URL);

	// CD sets EXPECT_COMMIT so a smoke run can never pass against an older revision.
	const expectCommit = process.env.EXPECT_COMMIT;
	(expectCommit ? test : test.skip)(`/ping reports commit ${expectCommit || '(EXPECT_COMMIT unset)'}`, async () => {
		const res = await fetch(`${SMOKE_URL}/ping`);
		expect((await res.json()).commit).toBe(expectCommit);
	});
});
