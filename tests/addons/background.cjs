// The app in the background: closed to the tray (or quit, as set), the tray's menu, and the
// mini player, as a page of its own that the main one's messages are handed to (and back).
// The windows and the tray themselves are Tauri's (src-tauri/src/tray.rs), mocked here.
const { chromium, start, BASE } = require('./harness.cjs');

const results = [];
function check(name, ok, detail = '') {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}
const until = (page, what, arg) =>
	page.waitForFunction(what, arg, { timeout: 5000 }).then(
		() => true,
		() => false
	);
const asked = (page, cmd) =>
	page.evaluate((cmd) => (window.__asked ?? []).filter((call) => call.cmd === cmd), cmd);

/** Two songs in the player, the first one playing (a minute of silence) */
const COVER =
	'data:image/svg+xml,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#ff66aa"/><stop offset="1" stop-color="#4433cc"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="70" fill="none" stroke="#fff" stroke-width="16"/></svg>'
	);
function load(page) {
	return page.evaluate(async () => {
		const rate = 8000;
		const wav = new DataView(new ArrayBuffer(44 + rate * 60));
		const text = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
		text(0, 'RIFF');
		wav.setUint32(4, 36 + rate * 60, true);
		text(8, 'WAVEfmt ');
		wav.setUint32(16, 16, true);
		wav.setUint16(20, 1, true);
		wav.setUint16(22, 1, true);
		wav.setUint32(24, rate, true);
		wav.setUint32(28, rate, true);
		wav.setUint16(32, 1, true);
		wav.setUint16(34, 8, true);
		text(36, 'data');
		wav.setUint32(40, rate * 60, true);
		for (let i = 44; i < wav.byteLength; i++) wav.setUint8(i, 128);
		const audio = new Audio(URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })));
		await new Promise((done) => (audio.oncanplay = done));
		const songs = [
			{ id: 11, title: 'Blue Zenith', artist: 'xi', beatmaps: [{ id: 101 }] },
			{ id: 12, title: 'Rock & Roll', artist: 'Someone', beatmaps: [{ id: 102 }] }
		];
		const player = await import('/src/lib/stores/audio.ts');
		window.__audio = audio;
		// (as the player does with the songs it loads itself)
		const follow = () => player.currentSong.update((now) => ({ ...now, isPlaying: !audio.paused }));
		audio.onplay = audio.onpause = follow;
		player.songQueue.set({ audio, queue: songs, currentIndex: 0, type: 'playlist', playlistId: 7 });
		player.currentSong.set({ song: songs[0], isPlaying: false });
		window.__playSecond = () => player.currentSong.set({ song: songs[1], isPlaying: true });
	});
}

/** The mini player's page, next to the main one: each one's messages handed to the other */
async function openMini(context, main, viewport = { width: 340, height: 92 }) {
	const mini = await context.newPage();
	await mini.setViewportSize(viewport);
	const errors = [];
	mini.on('pageerror', (error) => errors.push(String(error.stack || error)));
	const hand = (to) => (_, message) =>
		to.evaluate(({ event, payload }) => window.__emit(event, payload), message).catch(() => {});
	await main.exposeBinding('__toWindow', hand(mini));
	await mini.exposeBinding('__toWindow', hand(main));
	await mini.goto(BASE + '/mini');
	return { mini, errors };
}

async function tray(browser) {
	const { page, context, errors } = await start(browser, {
		stored: { settings: { addons: [] }, currentQueue: null },
		before: () => (window.__tray = true)
	});
	await load(page);
	check(
		"tray: the song in its menu, '&' and all",
		await until(page, () =>
			window.__asked?.some((c) => c.cmd === 'tray_update' && c.args.song === 'xi – Blue Zenith')
		)
	);
	await page.evaluate(() => window.__emit('tray-command', 'toggle'));
	check('tray: Play plays', await until(page, () => !window.__audio.paused));
	check(
		'tray: it says that it plays',
		await until(page, () => window.__asked.findLast((c) => c.cmd === 'tray_update').args.playing)
	);

	// Linux isn't asked to by default (this test's browser says it's Linux): turned on
	await page.evaluate(() => window.__emit('tauri://close-requested'));
	check(
		'closed (Linux, not turned on): the window closes',
		(await until(page, () => window.__asked.some((c) => c.cmd === 'plugin:window|destroy'))) &&
			(await asked(page, 'plugin:window|hide')).length === 0
	);
	await page.evaluate(() => (window.__asked = []));
	await page.locator('button[aria-label="Settings"]').click();
	await page.getByRole('button', { name: 'Playback' }).click();
	await page.getByText('Keep playing when the window is closed').click();
	await page.keyboard.press('Escape');
	await page.evaluate(() => window.__emit('tauri://close-requested'));
	check(
		'closed: hidden, not closed',
		(await until(page, () => window.__asked.some((c) => c.cmd === 'plugin:window|hide'))) &&
			(await asked(page, 'plugin:window|destroy')).length === 0
	);
	check(
		'closed: the music plays on, the app is not drawn',
		(await until(page, () => document.querySelector('.h-screen.invisible'))) &&
			(await page.evaluate(() => !window.__audio.paused))
	);
	await page.evaluate(() => window.__emit('app-shown'));
	check(
		'opened again: drawn',
		await until(page, () => !document.querySelector('.h-screen.invisible'))
	);
	await page.evaluate(() => window.__emit('app-quit'));
	check('Quit: quits', await until(page, () => window.__asked.some((c) => c.cmd === 'app_quit')));
	check('tray: no errors', errors.length === 0, errors.join('\n'));
	await context.close();
}

