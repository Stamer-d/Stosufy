<script module>
	/** The links offered or used already (not offered again, also after leaving the page) */
	const used = new Set();
</script>

<script>
	// The downloader: a link pasted, what it is shown, then what's wanted of it (the video or
	// its sound, its format and quality, maybe only a part), and it's downloaded to
	// ~/Stosufy/Downloads, to be copied, dragged out, edited or converted from there. What was
	// chosen last is chosen again (where a link has it), else the best there is.
	import { onMount, tick } from 'svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { fade } from 'svelte/transition';
	import { showToast } from '#lib/stores/toast.ts';
	import { installedAddons } from '#lib/addons/store.ts';
	import { openFolder, reveal } from '../files/save.ts';
	import { handOver } from '../files/handoff.ts';
	import { PickedFile } from '../files/picked.ts';
	import { dragOut } from '../files/dragout.ts';
	import { clock } from '../files/time.ts';
	import { sizeText } from '../files/size.ts';
	import CopyButton from '../files/CopyButton.svelte';
	import Dropdown from '../files/Dropdown.svelte';
	import Toggle from '../files/Toggle.svelte';
	import { radioKeys } from '../files/radio.ts';
	import { ms } from '../files/motion.ts';
	import PartPicker from './PartPicker.svelte';
	import PlaylistRow from './PlaylistRow.svelte';
	import { ensureTools, isYouTube, lookUp, tools } from './ytdlp.ts';
	import { openedLinks, takeLink } from './opened.ts';
	import { sceneTitle } from './link.ts';
	import {
		FOLDER,
		addDownload,
		addPlaylist,
		checkFiles,
		clearFinished,
		downloads,
		removeDownload,
		retry,
		startReady,
		stop
	} from './jobs.ts';

	const OPTIONS_KEY = 'stosufy-download-options';
	const AUDIO_FORMATS = [
		{ value: 'mp3', label: 'MP3', hint: 'plays everywhere' },
		{ value: 'm4a', label: 'M4A · AAC', hint: 'small, good quality, Apple devices' },
		{ value: 'opus', label: 'Opus', hint: 'the best quality for its size' },
		{ value: 'flac', label: 'FLAC', hint: 'lossless, big' },
		{ value: 'wav', label: 'WAV', hint: 'lossless, uncompressed, biggest' },
		{ value: 'original', label: 'Original', hint: 'as it is there, not converted: fastest' }
	];
	/** The bitrates to choose from (where there are: not for lossless, nor as it is) */
	const KBPS = { mp3: [320, 256, 192, 128], m4a: [320, 256, 192, 128], opus: [192, 160, 128, 96] };
	/** A playlist's (its videos' qualities aren't known): at most that high */
	const HEIGHTS = [2160, 1440, 1080, 720, 480, 360];
	const AGENT = typeof navigator === 'undefined' ? '' : navigator.userAgent;
	const MAC = /Mac/i.test(AGENT);
	const WINDOWS = /Windows/i.test(AGENT);
	/**
	 * The browsers whose sign-in can be read here: on Windows only Firefox's (Chrome, Edge and
	 * the others lock theirs there, since 2024); on a Mac Safari's too
	 */
	const SIGN_INS = WINDOWS
		? ['Firefox']
		: [
				...(MAC ? ['Safari'] : []),
				'Chrome',
				'Firefox',
				'Edge',
				'Brave',
				'Opera',
				'Vivaldi',
				'Chromium'
			];
	const BROWSERS = [
		{ value: null, label: 'Not signed in', hint: 'enough for almost everything' },
		...SIGN_INS.map((name) => ({
			value: name.toLowerCase(),
			label: `As in ${name}`,
			hint: WINDOWS
				? 'for age-restricted or members-only videos (Chrome and Edge lock theirs on Windows: add a cookies file instead)'
				: 'for age-restricted or members-only videos'
		}))
	];
	/** Signed in with the cookies file added; adding one; forgetting it */
	const COOKIES_FILE = 'file';
	const ADD_FILE = 'add-file';
	const FORGET_FILE = 'forget-file';
	/** Its sign-in couldn't be read (the browser locks it, or isn't there) */
	const signInFailed = (message) => /sign-in couldn't be read|Full Disk Access/i.test(message);
	const PHASES = {
		Merger: 'Putting video and sound together',
		ExtractAudio: 'Making the sound file',
		FFmpegVideoRemuxer: 'Making it the format chosen',
		FFmpegVideoConvertor: 'Making it the format chosen',
		EmbedThumbnail: 'Adding its picture',
		Metadata: 'Adding its title',
		ModifyChapters: 'Taking out the sponsors',
		SponsorBlock: 'Finding the sponsors',
		FixupM3u8: 'Tidying it up',
		MoveFiles: 'Almost done',
		editing: 'Making it ready for Premiere'
	};
	/** What it does before the download (or while it looks at a link), said */
	const STEPS = {
		open: 'Opening the link',
		cookies: 'Reading your sign-in',
		page: 'Loading the page',
		challenge: "Solving YouTube's check",
		formats: 'Finding the qualities',
		start: 'Starting the download',
		cut: 'Cutting out the part',
		wait: 'Waiting a moment, as the site asks',
		sponsors: 'Finding the sponsors',
		whole: "YouTube didn't give the part whole on its own: getting all of it, to cut it out here"
	};

	function load() {
		const fallback = {
			tab: 'video',
			codec: 'h264',
			height: null,
			audioFormat: 'mp3',
			audioKbps: null,
			sponsorblock: true,
			exactCuts: false,
			cookies: null
		};
		try {
			const stored = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? '{}');
			// (as it was kept before: "kind", and MP4 or "Best quality")
			if (stored.kind && !stored.tab) stored.tab = stored.kind;
			if (stored.videoFormat && !stored.codec)
				stored.codec = stored.videoFormat === 'mkv' ? 'any' : 'h264';
			const { tab, codec, height, audioFormat, audioKbps, sponsorblock, exactCuts, cookies } = {
				...fallback,
				...stored
			};
			// (a browser whose sign-in can't be read here: none)
			const browser =
				cookies === COOKIES_FILE || BROWSERS.some((option) => option.value === cookies)
					? cookies
					: null;
			return {
				tab,
				codec,
				height,
				audioFormat,
				audioKbps,
				sponsorblock,
				exactCuts,
				cookies: browser
			};
		} catch {
			return fallback;
		}
	}
	let options = $state(load());
	$effect(() => {
		const value = JSON.stringify(options);
		try {
			localStorage.setItem(OPTIONS_KEY, value);
		} catch {
			// (only a convenience)
		}
	});

	let link = $state('');
	/** @type {{ state: 'idle' | 'loading' | 'ready' | 'failed', info?: import('./ytdlp.ts').LinkInfo, error?: string }} */
	let found = $state({ state: 'idle' });
	let part = $state({ on: false, start: 0, end: 0 });
	/** The file's name, without its extension (empty: the video's title) */
	let fileName = $state('');
	/** @type {HTMLButtonElement | undefined} */
	let downloadButton = $state();
	/** The sign-in of the browser chosen couldn't be read: looked at (and downloaded) without it */
	let signedOut = $state('');
	/** Which of a playlist's videos (null: all) */
	let items = $state(null);
	/** Of a link to a video in a playlist: the playlist, not only the video */
	let whole = $state(false);
	/** What was looked at last: the link, or the playlist it's in */
	let looked = '';
	const lookOf = (url, all) => (all ? `${url} (playlist)` : url);

	/** The scenes on the list, to be started */
	let readyCount = $derived($downloads.filter((job) => job.status === 'ready').length);
	let canEdit = $derived($installedAddons.some((addon) => addon.id === 'edit'));
	let canConvert = $derived($installedAddons.some((addon) => addon.id === 'convert'));
	let info = $derived(found.info);
	let youtube = $derived(info ? isYouTube(info.url) : false);
	let playlist = $derived(info?.kind === 'playlist');
	/** The link's a video's in a playlist (or a mix): one or the other, to choose */
	let inPlaylist = $derived(isInPlaylist(link));

	/** The downloads as they're listed: each, or a playlist's together (in its order) */
	let rows = $derived.by(() => {
		/** @type {{ id: string, jobs: import('./jobs.ts').DownloadJob[], group: boolean }[]} */
		const all = [];
		const groups = new Map();
		for (const job of $downloads) {
			if (!job.group) {
				all.push({ id: job.id, jobs: [job], group: false });
				continue;
			}
			let row = groups.get(job.group.id);
			if (!row) {
				groups.set(job.group.id, (row = { id: job.group.id, jobs: [], group: true }));
				all.push(row);
			}
			row.jobs.push(job);
		}
		for (const row of groups.values()) row.jobs.sort((a, b) => a.group.index - b.group.index);
		return all;
	});

	// --- What's chosen: the last choice where this link has it, else the best -----------------

	/** Video or sound (a link with only sound: sound, without that being kept) */
	let tab = $derived(info?.video ? options.tab : 'audio');
	let choice = $derived(
		info?.videos.find((video) => video.id === options.codec) ?? info?.videos[0] ?? null
	);
	/** The best there is, made an MP4 for editing (Premiere, …): its size not known before */
	let editing = $derived(tab === 'video' && choice?.id === 'editing');
	/** The heights it comes in, in that codec (a playlist's: the usual ones, not known) */
	let qualities = $derived(
		choice?.qualities.length
			? choice.qualities
			: HEIGHTS.map((height) => ({ height, fps: 0, bytes: null }))
	);
	/** The height chosen last; else the highest under it; else the best (null) */
	let height = $derived.by(() => {
		const wanted = options.height;
		if (!wanted) return null;
		return (qualities.find((quality) => quality.height <= wanted) ?? null)?.height ?? null;
	});
	let kbpsChoices = $derived(KBPS[options.audioFormat] ?? []);
	let kbps = $derived(kbpsChoices.includes(options.audioKbps) ? options.audioKbps : null);

	/** The share of it that's downloaded (a part of it, or all) */
	let share = $derived(
		part.on && info?.duration ? Math.max(0, part.end - part.start) / info.duration : 1
	);
	const about = (bytes) => (bytes ? `≈ ${sizeText(Math.round(bytes * share))}` : '');
	const heightLabel = (h) => (h === 4320 ? '8K' : h === 2160 ? '4K' : `${h}p`);
	/** How big a video'd be, in a quality (its picture and its sound) */
	const videoBytes = (quality) => (quality?.bytes ? quality.bytes + (info?.audioBytes ?? 0) : null);
	/** How big the sound'd be, in a format at a bitrate (null: the best) */
	function audioBytes(format, rate) {
		const seconds = info?.duration ?? 0;
		if (format === 'original' || (!rate && (format === 'opus' || format === 'm4a')))
			return info?.audioBytes ?? null;
		if (!seconds) return null;
		if (rate) return (rate * 1000 * seconds) / 8;
		// (MP3 at its best, VBR V0: about 245 kbps)
		return format === 'mp3' ? (245 * 1000 * seconds) / 8 : null;
	}

	let videoOptions = $derived(
		(info?.videos ?? []).map((video) => ({
			value: video.id,
			label: video.label,
			hint: video.hint,
			side: playlist || video.id === 'editing' ? '' : about(videoBytes(video.qualities[0]))
		}))
	);
	let qualityOptions = $derived([
		{
			value: null,
			label: 'Best',
			hint: qualities[0] ? `the highest there is: ${heightLabel(qualities[0].height)}` : '',
			side: playlist || editing ? '' : about(videoBytes(qualities[0]))
		},
		...qualities.map((quality) => ({
			value: quality.height,
			label: `${heightLabel(quality.height)}${quality.fps > 30 ? quality.fps : ''}`,
			hint: playlist ? 'or the highest under it' : '',
			side: editing ? '' : about(videoBytes(quality))
		}))
	]);
	let audioOptions = $derived(
		AUDIO_FORMATS.map((format) => ({
			...format,
			side: playlist ? '' : about(audioBytes(format.value, null))
		}))
	);
	let kbpsOptions = $derived([
		{
			value: null,
			label: 'Best',
			hint: 'as good as it is there',
			side: playlist ? '' : about(audioBytes(options.audioFormat, null))
		},
		...kbpsChoices.map((rate) => ({
			value: rate,
			label: `${rate} kbps`,
			hint: rate >= 256 ? 'high' : rate >= 160 ? 'good' : 'smaller',
			side: playlist ? '' : about(audioBytes(options.audioFormat, rate))
		}))
	]);
	let itemOptions = $derived(
		playlist
			? [
					{ value: null, label: `All ${info.count || ''} videos`.replace('  ', ' ') },
					...[10, 25, 50, 100]
						.filter((n) => info.count > n)
						.map((n) => ({ value: `1-${n}`, label: `The first ${n}` })),
					{ value: '1', label: 'Only the first' }
				]
			: []
	);
	/** How big it'd be, all of it, for the download button */
	let total = $derived(
		!info || playlist || editing
			? ''
			: tab === 'video'
				? about(videoBytes(height ? qualities.find((q) => q.height === height) : qualities[0]))
				: about(audioBytes(options.audioFormat, kbps))
	);

	const isLink = (text) => /^https?:\/\/\S+$/i.test(text.trim());

	/** Where a link says to start (YouTube's and Twitch's "?t=1h2m3s", "&t=90", "#t=90"), s */
	function startIn(url) {
		try {
			const address = new URL(url);
			const value =
				address.searchParams.get('t') ??
				address.searchParams.get('start') ??
				new URLSearchParams(address.hash.slice(1)).get('t');
			if (!value) return 0;
			if (/^\d+(\.\d+)?s?$/.test(value)) return parseFloat(value);
			const parts = value.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
			return parts ? (+parts[1] || 0) * 3600 + (+parts[2] || 0) * 60 + (+parts[3] || 0) : 0;
		} catch {
			return 0;
		}
	}

	/** Where the link said to start (s; 0: it didn't) */
	let fromLink = $state(0);
	/** What it did so far, looking at the link (the last: what it does now) */
	let lookSteps = $state([]);
	/** A step of looking at a link (`wanted`), told (each once, in order) */
	const stepOf = (wanted) => (step) => {
		if (looked !== wanted || lookSteps.includes(step)) return;
		lookSteps = [...lookSteps, step];
	};

	/** A YouTube link to a video in a playlist ("watch?v=…&list=…"), not the playlist's own */
	function isInPlaylist(url) {
		if (!isLink(url) || !isYouTube(url.trim())) return false;
		const { searchParams, pathname } = new URL(url.trim());
		return !!searchParams.get('list') && pathname !== '/playlist';
	}

	/** A video in a playlist: only it, or all of the playlist, looked at */
	function chooseWhole(all) {
		if (all !== whole || found.state === 'failed') void look(link, all);
	}

	/** What a link is, looked at; `all`: the playlist its video is in */
	async function look(text = link, all = false) {
		const url = text.trim();
		const wanted = lookOf(url, all);
		// (looked at now: not once more, as only the video, for the typing before)
		clearTimeout(typing);
		if (!isLink(url) || wanted === looked) return;
		const before = all && found.state === 'ready' ? found : null;
		looked = wanted;
		whole = all;
		offered = null;
		used.add(url);
		found = { state: 'loading' };
		lookSteps = [];
		signedOut = '';
		fileName = '';
		try {
			let result;
			try {
				result = await lookUp(url, options.cookies, stepOf(wanted), all);
			} catch (error) {
				// (the browser's sign-in can't be read: without it, said so)
				if (!options.cookies || !signInFailed(String(error?.message ?? error))) throw error;
				if (looked !== wanted) return;
				result = await lookUp(url, null, stepOf(wanted), all);
				signedOut = (
					signIns.find((option) => option.value === options.cookies)?.label ?? 'the browser'
				).replace(/^As in /, '');
			}
			if (looked !== wanted) return;
			found = { state: 'ready', info: result };
			// (a link to a time in it: only the part from there, ready to be changed)
			const at = result.kind === 'video' ? startIn(url) : 0;
			fromLink = at > 0 && at < result.duration - 1 ? at : 0;
			part = { on: fromLink > 0, start: fromLink, end: result.duration };
			items = null;
		} catch (error) {
			if (looked !== wanted) return;
			const message = String(error?.message ?? error);
			if (message === 'Stopped') return;
			// (the playlist can't be opened, a private one, say: the video still can)
			if (before) {
				found = before;
				whole = false;
				looked = url;
				return warn(`Couldn't open the playlist: ${message}`);
			}
			found = { state: 'failed', error: message };
			looked = '';
		}
	}

	/** Signed in as in another browser: a link that couldn't be looked at, looked at again */
	function signIn(value) {
		if (value === ADD_FILE) return void addCookies();
		if (value === FORGET_FILE) return void forgetCookies();
		options.cookies = value;
		if (found.state === 'failed' && isLink(link)) void look(link, whole);
	}

	// --- A cookies file (exported from a browser, as cookies.txt): signed in with it --------

	/** @type {{ count: number, youtube: boolean, added: number } | null} */
	let cookiesFile = $state(null);

	/** Not signed in, the cookies file (if there's one) and adding one, the browsers */
	let signIns = $derived([
		BROWSERS[0],
		...(cookiesFile
			? [
					{
						value: COOKIES_FILE,
						label: 'Cookies file',
						hint: `${cookiesFile.count} cookies${cookiesFile.youtube ? '' : ', none of YouTube'} · added ${new Date(cookiesFile.added * 1000).toLocaleDateString()}`
					}
				]
			: []),
		{
			value: ADD_FILE,
			label: cookiesFile ? 'Another cookies file…' : 'Add a cookies file…',
			hint: 'a cookies.txt exported from your browser (with an extension like Get cookies.txt)'
		},
		...BROWSERS.slice(1),
		...(cookiesFile
			? [{ value: FORGET_FILE, label: 'Forget the cookies file', hint: 'not signed in with it' }]
			: [])
	]);

	async function loadCookies() {
		try {
			cookiesFile = await invoke('cookies_info');
		} catch {
			cookiesFile = null;
		}
		// (signed in with a file that isn't there any more: not)
		if (!cookiesFile && options.cookies === COOKIES_FILE) options.cookies = null;
	}

	async function addCookies() {
		try {
			const added = await invoke('cookies_add');
			if (!added) return;
			cookiesFile = added;
			options.cookies = COOKIES_FILE;
			showToast(
				added.youtube
					? `Cookies added: signed in with them`
					: 'Cookies added (none of YouTube in them)',
				'icon-[mingcute--check-circle-line]'
			);
			if (found.state === 'failed' && isLink(link)) {
				looked = '';
				void look(link, whole);
			}
		} catch (error) {
			showToast(String(error?.message ?? error), 'icon-[mingcute--warning-line]');
		}
	}

	async function forgetCookies() {
		try {
			await invoke('cookies_remove');
		} catch {
			// (gone already)
		}
		cookiesFile = null;
		if (options.cookies === COOKIES_FILE) options.cookies = null;
	}

	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let typing;
	function typed() {
		clearTimeout(typing);
		whole = false;
		if (!link.trim()) {
			found = { state: 'idle' };
			looked = '';
			return;
		}
		typing = setTimeout(() => look(), 450);
	}

	async function pasteLink() {
		try {
			const text = (await navigator.clipboard.readText()).trim();
			if (!isLink(text)) {
				showToast('No link on the clipboard', 'icon-[mingcute--warning-line]');
				return;
			}
			link = text;
			void look(text);
		} catch {
			showToast('Paste the link into the field (Ctrl+V)', 'icon-[mingcute--information-line]');
		}
	}

	function start() {
		if (!info) return;
		const audio = tab === 'audio';
		/** @type {[number, number][]} */
		const sections =
			part.on && !playlist && info.duration && (part.start > 0 || part.end < info.duration)
				? [[part.start, part.end]]
				: [];
		// (the name given; a playlist's videos keep their own)
		const title = (!playlist && fileName.replace(/\s+/g, ' ').trim()) || null;
		const { entries, ...snapshot } = $state.snapshot(info);
		const wanted = {
			audio,
			video: choice,
			height,
			sections,
			title,
			playlist,
			items,
			cookies: signedOut ? null : options.cookies
		};
		if (playlist && entries) {
			// (each of its videos a download of its own; "1-10", "1": the first ones)
			const count = items ? Number(items.split('-').at(-1)) : entries.length;
			addPlaylist(
				snapshot.title,
				entries.slice(0, count).map((entry, i) => {
					/** @type {import('./ytdlp.ts').LinkInfo} */
					const video = {
						...snapshot,
						...entry,
						kind: 'video',
						title: entry.title ?? `Video ${i + 1}`,
						count: 0,
						videos: choice ? [$state.snapshot(choice)] : []
					};
					return {
						info: video,
						request: requestOf(video, { ...wanted, playlist: false, items: null }),
						index: i + 1
					};
				})
			);
		} else addDownload(title ? { ...snapshot, title } : snapshot, requestOf(snapshot, wanted));
		// (ready for the next link)
		link = '';
		looked = '';
		whole = false;
		fileName = '';
		found = { state: 'idle' };
	}

	/**
	 * What's asked of yt-dlp: the video (in `video`'s codec, at most `height` high) or its
	 * sound, as chosen, maybe only its `sections`, named `title`
	 * @returns {import('./ytdlp.ts').DownloadRequest}
	 */
	function requestOf(info, { audio, video, height, sections, title, playlist, items, cookies }) {
		// (for editing: the best there is, whatever its codec)
		const forEditing = !audio && video?.id === 'editing';
		return {
			url: info.url,
			kind: /** @type {'audio' | 'video'} */ (audio ? 'audio' : 'video'),
			format: audio ? options.audioFormat : (video?.container ?? 'mp4'),
			codec: audio ? null : video && video.id !== 'editing' ? video.id : 'any',
			height: audio ? null : height,
			audioKbps: audio ? kbps : null,
			sections,
			exactCuts: options.exactCuts,
			editing: forEditing,
			sponsorblock: isYouTube(info.url) && options.sponsorblock && !sections.length,
			playlist,
			playlistItems: playlist ? items : null,
			cookies,
			fileName: title
		};
	}

	// --- A download link opened (stosufynew://download?…, see link.ts): its video looked at,
	// its part and the file's name filled in, ready to be downloaded (with Download, or Enter)

	let takingLinks = false;
	const warn = (message) => showToast(message, 'icon-[mingcute--warning-line]', 6000);

	async function takeLinks() {
		if (takingLinks) return;
		takingLinks = true;
		try {
			for (let next = takeLink(); next; next = takeLink()) await fromOpenedLink(next);
		} finally {
			takingLinks = false;
		}
	}

	/** @param {import('./opened.ts').OpenedLink} wanted */
	async function fromOpenedLink(wanted) {
		if (wanted.scenes?.length) return fromScenes(wanted);
		clearTimeout(typing);
		offered = null;
		link = wanted.url;
		// (looked at again, also if it's the link that's there already)
		looked = '';
		await look(wanted.url);
		// (another link typed in meanwhile: that one's looked at, not this one)
		if (link !== wanted.url) return;
		if (found.state === 'failed') return warn(`Couldn't open the link: ${found.error}`);
		if (found.state !== 'ready' || !found.info || looked !== wanted.url) return;
		const video = found.info;
		if (video.kind === 'playlist') return warn("That link is a playlist's: it needs one video");
		fileName = wanted.title ?? '';
		// (the video, not only its sound, whatever was chosen last)
		if (video.video) options.tab = 'video';
		// The part where the link says, within the video (none asked for: where the video's own
		// link says to start, "?t=…", as for any link)
		const length = video.duration;
		if (wanted.start !== null || wanted.end !== null) {
			const from = Math.min(wanted.start ?? 0, length);
			const to = Math.min(wanted.end ?? length, length);
			if (!length) warn("The video's length isn't known, so its part can't be chosen: all of it");
			else if (!(to > from)) warn(`The part isn't in the video (it's ${short(length)} long)`);
			else part = { on: from > 0 || to < length, start: from, end: to };
		}
		await tick();
		downloadButton?.focus();
	}

	/** Looked at, without the browser's sign-in if that can't be read */
	async function lookAt(url) {
		try {
			return await lookUp(url, options.cookies);
		} catch (error) {
			if (!options.cookies || !signInFailed(String(error?.message ?? error))) throw error;
			return lookUp(url, null);
		}
	}

	/** Scenes being put on the list (how many) */
	let gettingScenes = $state(0);

	/**
	 * A clip of several scenes: each one's own download on the list, named after the title with
	 * its number, as chosen last (format, quality), not started: checked, then started by hand
	 */
	async function fromScenes(wanted) {
		const count = wanted.scenes.length;
		gettingScenes = count;
		/** @type {Map<string, Promise<import('./ytdlp.ts').LinkInfo>>} (each video looked at once) */
		const infos = new Map();
		/** @type {[import('./ytdlp.ts').LinkInfo, import('./ytdlp.ts').DownloadRequest][]} */
		const ready = [];
		try {
			for (const [i, scene] of wanted.scenes.entries()) {
				const name = `Scene ${i + 1}`;
				if (!infos.has(scene.url)) infos.set(scene.url, lookAt(scene.url));
				let video;
				try {
					video = $state.snapshot(await infos.get(scene.url));
				} catch (error) {
					warn(`${name}: couldn't open its video (${error?.message ?? error})`);
					continue;
				}
				if (video.kind === 'playlist' || video.live) {
					warn(`${name}: its video can't be downloaded (a playlist, or live)`);
					continue;
				}
				const length = video.duration;
				const end = length ? Math.min(scene.end, length) : scene.end;
				if (!(end > scene.start)) {
					warn(`${name} isn't in its video (it's ${short(length)} long)`);
					continue;
				}
				const sections = length && scene.start <= 0 && end >= length ? [] : [[scene.start, end]];
				// (as chosen last: the codec where the video has it, else its first; the height
				// chosen, else the highest under it)
				const audio = !video.video;
				const choice = video.videos.find((v) => v.id === options.codec) ?? video.videos[0] ?? null;
				const heights = choice?.qualities.length
					? choice.qualities
					: HEIGHTS.map((height) => ({ height }));
				const height = options.height
					? (heights.find((quality) => quality.height <= options.height)?.height ?? null)
					: null;
				const title = sceneTitle(wanted.title, i, count);
				ready.push([
					title ? { ...video, title } : video,
					requestOf(video, {
						audio,
						video: choice,
						height,
						sections,
						title,
						playlist: false,
						items: null,
						cookies: options.cookies
					})
				]);
			}
		} finally {
			gettingScenes = 0;
		}
		// (on the list in their order, the first on top: the newest is put first)
		for (const [video, request] of [...ready].reverse()) addDownload(video, request, true);
		const added = ready.length;
		if (added)
			showToast(
				`${added} ${added === 1 ? 'scene' : 'scenes'} on the list: check, then download`,
				'icon-[mingcute--scissors-line]',
				5000
			);
	}

	/** A scene on the list, changed: filled in above (and off the list), as a link would */
	function changeScene(job) {
		const [from, to] = job.request.sections[0] ?? [null, null];
		removeDownload(job.id);
		void fromOpenedLink({
			url: job.request.url,
			start: from,
			end: to,
			title: job.request.fileName ?? null,
			scenes: [],
			at: Date.now()
		});
	}

	$effect(() => {
		if ($openedLinks.length) void takeLinks();
	});

	async function show(path) {
		try {
			await (path ? reveal(path) : openFolder(FOLDER));
		} catch {
			showToast("Couldn't open the folder", 'icon-[mingcute--warning-line]');
		}
	}

	/** What was downloaded, for the editor or the converter (read where it is) */
	const asFiles = (job) =>
		job.saved.map((file) => new PickedFile(file.path, file.name.split('/').pop(), file.size));

	const short = (seconds) => clock(seconds).replace(/\.\d$/, '');

	function summary(job) {
		const r = job.request;
		const video = r.editing
			? 'MP4 for Premiere'
			: (job.info.videos.find((v) => v.id === r.codec)?.label ?? r.format.toUpperCase());
		const what =
			r.kind === 'audio'
				? `${AUDIO_FORMATS.find((f) => f.value === r.format)?.label ?? r.format}${r.audioKbps ? ` · ${r.audioKbps} kbps` : ''}`
				: `${video}${r.height ? ` · ${heightLabel(r.height)}` : ''}`;
		const cut = r.sections.length ? ` · ${short(r.sections[0][0])}–${short(r.sections[0][1])}` : '';
		const videos = !r.playlist
			? ''
			: r.playlistItems === '1'
				? ' · the first video'
				: r.playlistItems
					? ` · the first ${r.playlistItems.slice(2)} videos`
					: ` · ${job.info.count} videos`;
		return `${what}${cut}${videos}`;
	}

	/** What a download is doing now */
	function doing(job) {
		const of = job.count > 1 && job.index ? `Video ${job.index} of ${job.count}` : '';
		// (downloaded, made an MP4 for editing: how far)
		if (job.phase === 'editing')
			return [
				of,
				`${PHASES.editing}${job.percent === null ? '…' : ` · ${Math.round(job.percent)}%`}`
			]
				.filter(Boolean)
				.join(' · ');
		if (job.phase !== 'download') return `${PHASES[job.phase] ?? 'Finishing'}…`;
		// (a part: FFmpeg cuts it out of the stream, as fast as it says)
		if (job.step === 'cut')
			return [
				of,
				job.percent === null
					? 'Cutting out the part…'
					: `Cutting out the part · ${Math.round(job.percent)}%`,
				job.speed && `${job.speed.replace(/x$/, '×')} speed`
			]
				.filter(Boolean)
				.join(' · ');
		if (job.percent === null)
			return [of, `${STEPS[job.step] ?? 'Starting'}…`].filter(Boolean).join(' · ');
		const what =
			job.request.kind === 'video' && job.stream === 'audio'
				? 'Downloading the sound'
				: 'Downloading';
		return [of, `${what} · ${Math.round(job.percent)}%`, job.speed, job.eta && `${job.eta} left`]
			.filter(Boolean)
			.join(' · ');
	}

	// --- A link on the clipboard: offered (not used until it's clicked) ----------------------

	/** @type {string | null} */
	let offered = $state(null);

	async function offerClipboard() {
		if (link.trim() || found.state !== 'idle') return;
		try {
			const text = await invoke('clipboard_link');
			if (typeof text !== 'string' || !isLink(text) || used.has(text.trim())) return;
			if (!link.trim() && found.state === 'idle') offered = text.trim();
		} catch {
			// (no clipboard here: nothing offered)
		}
	}

	function useOffered() {
		if (!offered) return;
		link = offered;
		void look(offered);
	}

	function dismissOffered() {
		if (offered) used.add(offered);
		offered = null;
	}

	/** A link, short: its site and the start of its path */
	function shortLink(url) {
		try {
			const address = new URL(url);
			const rest = address.pathname + address.search;
			return `${address.hostname.replace(/^www\./, '')}${rest.length > 32 ? `${rest.slice(0, 31)}…` : rest}`;
		} catch {
			return url;
		}
	}

	onMount(() => {
		void ensureTools();
		void checkFiles();
		void loadCookies();
		void offerClipboard();
		// (copied in the browser, back in Stosufy: offered then)
		const focused = () => void offerClipboard();
		window.addEventListener('focus', focused);
		return () => window.removeEventListener('focus', focused);
	});
