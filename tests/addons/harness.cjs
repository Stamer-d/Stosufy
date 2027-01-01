// The desktop app in a browser: Tauri's calls mocked, the device's saved data put there
// before the app starts, no network (or a mock of the Stosufy API, for the settings sync)
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:5289';
const API = 'https://api.stamer-d.de/v2/';
const OSU_TOKEN = 'https://osu.ppy.sh/oauth/token';
const USER = { id: 1, username: 'tester', avatar_url: null };

/** Runs in the page before the app: what the app asks Tauri for */
function tauri({ online, writes }) {
	let next = 1;
	// (with `writes`: the files written, by path, to look at and to read again)
	const written = (window.__written = {});
	const pathOf = (options) => decodeURIComponent(options?.headers?.path ?? '');
	window.__TAURI_INTERNALS__ = {
		metadata: {
			currentWindow: { label: 'main' },
			currentWebview: { label: 'main', windowLabel: 'main' }
		},
		// (the app's event listeners: window.__emit(event, payload) calls them, as Rust's emit)
		transformCallback: (callback) => {
			const id = next++;
			(window.__callbacks ??= {})[id] = callback;
			return id;
		},
		unregisterCallback() {},
		convertFileSrc: (path) => 'asset://' + path,
		async invoke(cmd, args, options) {
			if (cmd === 'plugin:event|listen') {
				((window.__listeners ??= {})[args.event] ??= []).push(args.handler);
				return next++;
			}
			// (what goes to the other windows and the tray: kept, and handed to a test's page for
			// them; window.__tray: the app has its icon there)
			if (cmd === 'plugin:event|emit_to') return void window.__toWindow?.(args);
			if (cmd === 'tray_available') return !!window.__tray;
			if (/^(tray_update|app_quit|main_show|mini_|plugin:window\|(hide|destroy|close)$)/.test(cmd))
				return void (window.__asked ??= []).push({ cmd, args });
			if (writes && cmd === 'plugin:path|join') return args.paths.join('/');
			if (writes && cmd === 'plugin:path|basename') return args.path.split('/').pop();
			if (cmd.startsWith('plugin:path|')) return '/home/tester';
			if (writes && cmd === 'plugin:fs|write_file') {
				written[pathOf(options)] = new Uint8Array(args);
				return null;
			}
			if (writes && cmd === 'plugin:fs|read_file' && written[args.path]) return written[args.path];
			if (cmd === 'plugin:fs|exists') return !!(writes && written[args.path]);
			if (cmd === 'plugin:opener|reveal_item_in_dir') return (window.__revealed = args.paths);
			if (cmd === 'plugin:opener|open_path') return void (window.__opened = args.path);
			if (cmd === 'copy_files') return void (window.__copied = args.paths);
			if (cmd === 'clipboard_link') return window.__clipboardLink ?? null;
			// (the cookies file: what a test put in window.__cookiesToAdd is chosen)
			if (cmd === 'cookies_info') return window.__cookies ?? null;
			if (cmd === 'cookies_add') return (window.__cookies = window.__cookiesToAdd ?? null);
			if (cmd === 'cookies_remove') return void (window.__cookies = null);
			if (writes && cmd === 'files_replace') {
				written[args.to] = written[args.from];
				delete written[args.from];
				return void (window.__replaced = args);
			}
			if (cmd === 'plugin:drag|start_drag') return void (window.__dragged = args.item);
			// (the system's file picker: what a test put in window.__pickable, read from there)
			if (cmd === 'files_pick') return window.__pickable ?? null;
			// (the computer's FFmpeg and yt-dlp: what a test put in window.__ffmpegStatus and
			// window.__ytdlp)
			if (cmd === 'ffmpeg_status') return window.__ffmpegStatus ?? null;
			const yt = window.__ytdlp;
			if (yt && cmd === 'ytdlp_status') return yt.status;
			// (downloaded the first time: how long it takes, when each started and ended)
			if (yt && (cmd === 'ytdlp_install' || cmd === 'deno_install')) {
				const times = ((yt.installs ??= {})[cmd] = { start: Date.now() });
				if (yt.installDelay) await new Promise((done) => setTimeout(done, yt.installDelay));
				times.end = Date.now();
				if (cmd === 'deno_install') return void (yt.denoInstalls = (yt.denoInstalls ?? 0) + 1);
				return 'installed';
			}
			// (what yt-dlp says it does, told as it would: yt.steps, one each yt.stepDelay ms)
			const tell = async (id, said) => {
				for (const progress of said ?? []) {
					await new Promise((done) => setTimeout(done, yt.stepDelay ?? 0));
					window.__emit('ytdlp-progress', { id, ...progress });
				}
			};
			if (yt && cmd === 'ytdlp_info') {
				(yt.looked ??= []).push({ url: args.url, cookies: args.cookies, whole: args.whole });
				await tell(
					args.id,
					yt.lookSteps?.map((step) => ({ phase: 'step', step }))
				);
				if (yt.locked?.includes(args.cookies))
					throw "Your browser's sign-in couldn't be read: close the browser and try again, or choose Firefox";
				// (an error, unless signed in as that error's browser wants)
				if (yt.errors?.[args.url] && yt.unlocks?.[args.url] !== args.cookies)
					throw yt.errors[args.url];
				return JSON.stringify((args.whole && yt.wholes?.[args.url]) || yt.infos[args.url]);
			}
			if (yt && cmd === 'ytdlp_cancel') return void yt.cancel?.(args.id);
			if (yt && cmd === 'ytdlp_download') {
				(yt.requests ??= []).push(args.request);
				if (yt.locked?.includes(args.request.cookies))
					throw "Your browser's sign-in couldn't be read: close the browser and try again, or choose Firefox";
				if (args.request.url === yt.slow)
					return new Promise(
						(resolve) => (yt.cancel = () => resolve({ files: [], cancelled: true }))
					);
				// (what goes wrong with it: one each time it's asked for, then it works)
				const wrong = yt.failures?.[args.request.url]?.shift();
				if (wrong) throw wrong;
				await tell(args.id, yt.progress);
				if (yt.hold) await new Promise((done) => setTimeout(done, yt.hold));
				// (a playlist's videos: as the playlist says)
				const info = yt.infos[args.request.url] ?? {
					title: yt.titles?.[args.request.url] ?? 'Untitled'
				};
				const ext = args.request.kind === 'audio' ? args.request.format : args.request.format;
				const path = `/home/tester/Stosufy/tmp/downloads/${args.id}/${info.title}.${ext}`;
				written[path] = new Uint8Array(yt.file ?? [1, 2, 3]);
				return {
					files: [{ path, size: written[path].length }],
					cancelled: false,
					error: yt.notes?.[args.request.url] ?? null
				};
			}
			if (writes && cmd === 'plugin:fs|rename') {
				written[args.newPath] = written[args.oldPath];
				delete written[args.oldPath];
				return null;
			}
			// (the computer's FFmpeg, where a test put window.__ffmpeg: its probe said, each run's
			// arguments kept, its output written, half-way told; a run stopped with ffmpeg_cancel)
			const ff = window.__ffmpeg;
			if (ff && cmd === 'ffmpeg_probe') return ff.probe;
			if (ff && cmd === 'ffmpeg_cancel') return void ff.cancel?.(args.id);
			if (ff && cmd === 'ffmpeg_run') {
				(ff.runs ??= []).push(args.args);
				window.__emit('ffmpeg-progress', { id: args.id, progress: 0.5 });
				const stopped = ff.hold
					? await new Promise((resolve) => {
							ff.cancel = () => resolve(true);
							setTimeout(() => resolve(false), ff.hold);
						})
					: false;
				if (stopped) return { code: 255, log: '', cancelled: true };
				if (ff.fail) return { code: 1, log: ff.fail, cancelled: false };
				written[args.args.at(-1)] = new Uint8Array([7, 7, 7, 7]);
				return { code: 0, log: '', cancelled: false };
			}
			if (writes && cmd === 'plugin:fs|stat' && written[args.path])
				return {
					isFile: true,
					size: written[args.path].length,
					mtime: null,
					atime: null,
					birthtime: null
				};
			if (writes && cmd === 'plugin:fs|remove') return null;
			if (cmd === 'files_read') {
				(window.__read ??= []).push(args.path);
				return new Uint8Array(window.__pickBytes[args.path]);
			}
			if (cmd === 'plugin:fs|read_dir') return [];
			if (cmd === 'plugin:fs|mkdir') return null;
			if (cmd.startsWith('plugin:fs|')) throw new Error('no file (mock)');
			return null;
		}
	};
	window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
	window.__emit = (event, payload) =>
		(window.__listeners?.[event] ?? []).forEach((handler) =>
			window.__callbacks[handler]?.({ event, id: 0, payload })
		);
	if (!online) Object.defineProperty(navigator, 'onLine', { get: () => false });
}

