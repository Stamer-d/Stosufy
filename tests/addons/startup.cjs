// The app started while its connection gets no answer (dead since the computer slept, or not
// up yet after starting the computer): it goes on offline with the last user, its navigation,
// add-ons and playlists shown, rather than waiting for ever without them.
const { chromium, start } = require('./harness.cjs');

const results = [];
function check(name, ok, detail = '') {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

const API = /api\.stamer-d\.de/;
const OSU_TOKEN = /osu\.ppy\.sh\/oauth\/token/;

(async () => {
	const browser = await chromium.launch();
	const stored = { settings: { addons: ['download'] }, currentQueue: null };
	for (const [name, options] of [
		['the API never answers', { account: null, hang: API }],
		["osu! never answers the token's renewal", { account: null, hang: OSU_TOKEN, expired: true }]
	]) {
		const began = Date.now();
		try {
			// (start waits for the home page and the title bar's add-ons: a user known)
			const { page, context, errors } = await start(browser, { stored, ...options });
			const seconds = Math.round((Date.now() - began) / 1000);
			check(
				`${name}: the app goes on offline, its navigation and add-ons there (${seconds} s)`,
				(await page.locator('button[aria-label="Home"]').count()) === 1 &&
					(await page.locator('button[aria-label="Downloader"]').count()) === 1
			);
			check(`${name}: no errors`, errors.length === 0, errors.join('\n'));
			await context.close();
		} catch (error) {
			check(
				`${name}: the app goes on offline, its navigation and add-ons there`,
				false,
				String(error).split('\n')[0]
			);
		}
	}
	await browser.close();
	console.log(`\n${results.filter(Boolean).length}/${results.length}`);
	process.exit(results.every(Boolean) ? 0 : 1);
})();