</script>

<div class="relative min-h-full pb-12">
	<!-- Header -->
	<div class="relative">
		<div class="absolute inset-0 overflow-hidden">
			<div
				class="absolute inset-0 opacity-60"
				style="background: linear-gradient(120deg, #e11d48, #7c3aed 55%, transparent)"
			></div>
			<div class="absolute inset-0 bg-gradient-to-t from-panel via-panel/30 to-transparent"></div>
		</div>
		<div class="relative px-8 pt-7 pb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
			<div class="min-w-0">
				<h1 class="flex items-center gap-2.5 text-3xl font-extrabold tracking-tight">
					<span class="icon-[mingcute--download-3-line] size-8"></span>Downloader
				</h1>
				<p class="mt-1 text-sm text-white/70">
					YouTube, Twitch and many more: a video, its sound, just a part, or a whole playlist.
				</p>
				{#if $tools.status === 'downloading' || $tools.denoDownloading}
					<!-- (the first time: all it needs, downloaded at once) -->
					<div class="mt-2 w-72 max-w-full" role="status">
						<p class="flex items-center gap-1.5 text-xs font-semibold text-rose-100">
							<span class="icon-[mingcute--loading-line] size-3.5 animate-spin"></span>
							{$tools.status === 'downloading'
								? 'Getting ready, the first time only'
								: 'Getting YouTube support ready'}
							<span class="ml-auto tabular-nums text-rose-100/80">
								{Math.round($tools.received / 1e6)} of {Math.round($tools.total / 1e6)} MB
							</span>
						</p>
						<div
							class="mt-1 h-1 rounded-full bg-white/15 overflow-hidden"
							role="progressbar"
							aria-label="Getting ready"
							aria-valuemin="0"
							aria-valuemax="100"
							aria-valuenow={Math.round($tools.progress * 100)}
						>
							<div
								class="h-full rounded-full bg-rose-300 transition-[width] duration-300"
								style="width: {$tools.progress * 100}%"
							></div>
						</div>
					</div>
				{:else if $tools.status === 'failed' || $tools.status === 'unavailable'}
					<p class="mt-2 flex items-center gap-1.5 text-xs text-red-200">
						<span class="icon-[mingcute--warning-line] size-3.5"></span>
						{$tools.status === 'unavailable'
							? "There's no downloader for this computer"
							: `The downloader couldn't be set up: ${$tools.error}`}
						{#if $tools.status === 'failed'}
							<button class="font-semibold underline cursor-pointer" onclick={() => ensureTools()}>
								Try again
							</button>
						{/if}
					</p>
				{/if}
			</div>
			<div class="flex flex-wrap items-center gap-2">
				<Dropdown
					label="Signed in as"
					icon="icon-[mingcute--user-3-line]"
					options={signIns}
					value={options.cookies}
					onchange={signIn}
				/>
				<button
					class="h-10 px-3 flex items-center gap-1.5 rounded-lg bg-secondary-300 hover:bg-secondary-400 text-sm font-medium cursor-pointer transition"
					title="Where the downloads are: Stosufy/Downloads"
					onclick={() => show()}
				>
					<span class="icon-[mingcute--folder-open-line] size-4 text-white/55"></span>
					Open folder
				</button>
			</div>
		</div>
	</div>

	<div class="px-8 pt-3 flex flex-col gap-4">
		<!-- The link -->
		<div
			class="flex items-center gap-2 p-2 pl-4 rounded-2xl bg-white/[0.05] ring-1 ring-white/10 focus-within:ring-rose-300/60 transition"
		>
			<span class="icon-[mingcute--link-line] size-5 text-white/50 shrink-0"></span>
			<input
				class="flex-1 min-w-0 h-10 bg-transparent text-base outline-none placeholder:text-white/35"
				placeholder="Paste a link from YouTube, Twitch, TikTok, SoundCloud, X, …"
				aria-label="Link"
				bind:value={link}
				oninput={typed}
				onkeydown={(event) => event.key === 'Enter' && look(link, whole)}
				onpaste={(event) => {
					const text = event.clipboardData?.getData('text') ?? '';
					if (isLink(text)) setTimeout(() => look(text));
				}}
			/>
			{#if found.state === 'loading'}
				<span class="icon-[mingcute--loading-line] size-5 text-white/60 animate-spin shrink-0"
				></span>
			{/if}
			<button
				class="h-10 px-4 flex items-center gap-1.5 rounded-xl text-sm font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition shrink-0"
				onclick={pasteLink}
			>
				<span class="icon-[mingcute--clipboard-line] size-4"></span>
				Paste
			</button>
		</div>

		{#if offered && found.state === 'idle' && !link.trim()}
			<div
				class="-mt-1 flex flex-wrap items-center gap-2 text-sm"
				role="group"
				aria-label="Link on the clipboard"
				in:fade={{ duration: ms(120) }}
			>
				<span class="icon-[mingcute--clipboard-line] size-4 text-white/55 shrink-0"></span>
				<span class="text-white/55">On the clipboard:</span>
				<button
					class="h-8 max-w-full px-3 flex items-center gap-1.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-100 font-semibold cursor-pointer transition"
					title={offered}
					onclick={useOffered}
				>
					<span class="truncate">{shortLink(offered)}</span>
					<span class="shrink-0 text-rose-200/80">· Use it</span>
				</button>
				<button
					class="size-7 grid place-items-center rounded-full text-white/55 hover:text-white hover:bg-white/10 cursor-pointer transition"
					aria-label="Not this link"
					title="Not this link"
					onclick={dismissOffered}
				>
					<span class="icon-[mingcute--close-line] size-3.5"></span>
				</button>
			</div>
		{/if}

		{#if found.state === 'failed'}
			<p class="flex items-center gap-1.5 text-sm text-red-300" in:fade={{ duration: ms(120) }}>
				<span class="icon-[mingcute--warning-line] size-4 shrink-0"></span>
				{found.error}
			</p>
		{:else if found.state === 'loading'}
			<!-- What it did so far, and what it does now -->
			<ol
				class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
				aria-label="Looking at the link"
				aria-live="polite"
			>
				{#each lookSteps.length ? lookSteps : ['open'] as step, i (step)}
					{@const now = i === Math.max(lookSteps.length, 1) - 1}
					<li
						class="flex items-center gap-1.5 {now ? 'text-white/75' : 'text-white/40'}"
						in:fade={{ duration: ms(120) }}
					>
						{#if now}
							<span class="icon-[mingcute--loading-line] size-3.5 animate-spin shrink-0"></span>
							{STEPS[step] ?? 'Looking at the link'}…
						{:else}
							<span class="icon-[mingcute--check-line] size-3.5 text-emerald-300/70 shrink-0"
							></span>
							{STEPS[step] ?? step}
						{/if}
					</li>
				{/each}
			</ol>
		{:else if found.state === 'ready' && info}
			<!-- What it is, and what's wanted of it -->
			<section
				class="flex flex-col gap-4 p-4 rounded-2xl bg-white/[0.04] ring-1 ring-white/5"
				aria-label="What it is"
				in:fade={{ duration: ms(120) }}
			>
				<div class="flex gap-4 min-w-0">
					<div
						class="w-40 aspect-video shrink-0 rounded-lg bg-black/40 overflow-hidden grid place-items-center"
					>
						{#if info.thumbnail}
							<img
								src={info.thumbnail}
								alt=""
								class="size-full object-cover"
								referrerpolicy="no-referrer"
							/>
						{:else}
							<span class="icon-[mingcute--video-line] size-8 text-white/30"></span>
						{/if}
					</div>
					<div class="min-w-0">
						<p class="text-xs font-bold uppercase tracking-wide text-rose-200/80">
							{info.site}{playlist ? ' · Playlist' : ''}{info.live ? ' · Live' : ''}
						</p>
						<h2 class="text-lg font-bold leading-snug line-clamp-2" title={info.title}>
							{info.title}
						</h2>
						<p class="mt-0.5 text-sm text-white/60">
							{[
								info.uploader,
								playlist ? `${info.count} videos` : info.duration ? short(info.duration) : null
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
						{#if signedOut}
							<p class="mt-1 flex items-center gap-1 text-xs text-amber-200">
								<span class="icon-[mingcute--information-line] size-3.5 shrink-0"></span>
								{signedOut}'s sign-in couldn't be read: without it
							</p>
						{/if}
					</div>
				</div>

				{#if inPlaylist}
					<div
						class="self-start h-10 p-1 flex rounded-lg bg-secondary-300"
						role="radiogroup"
						aria-label="The video or its playlist"
						use:radioKeys
					>
						{#each [[false, 'Only this video', 'icon-[mingcute--video-line]'], [true, 'Whole playlist', 'icon-[mingcute--playlist-line]']] as [all, text, icon] (all)}
							<button
								class="px-3 flex items-center gap-1.5 rounded-md text-sm font-bold cursor-pointer transition {whole ===
								all
									? 'bg-white text-black'
									: 'text-white/70 hover:text-white hover:bg-white/10'}"
								role="radio"
								aria-checked={whole === all}
								tabindex={whole === all ? 0 : -1}
								onclick={() => chooseWhole(all)}
							>
								<span class="{icon} size-4"></span>
								{text}
							</button>
						{/each}
					</div>
				{/if}

				{#if info.live}
					<p class="flex items-center gap-1.5 text-sm text-amber-200">
						<span class="icon-[mingcute--information-line] size-4"></span>
						It's live right now: it can be downloaded once the stream has ended.
					</p>
				{:else}
					<div class="flex flex-wrap items-center gap-2">
						<div
							class="h-10 p-1 flex rounded-lg bg-secondary-300"
							role="radiogroup"
							aria-label="What"
							use:radioKeys
						>
							{#each [['video', 'Video', 'icon-[mingcute--video-line]'], ['audio', 'Sound', 'icon-[mingcute--music-2-line]']] as [id, text, icon] (id)}
								<button
									class="px-3 flex items-center gap-1.5 rounded-md text-sm font-bold cursor-pointer transition disabled:opacity-35 disabled:cursor-default {tab ===
									id
										? 'bg-white text-black'
										: 'text-white/70 hover:text-white enabled:hover:bg-white/10'}"
									role="radio"
									aria-checked={tab === id}
									tabindex={tab === id ? 0 : -1}
									disabled={id === 'video' && !info.video}
									title={id === 'video' && !info.video ? 'There is only sound here' : ''}
									onclick={() => (options.tab = id)}
								>
									<span class="{icon} size-4"></span>
									{text}
								</button>
							{/each}
						</div>
						{#if tab === 'video'}
							<Dropdown
								label="Video format"
								icon="icon-[mingcute--film-line]"
								sideOnButton={false}
								options={videoOptions}
								value={choice?.id}
								onchange={(value) => (options.codec = value)}
							/>
							<Dropdown
								label="Quality"
								icon="icon-[mingcute--sparkles-line]"
								options={qualityOptions}
								value={height}
								onchange={(value) => (options.height = value)}
							/>
						{:else}
							<Dropdown
								label="Sound format"
								icon="icon-[mingcute--music-2-line]"
								sideOnButton={!kbpsChoices.length}
								options={audioOptions}
								value={options.audioFormat}
								onchange={(value) => (options.audioFormat = value)}
							/>
							{#if kbpsChoices.length}
								<Dropdown
									label="Sound quality"
									icon="icon-[mingcute--sparkles-line]"
									options={kbpsOptions}
									value={kbps}
									onchange={(value) => (options.audioKbps = value)}
								/>
							{/if}
						{/if}
						{#if playlist}
							<Dropdown
								label="Which videos"
								icon="icon-[mingcute--playlist-line]"
								options={itemOptions}
								value={items}
								onchange={(value) => (items = value)}
							/>
						{/if}
					</div>

					{#if !playlist}
						<!-- (empty: the video's title; a download link fills it in) -->
						<label
							class="h-10 px-3 flex items-center gap-2 rounded-lg bg-secondary-300 ring-1 ring-transparent focus-within:ring-rose-300/60 transition"
						>
							<span class="icon-[mingcute--file-line] size-4 text-white/55 shrink-0"></span>
							<span class="text-sm text-white/55 shrink-0">File name</span>
							<input
								class="flex-1 min-w-0 h-full bg-transparent text-sm outline-none placeholder:text-white/35"
								placeholder={info.title}
								maxlength="200"
								bind:value={fileName}
								onkeydown={(event) => event.key === 'Enter' && start()}
							/>
						</label>
					{/if}

					<div class="flex flex-wrap items-center gap-2">
						{#if !playlist && info.duration}
							<Toggle
								label="Only a part"
								icon="icon-[mingcute--scissors-line]"
								pressed={part.on}
								title="Only the part chosen is downloaded"
								onclick={() => (part.on = !part.on)}
							/>
							{#if part.on}
								<Toggle
									label="Exact cut"
									pressed={options.exactCuts}
									title={editing
										? 'Exactly where chosen, made ready for Premiere as it is cut. Off: cut at the nearest keyframe (fast, may start a few seconds early), made ready after'
										: 'Exactly where chosen (its picture made again: slower). Off: at the nearest keyframe, as fast as it gets, in the original quality'}
									onclick={() => (options.exactCuts = !options.exactCuts)}
								/>
							{/if}
						{/if}
						{#if youtube && !part.on}
							<Toggle
								label="Skip sponsors"
								icon="icon-[mingcute--forward-line]"
								pressed={options.sponsorblock}
								title="SponsorBlock: sponsors, self-promotion and reminders to subscribe taken out"
								onclick={() => (options.sponsorblock = !options.sponsorblock)}
							/>
						{/if}
						<button
							class="ml-auto h-11 px-6 flex items-center gap-2 rounded-full text-base font-bold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
							bind:this={downloadButton}
							onclick={() => start()}
						>
							<span class="icon-[mingcute--download-3-line] size-5"></span>
							Download
							{#if total}
								<span class="text-sm font-semibold text-white tabular-nums">{total}</span>
							{/if}
						</button>
					</div>
					{#if editing}
						<p class="-mt-1 flex items-center gap-1.5 text-xs text-white/55">
							<span class="icon-[mingcute--information-line] size-3.5 shrink-0"></span>
							The best quality there is, made once into an MP4 Premiere plays smoothly (H.264, a steady
							frame rate): nothing to convert after.
						</p>
					{/if}
					{#if part.on && !playlist && info.duration}
						<PartPicker duration={info.duration} bind:start={part.start} bind:end={part.end} />
					{/if}
				{/if}
			</section>
		{:else if !$downloads.length}
			<div class="flex flex-col items-center gap-2 py-12 text-center text-white/50">
				<span class="icon-[mingcute--download-3-line] size-10"></span>
				<p class="text-lg font-semibold text-white/80">Paste a link to start</p>
				<p class="text-sm">
					A whole video, only its sound, or just the part of a long stream you want.
				</p>
			</div>
		{/if}

		{#if gettingScenes}
			<p class="flex items-center gap-1.5 text-sm text-white/70" role="status">
				<span class="icon-[mingcute--loading-line] size-4 animate-spin shrink-0"></span>
				Getting {gettingScenes === 1 ? 'the scene' : `the ${gettingScenes} scenes`} ready…
			</p>
		{/if}

		<!-- The downloads -->
		{#if $downloads.length}
			<div class="flex items-center justify-between mt-2">
				<h2 class="text-sm font-bold uppercase tracking-wide text-white/50">Downloads</h2>
				<div class="flex items-center gap-1">
					{#if readyCount > 1}
						<button
							class="h-8 px-3 flex items-center gap-1.5 rounded-full text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer transition"
							onclick={() => startReady()}
						>
							<span class="icon-[mingcute--download-3-line] size-4"></span>
							Download all {readyCount}
						</button>
					{/if}
					{#if $downloads.some((job) => job.status === 'done' || job.status === 'failed')}
						<button
							class="h-8 px-3 rounded-full text-sm font-semibold text-white/50 hover:text-white hover:bg-white/10 cursor-pointer transition"
							onclick={clearFinished}
						>
							Clear finished
						</button>
					{/if}
				</div>
			</div>
			<ul class="flex flex-col gap-2" aria-label="Downloads">
				{#each rows as { id, jobs, group } (id)}
					{#if group}
						<PlaylistRow
							{id}
							{jobs}
							summary={summary(jobs[0])}
							{row}
							onshow={show}
							onconvert={canConvert
								? (done) => handOver('convert', done.flatMap(asFiles))
								: undefined}
						/>
					{:else}
						{@render row(jobs[0])}
					{/if}
				{/each}
			</ul>
		{/if}
	</div>
</div>

{#snippet row(job)}
	<li
		class="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 rounded-xl bg-white/[0.04] ring-1 ring-white/5"
		aria-label={job.info.title}
		data-status={job.status}
	>
		<div class="min-w-0 flex-1 basis-64 flex items-center gap-3">
			<div
				class="w-20 aspect-video shrink-0 rounded-md bg-black/40 overflow-hidden grid place-items-center"
			>
				{#if job.info.thumbnail}
					<img
						src={job.info.thumbnail}
						alt=""
						class="size-full object-cover"
						referrerpolicy="no-referrer"
					/>
				{:else}
					<span class="icon-[mingcute--video-line] size-5 text-white/30"></span>
				{/if}
			</div>
			<div class="min-w-0">
				<p class="truncate font-semibold" title={job.info.title}>{job.info.title}</p>
				<p class="text-xs text-secondary-600">{job.info.site} · {summary(job)}</p>
				{#if job.status === 'done' && job.note}
					<p class="flex items-center gap-1 text-xs text-amber-200/90" title={job.note}>
						<span class="icon-[mingcute--information-line] size-3.5 shrink-0"></span>
						<span class="truncate">{job.note}</span>
					</p>
				{/if}
			</div>
		</div>

		<div class="flex flex-wrap items-center justify-end gap-2 text-sm">
			{#if job.status === 'ready'}
				<!-- (a clip's scene: filled in, started by hand) -->
				<button
					class="h-8 px-3 rounded-full font-semibold text-white/70 hover:text-white bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
					title="Fill it in above, to change its part, name or format"
					onclick={() => changeScene(job)}
				>
					Change
				</button>
				<button
					class="h-8 px-3 flex items-center gap-1.5 rounded-full font-semibold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer transition"
					onclick={() => startReady([job.id])}
				>
					<span class="icon-[mingcute--download-3-line] size-4"></span>
					Download
				</button>
			{:else if job.status === 'waiting'}
				<span class="text-white/50">Waiting…</span>
			{:else if job.status === 'working'}
				<div class="w-64 flex flex-col gap-1">
					<div
						class="h-1.5 rounded-full bg-white/10 overflow-hidden"
						role="progressbar"
						aria-label="Downloading {job.info.title}"
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={job.percent === null ? undefined : Math.round(job.percent)}
						aria-valuetext={doing(job)}
					>
						{#if (job.phase === 'download' || job.phase === 'editing') && job.percent !== null}
							<div
								class="h-full rounded-full bg-rose-400 transition-[width]"
								style="width: {job.percent}%"
							></div>
						{:else}
							<div class="h-full w-full rounded-full bg-rose-400/50 animate-pulse"></div>
						{/if}
					</div>
					<p class="text-xs text-white/60 tabular-nums truncate" title={doing(job)}>
						{doing(job)}
					</p>
				</div>
			{:else if job.status === 'done' && job.missing}
				<span
					class="flex items-center gap-1.5 text-white/50"
					title="It's not in Stosufy/Downloads any more"
				>
					<span class="icon-[mingcute--file-unknown-line] size-4 shrink-0"></span>
					Moved or deleted
				</span>
				<button
					class="h-8 px-3 rounded-full font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
					onclick={() => retry(job.id)}
				>
					Download again
				</button>
			{:else if job.status === 'done'}
				<button
					class="h-8 pl-2.5 pr-3 flex items-center gap-1.5 rounded-full font-semibold text-emerald-300 bg-emerald-400/10 hover:bg-emerald-400/20 cursor-pointer transition"
					title="Drag it out into a chat or a folder, or click to show it in its folder"
					use:dragOut={job.saved.map((file) => file.path)}
					onclick={() => show(job.saved[0]?.path)}
				>
					<span class="icon-[mingcute--check-circle-fill] size-4"></span>
					<span class="max-w-56 truncate">
						{job.saved.length === 1
							? job.group
								? job.saved[0].name.split('/').pop()
								: job.saved[0].name
							: `${job.saved.length} files`}
					</span>
				</button>
				<CopyButton files={job.saved} />
				{#if canEdit && job.saved.length === 1}
					<button
						class="h-8 px-3 flex items-center gap-1.5 rounded-full font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
						title="Open it in the file editor: cut, fade, turn, …"
						onclick={() => handOver('edit', asFiles(job))}
					>
						<span class="icon-[mingcute--scissors-line] size-4"></span>
						Edit
					</button>
				{/if}
				{#if canConvert}
					<button
						class="h-8 px-3 flex items-center gap-1.5 rounded-full font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
						title="Make it into another format in the file converter"
						onclick={() => handOver('convert', asFiles(job))}
					>
						<span class="icon-[mingcute--transfer-line] size-4"></span>
						Convert
					</button>
				{/if}
			{:else if job.status === 'failed'}
				<span class="max-w-96 flex items-center gap-1.5 text-red-300" title={job.error}>
					<span class="icon-[mingcute--warning-line] size-4 shrink-0"></span>
					<span class="line-clamp-2">{job.error}</span>
				</span>
				<button
					class="h-8 px-3 rounded-full font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
					onclick={() => retry(job.id)}
				>
					Try again
				</button>
			{/if}
			{#if job.status === 'working' || job.status === 'waiting'}
				<button
					class="size-8 grid place-items-center rounded-full text-white/55 hover:text-white hover:bg-white/10 cursor-pointer transition"
					aria-label="Stop {job.info.title}"
					title="Stop"
					onclick={() => stop(job.id)}
				>
					<span class="icon-[mingcute--stop-circle-line] size-4"></span>
				</button>
			{:else}
				<button
					class="size-8 grid place-items-center rounded-full text-white/55 hover:text-white hover:bg-white/10 cursor-pointer transition"
					aria-label="Remove {job.info.title}"
					title="Take it off the list (the file stays)"
					onclick={() => removeDownload(job.id)}
				>
					<span class="icon-[mingcute--close-line] size-4"></span>
				</button>
			{/if}
		</div>
	</li>
{/snippet}