async function miniPlayer(browser) {
	const { page, context, errors } = await start(browser, {
		stored: { settings: { addons: [], appearance: { accent: 'pink' } }, currentQueue: null },
		scale: process.env.PICTURES ? 2 : 1
	});
	await context.route(/assets\.ppy\.sh/, (route) =>
		route.fulfill({ contentType: 'image/svg+xml', body: decodeURIComponent(COVER.split(',')[1]) })
	);
	await load(page);
	await page.locator('button[aria-label="Mini player"]').click();
	check('song bar: its button opens it', (await asked(page, 'mini_toggle')).length === 1);

	const { mini, errors: miniErrors } = await openMini(context, page);
	const text = (what) =>
		mini
			.getByText(what, { exact: true })
			.waitFor({ timeout: 5000 })
			.then(
				() => true,
				() => false
			);
	check('mini player: the song', (await text('Blue Zenith')) && (await text('xi')));
	check(
		'mini player: only itself loaded, not the app',
		(
			await mini.evaluate(() =>
				performance.getEntriesByType('resource').filter((r) => /\/lib\/stores\//.test(r.name))
			)
		).length === 0
	);
	check(
		"mini player: the app's accent",
		await until(mini, () => document.documentElement.dataset.accent === 'pink')
	);
	check(
		'song bar: the button shows it open',
		await until(page, () =>
			document.querySelector('button[aria-label="Mini player"][aria-pressed="true"]')
		)
	);
	await mini.locator('button[aria-label="Play"]').click();
	check('mini player: Play plays', await until(page, () => !window.__audio.paused));
	check(
		'mini player: shows that it plays',
		await until(mini, () => document.querySelector('button[aria-label="Pause"]'))
	);
	check(
		'mini player: the time goes on',
		await until(mini, () => /0:0[1-9] \/ 1:00/.test(document.body.innerText))
	);
	await mini.locator('input[type=range]').fill('30');
	check('mini player: seeks', await until(page, () => window.__audio.currentTime >= 30));
	check(
		'mini player: shows it',
		await until(mini, () => /0:3\d \/ 1:00/.test(document.body.innerText))
	);
	await mini.locator('body').press('Space');
	check('mini player: Space pauses', await until(page, () => window.__audio.paused));
	const volume = () =>
		page.evaluate(async () => {
			let now;
			(await import('/src/lib/stores/user.ts')).userSettings.subscribe((s) => (now = s))();
			return now.settings.volume ?? 0.05;
		});
	const before = await volume();
	await mini.mouse.move(100, 40);
	await mini.mouse.wheel(0, -100);
	await mini.waitForTimeout(300);
	check('mini player: the wheel changes the volume', (await volume()) > before, String(before));
	await page.evaluate(() => window.__playSecond());
	check('mini player: follows to the next song', await text('Rock & Roll'));
	check(
		'mini player: no errors',
		!errors.length && !miniErrors.length,
		[...errors, ...miniErrors].join('\n')
	);

	// (pictures of both sizes, to look at)
	if (process.env.PICTURES) {
		await mini.setViewportSize({ width: 340, height: 92 });
		await mini.waitForTimeout(1200);
		await mini.screenshot({ path: `${process.env.PICTURES}/mini-keyboard.png` });
		await mini.evaluate(() => document.activeElement?.blur());
		await mini.waitForTimeout(300);
		await mini.screenshot({ path: `${process.env.PICTURES}/mini-hover.png` });
		await mini.mouse.move(-10, -10);
		await mini.waitForTimeout(300);
		await mini.screenshot({ path: `${process.env.PICTURES}/mini-bar.png` });
		await mini.setViewportSize({ width: 300, height: 420 });
		await mini.waitForTimeout(300);
		await mini.screenshot({ path: `${process.env.PICTURES}/mini-cover.png` });
		await page.screenshot({ path: `${process.env.PICTURES}/mini-main.png` });
	}
	await page.evaluate(() => window.__emit('mini-closed'));
	check(
		'closed: the button shows it',
		await until(page, () =>
			document.querySelector('button[aria-label="Mini player"][aria-pressed="false"]')
		)
	);
	await context.close();
}

(async () => {
	const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
	for (const [name, run] of [
		['tray', tray],
		['mini player', miniPlayer]
	])
		await run(browser).catch((error) => check(name, false, String(error).split('\n')[0]));
	await browser.close();
	console.log(`\n${results.filter(Boolean).length}/${results.length}`);
	process.exit(results.every(Boolean) ? 0 : 1);
})();