/**
 * The app, started. `stored`: the user data saved on the device ({ settings }), none for a
 * new user. `account`: the settings saved in the account ({ settings, updatedAt }, or null for
 * none yet), with which the app starts online and syncs; without it the app starts offline.
 * Returns the page, its errors, and what was saved to the account since (`sent`). `scale`: 2
 * for sharp pictures of it. `writes`: files written are kept (window.__written), not refused.
 * `allow`: the URLs that go out to the network (FFmpeg's core, say). `hang`: the URLs that never
 * answer (a connection dead since the computer slept). `expired`: the osu! token ran out (it's
 * renewed at the start). `renewal`: osu!'s answer to that (an HTTP status; 200: new tokens).
 * `apiStatus`: the API's answers (500 and up: it has trouble). `playlists`: the account's.
 * `lands`: the page the app starts on. `before`: runs in the page before the app.
 */
async function start(
	browser,
	{
		stored = null,
		account,
		scale = 1,
		writes = false,
		allow,
		hang,
		expired = false,
		renewal,
		apiStatus = 200,
		playlists,
		lands = 'home',
		before
	} = {}
) {
	const online = account !== undefined;
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: scale,
		permissions: ['clipboard-read', 'clipboard-write']
	});
	await context.addInitScript(tauri, { online, writes });
	if (before) await context.addInitScript(before);
	const sent = [];
	let remote = account ?? null;
	await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
		const request = route.request();
		// (no answer, ever)
		if (hang?.test(request.url())) return;
		if (allow?.test(request.url())) return route.continue();
		const headers = { 'access-control-allow-origin': '*' };
		if (renewal && request.url() === OSU_TOKEN) {
			const tokens = { access_token: 'renewed', refresh_token: 'next', expires_in: 86400 };
			return route.fulfill({ status: renewal, headers, json: renewal === 200 ? tokens : {} });
		}
		if (!online || request.url() !== API) return route.abort();
		if (apiStatus !== 200) return route.fulfill({ status: apiStatus, headers, body: 'Trouble' });
		const { query = '', variables = {} } = JSON.parse(request.postData() ?? '{}');
		let data = null;
		if (query.includes('getStosufyUser {'))
			data = { getStosufyUser: { stosufyId: 1, osuProfile: USER } };
		else if (playlists && query.includes('getStosufyPlaylists {'))
			data = { getStosufyPlaylists: playlists };
		else if (query.includes('getStosufySettings')) data = { getStosufySettings: remote };
		else if (query.includes('saveStosufySettings')) {
			remote = { settings: variables.settings, updatedAt: (remote?.updatedAt ?? 0) + 1 };
			sent.push(variables.settings);
			data = { saveStosufySettings: remote.updatedAt };
		}
		await route.fulfill({
			contentType: 'application/json',
			headers,
			body: JSON.stringify(data ? { data } : { errors: [{ message: 'Not in the mock' }] })
		});
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error.stack || error)));
	// (a page of the same origin first: the saved data has to be there before the app starts)
	await page.goto(BASE + '/logo.png');
	await page.evaluate(
		async ({ stored, user, expired }) => {
			localStorage.setItem('stosufy-last-user', JSON.stringify(user));
			const db = await new Promise((resolve, reject) => {
				const request = indexedDB.open('stosufy', 1);
				request.onupgradeneeded = () => request.result.createObjectStore('stores');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction('stores', 'readwrite');
			const keys = { access_token: 'token', refresh_token: 'refresh', sessionKey: '' };
			tx.objectStore('stores').put(
				{ ...keys, expiry_time: expired ? Date.now() - 1000 : Date.now() + 1e9 },
				'keyStore.json/store'
			);
			if (stored) tx.objectStore('stores').put(stored, 'userData.json/user');
			await new Promise((resolve) => (tx.oncomplete = resolve));
			db.close();
		},
		{ stored, user: USER, expired }
	);
	await page.goto(BASE + '/');
	await page.waitForURL(`**/${lands}`, { timeout: 60000 });
	if (lands === 'home')
		await page.waitForSelector('button[aria-label="Add-ons"]', { timeout: 60000 });
	return { page, context, errors, sent };
}

/** The settings saved on the device (the app saves a moment after a change) */
async function saved(page) {
	await page.waitForTimeout(1300);
	return page.evaluate(async () => {
		const db = await new Promise((resolve) => {
			const request = indexedDB.open('stosufy', 1);
			request.onsuccess = () => resolve(request.result);
		});
		return new Promise((resolve) => {
			const request = db.transaction('stores').objectStore('stores').get('userData.json/user');
			request.onsuccess = () => {
				db.close();
				resolve(request.result?.settings);
			};
		});
	});
}

module.exports = { chromium, start, saved, BASE };
