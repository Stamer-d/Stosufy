// The downloader's playlists: a video in a playlist (or all of it), each of a playlist's videos
// a download of its own in a folder named after it, a few at a time however many there are, a
// break where the site wants one, a channel, 5000 videos, and all of it kept for the next time.
const { chromium, start } = require('./harness.cjs');

const results = [];
function check(name, ok, detail = '') {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

const formats = (vcodec, heights) =>
	heights.map((height) => ({ height, fps: 30, vcodec, acodec: 'none', filesize: height * 50_000 }));

(async () => {
	const browser = await chromium.launch();
	const { page: list, errors: listErrors } = await start(browser, {
		stored: { settings: { addons: ['download'] }, currentQueue: null },
		writes: true
	});
	const LINK = 'https://www.youtube.com/watch?v=vid0001&list=PL9';
	const CHANNEL = 'https://www.youtube.com/@someone';
	const LOCKED = 'https://www.youtube.com/watch?v=vid0001&list=WL';
	const BIG = 'https://www.youtube.com/playlist?list=PL5000';
	const setUp = ({ LINK, CHANNEL, LOCKED, BIG, yt }) => {
		window.__ffmpegStatus = {
			supported: true,
			installed: true,
			downloadSize: 0,
			workDir: '/home/tester/Stosufy/tmp/media'
		};
		const titles = {};
		const videos = (count, from, name) =>
			Array.from({ length: count }, (_, i) => {
				const url = `https://www.youtube.com/watch?v=vid${String(from + i).padStart(4, '0')}`;
				titles[url] = `${name} ${i + 1}`;
				return { _type: 'url', url, title: titles[url], duration: 200 + i };
			});
		const of = (title, url, entries) => ({
			_type: 'playlist',
			title,
			extractor_key: 'YoutubeTab',
			webpage_url: url,
			entries
		});
		const video = {
			_type: 'video',
			title: 'Sound 1',
			duration: 200,
			extractor_key: 'Youtube',
			webpage_url: 'https://www.youtube.com/watch?v=vid0001',
			formats: yt
		};
		const songs = videos(7, 1, 'Sound');
		window.__ytdlp = {
			status: { supported: true, installed: true, denoSupported: true, denoInstalled: true },
			titles,
			infos: {
				[LINK]: video,
				[LOCKED]: video,
				[CHANNEL]: of('Someone', CHANNEL, [
					of('Videos', CHANNEL, videos(4, 100, 'Video')),
					of('Shorts', CHANNEL, videos(3, 200, 'Short'))
				]),
				[BIG]: of('5000 sounds', BIG, videos(5000, 1000, 'Big'))
			},
			wholes: { [LINK]: of('My sounds: one/two', LINK, songs) },
			hold: 150,
			failures: { [songs[1].url]: ['This video is private'] }
		};
		// (how many at once, at most)
		const invoke = window.__TAURI_INTERNALS__.invoke;
		window.__atOnce = { now: 0, most: 0 };
		window.__TAURI_INTERNALS__.invoke = async (cmd, ...rest) => {
			if (cmd === 'ytdlp_info' && rest[0].url === LOCKED && rest[0].whole)
				throw 'The playlist does not exist';
			if (cmd !== 'ytdlp_download') return invoke(cmd, ...rest);
			const count = window.__atOnce;
			count.most = Math.max(count.most, ++count.now);
			try {
				return await invoke(cmd, ...rest);
			} finally {
				count.now--;
			}
		};
	};
	const values = { LINK, CHANNEL, LOCKED, BIG, yt: formats('avc1.640028', [1080, 720]) };
	await list.evaluate(setUp, values);
	const paste = async (url) => {
		await list.fill('input[aria-label="Link"]', url);
		await list.press('input[aria-label="Link"]', 'Enter');
	};
	const section = list.locator('section[aria-label="What it is"]');
	const either = (name) =>
		list.locator(
			`[role="radiogroup"][aria-label="The video or its playlist"] [role="radio"]:has-text("${name}")`
		);
	const listRow = (title) => list.locator(`ul[aria-label="Downloads"] > li[aria-label="${title}"]`);
	const files = (folder) =>
		list.evaluate(
			(folder) =>
				Object.keys(window.__written)
					.filter((path) => path.startsWith(`/home/tester/Stosufy/Downloads/${folder}`))
					.map((path) => path.slice('/home/tester/Stosufy/Downloads/'.length))
					.sort(),
			folder
		);
	await list.click('header button[aria-label="Downloader"]');
	await list.waitForURL('**/addons/download');

	await paste(LINK);
	await section.locator('h2:has-text("Sound 1")').waitFor();
	check(
		'a video in a playlist: only the video at first, the playlist to choose',
		(await either('Only this video').getAttribute('aria-checked')) === 'true' &&
			(await either('Whole playlist').getAttribute('aria-checked')) === 'false'
	);
	await either('Whole playlist').click();
	await section.locator('h2:has-text("My sounds")').waitFor();
	check(
		'"Whole playlist": the playlist, with all its videos',
		/7 videos/.test(await section.innerText()) &&
			(await list.evaluate(() => window.__ytdlp.looked.at(-1).whole)) === true,
		await section.innerText()
	);
	// (chosen right after the link was typed: the typing doesn't take it back)
	await list.waitForTimeout(600);
	check(
		'…and it stays chosen',
		(await either('Whole playlist').getAttribute('aria-checked')) === 'true' &&
			(await section.locator('h2:has-text("My sounds")').count()) === 1
	);
	await either('Only this video').click();
	await section.locator('h2:has-text("Sound 1")').waitFor();
	check('…and back to only the video', true);
	await either('Whole playlist').click();
	await section.locator('h2:has-text("My sounds")').waitFor();
	await section.locator('[role="radio"]:has-text("Sound")').last().click();
	await section.locator('button:has-text("Download")').click();
	const mine = listRow('My sounds: one/two');
	await mine.locator('text=/of 7 done/').waitFor();
	check(
		'on the list as one, with how many are done and wait',
		(await list.locator('ul[aria-label="Downloads"] > li').count()) === 1 &&
			/waiting/.test(await mine.innerText()),
		await mine.innerText()
	);
	await mine.locator('button:has-text("Download the missing 1")').waitFor();
	const asked = await list.evaluate(() => window.__ytdlp.requests);
	check(
		'each video asked for on its own, the first one first, only its sound',
		asked.length === 7 &&
			asked.every((r, i) => r.url.endsWith(`vid000${i + 1}`) && !r.playlist && r.kind === 'audio'),
		JSON.stringify(asked.map((r) => r.url))
	);
	check(
		'three at a time, the others waited',
		(await list.evaluate(() => window.__atOnce.most)) === 3
	);
	let made = await files('My sounds');
	check(
		"all in a folder named after the playlist, numbered; the one that couldn't be: missing",
		made.length === 6 &&
			made[0] === 'My sounds_ one_two/001 Sound 1.mp3' &&
			made[1] === 'My sounds_ one_two/003 Sound 3.mp3',
		JSON.stringify(made)
	);
	await mine.locator('button[aria-expanded]').click();
	const videosOf = mine.locator('ul > li');
	check(
		'opened: its videos in order, why one failed',
		(await videosOf.count()) === 7 &&
			/Sound 1/.test(await videosOf.nth(0).innerText()) &&
			/This video is private/.test(await videosOf.nth(1).innerText()),
		await videosOf.nth(1).innerText()
	);
	await mine.locator('button:has-text("Download the missing 1")').click();
	await mine.locator('button:has-text("7 files")').waitFor();
	made = await files('My sounds');
	check('the missing one downloaded after all', made[1]?.endsWith('/002 Sound 2.mp3'));

	// A playlist that can't be opened: the video still there
	await paste(LOCKED);
	await section.locator('h2:has-text("Sound 1")').waitFor();
	await either('Whole playlist').click();
	await list.waitForSelector("text=Couldn't open the playlist: The playlist does not exist");
	check(
		"a playlist that can't be opened: said so, the video still there",
		(await section.locator('h2:has-text("Sound 1")').count()) === 1 &&
			(await either('Only this video').getAttribute('aria-checked')) === 'true'
	);

	// A channel: its videos and Shorts, not "2 videos"; YouTube wanting a break meanwhile
	await list.evaluate(() => {
		const busy = 'The site says too many downloads at once: wait a bit and try again';
		window.__ytdlp.failures = {
			'https://www.youtube.com/watch?v=vid0102': [busy],
			'https://www.youtube.com/watch?v=vid0101': [busy]
		};
	});
	await paste(CHANNEL);
	await section.locator('h2:has-text("Someone")').waitFor();
	check(
		'a channel: all its videos, of each of its tabs; no video to choose',
		/7 videos/.test(await section.innerText()) && (await either('Whole playlist').count()) === 0,
		await section.innerText()
	);
	await section.locator('button:has-text("Download")').click();
	const channel = listRow('Someone');
	await channel.locator('text=/wants a break after so many: goes on by itself at/').waitFor();
	check(
		'too many for the site: a break, nothing failed, the rest waits',
		/waiting/.test(await channel.innerText()) && !/failed/.test(await channel.innerText()),
		await channel.innerText()
	);
	await channel.locator('button:has-text("Go on now")').click();
	await channel.locator('button:has-text("7 files")').waitFor();
	check(
		'…then all of it',
		(await files('Someone')).length === 7,
		JSON.stringify(await files('Someone'))
	);

	// 5000: on the list at once, quick to use, stopped with what's done kept, and kept for
	// the next time
	await list.evaluate(() => (window.__ytdlp.hold = 20));
	await paste(BIG);
	await section.locator('h2:has-text("5000 sounds")').waitFor();
	check(
		'5000 videos: all of them chosen',
		/All 5000 videos/.test(await section.innerText()),
		await section.innerText()
	);
	await section.locator('button:has-text("Download")').click();
	const big = listRow('5000 sounds');
	await big.locator('text=/of 5000 done/').waitFor();
	await list.waitForFunction(
		() =>
			Number(
				document
					.querySelector('li[aria-label="5000 sounds"] [role="progressbar"]')
					?.getAttribute('aria-valuetext')
					?.split(' ')[0]
			) >= 60,
		null,
		{ timeout: 30000 }
	);
	const numbered = await files('5000 sounds');
	check(
		'numbered with four digits, in order in any file manager',
		numbered[0] === '5000 sounds/0001 Big 1.mp3',
		numbered[0]
	);
	const slowest = await list.evaluate(
		() =>
			new Promise((resolve) => {
				let most = 0;
				let last = performance.now();
				const until = last + 1500;
				const frame = (now) => {
					most = Math.max(most, now - last);
					last = now;
					if (now < until) requestAnimationFrame(frame);
					else resolve(most);
				};
				requestAnimationFrame(frame);
			})
	);
	check('5000 downloading: the app still moves', slowest < 400, `${Math.round(slowest)} ms`);
	await list.locator('button:has-text("Clear finished")').click();
	check(
		'"Clear finished" while it goes on: the playlist stays whole',
		/of 5000 done/.test(await big.innerText()),
		await big.innerText()
	);
	await big.locator('button[aria-expanded]').click();
	check('opened: the first of them, more to show', (await big.locator('ul > li').count()) === 51);
	const size = await list.evaluate(() => localStorage.getItem('stosufy-downloads').length);
	check('kept: small enough', size > 300_000 && size < 1_500_000, `${size}`);
	// (Stosufy closed and opened again: what's missing in one click)
	await list.evaluate(() => window.dispatchEvent(new Event('pagehide')));
	await list.goto('http://127.0.0.1:5289/');
	await list.waitForSelector('header button[aria-label="Downloader"]', { timeout: 60000 });
	await list.evaluate(setUp, values);
	await list.click('header button[aria-label="Downloader"]');
	await big.locator('button:has-text("Download the missing")').waitFor();
	check(
		'opened again: the playlist still there, the rest to go on with',
		Number((await big.innerText()).match(/missing (\d+)/)?.[1]) > 4000,
		await big.innerText()
	);
	await big.locator('button:has-text("Download the missing")').click();
	await big.locator('button[aria-label="Stop 5000 sounds"]').click();
	await big.locator('button[aria-label="Stop 5000 sounds"]').waitFor({ state: 'detached' });
	const before = await list.evaluate(() => window.__ytdlp.requests.length);
	await list.waitForTimeout(400);
	check(
		'stopped: nothing more downloaded',
		(await list.evaluate(() => window.__ytdlp.requests.length)) === before
	);
	check('no errors (playlists)', listErrors.length === 0, listErrors.join('\n'));
	await list.close();
	await browser.close();
	console.log(`\n${results.filter(Boolean).length}/${results.length}`);
	process.exit(results.every(Boolean) ? 0 : 1);
})().catch((error) => {
	console.error(error);
	process.exit(1);
});
