// The app started: its navigation, add-ons and playlists are there, also when the osu! token ran
// out since the last time (a day), when the connection gets no answer (dead since the computer
// slept, or not up yet after starting the computer: it goes on offline with the last user) and
// when osu! or the API has trouble. Only a login osu! turns down leads to the login page.
const { chromium, start } = require('./harness.cjs');

const results = [];
function check(name, ok, detail = '') {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

const API = /api\.stamer-d\.de/;
const OSU_TOKEN = /osu\.ppy\.sh\/oauth\/token/;

const stored = { settings: { addons: ['download'] }, currentQueue: null };
const playlists = [{ id: 7, title: 'My test playlist', songAmount: 3, createdBy: 1 }];
const seen = (locator) =>
	locator
		.first()
		.waitFor({ timeout: 10000 })
		.then(
			() => true,
			() => false
		);

/** Each start: how it's set up, and the playlist shown (the account's only once logged in) */
const LIBRARY = 'My test playlist';
const KEPT = 'Liked Songs';
const STARTS = [
	['the API never answers', { hang: API }, KEPT],
	["osu! never answers the token's renewal", { hang: OSU_TOKEN, expired: true }, KEPT],
	['the token still good', {}, LIBRARY],
	['the token ran out, renewed', { expired: true, renewal: 200 }, LIBRARY],
	['the API has trouble', { apiStatus: 502, renewal: 200 }, KEPT],
	['the token ran out, the API has trouble', { expired: true, renewal: 200, apiStatus: 502 }, KEPT],
	["osu! has trouble at the token's renewal", { expired: true, renewal: 503 }, LIBRARY]
];

async function starts(browser, [name, options, playlist]) {
	const began = Date.now();
	try {
		// (start waits for the home page and the title bar's add-ons: a user known)
		const { page, context, errors } = await start(browser, {
			stored,
			account: null,
			playlists,
			...options
		});
		const seconds = Math.round((Date.now() - began) / 1000);
		const buttons = ['Home', 'Downloader', 'Account menu'];
		const counts = await Promise.all(
			buttons.map((label) => page.locator(`button[aria-label="${label}"]`).count())
		);
		check(
			`${name}: the navigation and add-ons are there (${seconds} s)`,
			counts.every((count) => count === 1),
			String(counts)
		);
		check(
			`${name}: the playlists are there`,
			await seen(page.locator('aside').getByText(playlist))
		);
		check(`${name}: no errors`, errors.length === 0, errors.join('\n'));
		await context.close();
	} catch (error) {
		check(`${name}: the navigation and add-ons are there`, false, String(error).split('\n')[0]);
	}
}

/** Turned down by osu! (the access taken away, or not used for months): that's the login */
async function turnedDown(browser) {
	const name = 'the login turned down: the login page';
	try {
		const { page, context } = await start(browser, {
			stored,
			account: null,
			expired: true,
			renewal: 400,
			lands: 'login'
		});
		check(name, await seen(page.getByText('Log in to Stosufy')));
		await context.close();
	} catch (error) {
		check(name, false, String(error).split('\n')[0]);
	}
}

(async () => {
	const browser = await chromium.launch();
	// (the first one alone: the dev server puts the app together for it)
	await starts(browser, STARTS[2]);
	await Promise.all([
		...STARTS.filter((_, i) => i !== 2).map((one) => starts(browser, one)),
		turnedDown(browser)
	]);
	await browser.close();
	console.log(`\n${results.filter(Boolean).length}/${results.length}`);
	process.exit(results.every(Boolean) ? 0 : 1);
})();
