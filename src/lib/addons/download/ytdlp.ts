// yt-dlp for the downloader (see src-tauri/src/ytdlp.rs), Deno for YouTube, and FFmpeg (the
// file add-ons' own) for putting video and sound together and cutting: the first time, all
// three downloaded at once (as soon as the add-on is installed: ready when it's opened), yt-dlp
// brought up to date once a day after that (the sites it downloads from change all the time).
// What a link is, and its download with its progress.

import { get, writable } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { nativeFfmpeg, nativeState } from '../files/native';

export type ToolStatus = 'unknown' | 'unavailable' | 'downloading' | 'ready' | 'failed';
type Tool = 'yt-dlp' | 'deno' | 'ffmpeg';

export interface ToolsState {
	status: ToolStatus;
	/** What's being downloaded now */
	what: Tool | null;
	/** How far all that's being downloaded is (0–1), and in bytes */
	progress: number;
	received: number;
	total: number;
	error?: string;
	/** YouTube support (Deno) there */
	deno: boolean;
	/** YouTube support still being downloaded (the rest is ready) */
	denoDownloading: boolean;
}

export const tools = writable<ToolsState>({
	status: 'unknown',
	what: null,
	progress: 0,
	received: 0,
	total: 0,
	deno: false,
	denoDownloading: false
});

interface Status {
	supported: boolean;
	installed: boolean;
	denoSupported: boolean;
	denoInstalled: boolean;
}

const UPDATE_KEY = 'stosufy-ytdlp-checked';
const DAY = 24 * 60 * 60 * 1000;

/** What's being downloaded now (bytes received, of how many) */
const downloading = new Map<Tool, { received: number; total: number }>();
/** About how big each is, until its download says */
const SIZES: Record<Tool, number> = { 'yt-dlp': 25e6, deno: 42e6, ffmpeg: 30e6 };

function count(tool: Tool, received: number, total: number) {
	downloading.set(tool, { received, total: total || SIZES[tool] });
	told();
}

function finished(tool: Tool) {
	downloading.delete(tool);
	told();
}

/** How far it all is, told */
function told() {
	let received = 0;
	let total = 0;
	for (const part of downloading.values()) {
		received += part.received;
		total += part.total;
	}
	const what =
		[...downloading.keys()].find((tool) => tool !== 'deno') ??
		(downloading.has('deno') ? 'deno' : null);
	tools.update((state) => ({
		...state,
		what,
		received,
		total,
		progress: total ? Math.min(1, received / total) : 0
	}));
}

let listening: Promise<unknown> | null = null;
function listenToInstall() {
	listening ??= listen<{ what: 'yt-dlp' | 'deno'; received: number; total: number }>(
		'ytdlp-install',
		({ payload }) => count(payload.what, payload.received, payload.total)
	).catch(() => (listening = null));
	return listening;
}

async function status(): Promise<Status | null> {
	try {
		return (await invoke<Status | null>('ytdlp_status')) ?? null;
	} catch {
		return null;
	}
}

let ready: Promise<boolean> | null = null;

/**
 * yt-dlp and FFmpeg there (and Deno started, for YouTube), downloaded at once if they aren't;
 * whether they are
 */
export function ensureTools(): Promise<boolean> {
	ready ??= (async () => {
		const found = await status();
		if (!found?.supported) {
			tools.update((state) => ({ ...state, status: 'unavailable' }));
			return false;
		}
		tools.update((state) => ({ ...state, deno: found.denoInstalled }));
		await listenToInstall();
		// (YouTube's support at the same time: most links are YouTube's; the others don't wait)
		if (found.denoSupported && !found.denoInstalled) void ensureDeno();
		try {
			const ytdlp = found.installed
				? Promise.resolve()
				: (async () => {
						tools.update((state) => ({ ...state, status: 'downloading' }));
						count('yt-dlp', 0, 0);
						await invoke('ytdlp_install');
						remember();
					})().finally(() => finished('yt-dlp'));
			// (FFmpeg: the file add-ons' own, its progress counted with the rest)
			const stop = nativeState.subscribe(($native) => {
				if ($native.status !== 'downloading') return;
				tools.update((state) => ({ ...state, status: 'downloading' }));
				count('ffmpeg', $native.progress * $native.size, $native.size);
			});
			const ffmpeg = nativeFfmpeg().finally(() => {
				stop();
				finished('ffmpeg');
			});
			const [, path] = await Promise.all([ytdlp, ffmpeg]);
			if (!path) throw new Error("FFmpeg couldn't be downloaded");
			tools.update((state) => ({ ...state, status: 'ready', error: undefined }));
			void updateDaily();
			return true;
		} catch (error) {
			ready = null;
			tools.update((state) => ({
				...state,
				status: 'failed',
				error: String((error as Error)?.message ?? error)
			}));
			return false;
		}
	})();
	return ready;
}

function remember() {
	try {
		localStorage.setItem(UPDATE_KEY, String(Date.now()));
	} catch {
		// (it's checked again next time)
	}
}

/** Once a day: yt-dlp brought up to date (in the background); whether it was */
async function updateDaily() {
	let last = 0;
	try {
		last = Number(localStorage.getItem(UPDATE_KEY)) || 0;
	} catch {
		// (checked now)
	}
	if (Date.now() - last < DAY) return false;
	try {
		const result = await invoke<string>('ytdlp_install');
		remember();
		return result === 'updated';
	} catch (error) {
		console.warn('Could not update yt-dlp:', error);
		return false;
	}
}

const YOUTUBE = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

export function isYouTube(url: string) {
	try {
		return YOUTUBE.test(new URL(url).hostname);
	} catch {
		return false;
	}
}

let deno: Promise<boolean> | null = null;

/** YouTube support (Deno) there, downloaded if it isn't */
export function ensureDeno(): Promise<boolean> {
	if (get(tools).deno) return Promise.resolve(true);
	deno ??= (async () => {
		await listenToInstall();
		tools.update((state) => ({ ...state, denoDownloading: true }));
		count('deno', 0, 0);
		try {
			await invoke('deno_install');
			tools.update((state) => ({ ...state, deno: true }));
			return true;
		} catch (error) {
			deno = null;
			denoError = `YouTube support couldn't be downloaded: ${(error as Error)?.message ?? error}`;
			return false;
		} finally {
			finished('deno');
			tools.update((state) => ({ ...state, denoDownloading: false }));
		}
	})();
	return deno;
}

let denoError = '';

/** Ready for this link: yt-dlp, FFmpeg, and Deno for YouTube (without it YouTube doesn't work) */
async function readyFor(url: string) {
	if (!(await ensureTools())) throw new Error(get(tools).error ?? "The downloader isn't ready");
	if (isYouTube(url) && !(await ensureDeno())) throw new Error(denoError);
}

// --- What a link is ------------------------------------------------------------------------

export type Codec = 'h264' | 'av1' | 'vp9' | 'hevc' | 'any';

/** A height a video comes in (in a codec): its frame rate, and how big it'd be (bytes, about) */
export interface Quality {
	height: number;
	fps: number;
	bytes: number | null;
}

/** A way to download the video: a codec in a container, and the qualities it comes in; or
 * ("editing") the best there is, made an MP4 for editing (Premiere, After Effects, Resolve) */
export interface VideoChoice {
	id: Codec | 'editing';
	/** mp4, webm or mkv */
	container: 'mp4' | 'webm' | 'mkv';
	label: string;
	hint: string;
	qualities: Quality[];
}

export interface LinkInfo {
	kind: 'video' | 'playlist';
	url: string;
	title: string;
	thumbnail: string | null;
	uploader: string | null;
	/** Where it's from (YouTube, Twitch, …) */
	site: string;
	/** Seconds, 0 if unknown */
	duration: number;
	/** How it can be downloaded as a video, the most usable first (none: only sound) */
	videos: VideoChoice[];
	/** How big its best sound is (bytes, about) */
	audioBytes: number | null;
	/** It has a picture (else only sound) */
	video: boolean;
	live: boolean;
	/** A playlist's videos */
	count: number;
	/**
	 * A playlist's videos, each with a link of its own: each can be a download of its own (not
	 * there where they have none, a post's several videos, say: then it's downloaded as one)
	 */
	entries?: PlaylistEntry[];
}

/** A video of a playlist, as the playlist lists it */
export interface PlaylistEntry {
	url: string;
	/** null: the playlist doesn't say */
	title: string | null;
	thumbnail: string | null;
	uploader: string | null;
	duration: number;
}

interface RawFormat {
	height?: number | null;
	width?: number | null;
	fps?: number | null;
	vcodec?: string | null;
	acodec?: string | null;
	tbr?: number | null;
	vbr?: number | null;
	abr?: number | null;
	filesize?: number | null;
	filesize_approx?: number | null;
}

interface RawInfo {
	_type?: string;
	title?: string;
	url?: string;
	webpage_url?: string;
	original_url?: string;
	thumbnail?: string;
	thumbnails?: { url: string; width?: number }[];
	uploader?: string;
	channel?: string;
	extractor_key?: string;
	duration?: number;
	is_live?: boolean;
	live_status?: string;
	formats?: RawFormat[];
	vcodec?: string | null;
	height?: number | null;
	entries?: (RawInfo | null)[];
	playlist_count?: number;
}

const SITES: Record<string, string> = {
	Youtube: 'YouTube',
	YoutubeTab: 'YouTube',
	TwitchVod: 'Twitch',
	TwitchClips: 'Twitch',
	TwitchStream: 'Twitch',
	TwitchVideos: 'Twitch',
	Generic: 'The web'
};

const CODECS: {
	id: Exclude<Codec, 'any'>;
	test: RegExp;
	container: 'mp4' | 'webm';
	label: string;
	hint: string;
}[] = [
	{
		id: 'h264',
		test: /^(avc|h264)/,
		container: 'mp4',
		label: 'MP4 · H.264',
		hint: 'plays everywhere, also in editing apps'
	},
	{
		id: 'av1',
		test: /^av01/,
		container: 'mp4',
		label: 'MP4 · AV1',
		hint: 'small files, newer devices'
	},
	{
		id: 'vp9',
		test: /^vp0?9/,
		container: 'webm',
		label: 'WebM · VP9',
		hint: 'high quality, browsers'
	},
	{
		id: 'hevc',
		test: /^(hev|hvc|h265)/,
		container: 'mp4',
		label: 'MP4 · H.265',
		hint: 'small files, Apple devices'
	}
];

/** How big a format is (bytes, about): as it says, else from its bitrate and the length */
function bytesOf(format: RawFormat, duration: number) {
	if (format.filesize) return format.filesize;
	if (format.filesize_approx) return format.filesize_approx;
	const kbps = format.tbr ?? format.vbr ?? format.abr;
	return kbps && duration ? (kbps * 1000 * duration) / 8 : null;
}

/** A codec's qualities: each height once (its best frame rate, its biggest file), highest first */
function qualitiesOf(formats: RawFormat[], duration: number): Quality[] {
	const byHeight = new Map<number, Quality>();
	for (const format of formats) {
		// (an upright video's "height" is its shorter side's partner: its height as it is)
		const height = format.height ?? 0;
		if (!height) continue;
		const fps = Math.round(format.fps ?? 0);
		const bytes = bytesOf(format, duration);
		const known = byHeight.get(height);
		if (!known || fps > known.fps || (fps === known.fps && (bytes ?? 0) > (known.bytes ?? 0)))
			byHeight.set(height, { height, fps, bytes });
	}
	return [...byHeight.values()].sort((a, b) => b.height - a.height || b.fps - a.fps);
}

/** A playlist's videos, in order, each once; those of the playlists in it too (a channel's
 * videos, streams and Shorts) */
function videosIn(raw: RawInfo): RawInfo[] {
	return (raw.entries ?? []).flatMap((entry) =>
		!entry ? [] : entry.entries ? videosIn(entry) : [entry]
	);
}

/** A playlist's videos as downloads of their own; undefined where one has no link of its own */
function entriesOf(videos: RawInfo[]): PlaylistEntry[] | undefined {
	const entries = new Map<string, PlaylistEntry>();
	for (const video of videos) {
		const own = video._type === 'url' || video._type === 'url_transparent';
		if (!own || !/^https?:\/\//i.test(video.url ?? '')) return undefined;
		if (entries.has(video.url!)) continue;
		entries.set(video.url!, {
			url: video.url!,
			title: video.title ?? null,
			// (YouTube's without its long signature: there without it too)
			thumbnail:
				(video.thumbnail ?? video.thumbnails?.at(-1)?.url)?.replace(
					/^(https:\/\/i\.ytimg\.com\/vi\/[^?]+)\?.*$/,
					'$1'
				) ?? null,
			uploader: video.uploader ?? video.channel ?? null,
			duration: video.duration ?? 0
		});
	}
	return entries.size ? [...entries.values()] : undefined;
}

export function readInfo(raw: RawInfo, url: string): LinkInfo {
	const playlist = raw._type === 'playlist';
	const inIt = playlist ? videosIn(raw) : [];
	const entries = entriesOf(inIt);
	const first = inIt[0];
	const thumbnail =
		raw.thumbnail ??
		raw.thumbnails?.at(-1)?.url ??
		first?.thumbnail ??
		first?.thumbnails?.at(-1)?.url ??
		null;
	const duration = raw.duration ?? 0;
	const formats = raw.formats ?? [];
	const pictures = formats.filter((format) => format.vcodec !== 'none');
	// (a picture unless every format says it has none: SoundCloud's, a podcast's)
	const video =
		raw.vcodec !== 'none' &&
		!(formats.length > 0 && formats.every((format) => format.vcodec === 'none'));
	const videos: VideoChoice[] = [];
	if (video) {
		for (const codec of CODECS) {
			const of = pictures.filter((format) => codec.test.test(format.vcodec ?? ''));
			if (of.length) videos.push({ ...codec, qualities: qualitiesOf(of, duration) });
		}
		// A playlist's videos aren't looked at one by one: every codec offered (each falls back
		// to what a video has, see codec_filter in ytdlp.rs), its qualities not known
		if (playlist) for (const codec of CODECS) videos.push({ ...codec, qualities: [] });
		// The best of all of them (whatever the codec), as MKV; or, not knowing its codecs (a
		// site that doesn't say), MP4
		const known = videos.length > 0;
		videos.push({
			id: 'any',
			container: known ? 'mkv' : 'mp4',
			label: known ? 'MKV · Best quality' : 'MP4',
			hint: known ? 'the best there is, whatever its codec' : 'the best there is',
			qualities: qualitiesOf(pictures, duration)
		});
		// The best there is (whatever its codec: 1440p, 4K), made once into an MP4 Premiere,
		// After Effects and Resolve play smoothly: no converting after
		videos.push({
			id: 'editing',
			container: 'mp4',
			label: 'MP4 for Premiere',
			hint: 'the best quality there is, ready to edit (Premiere, After Effects, Resolve)',
			qualities: qualitiesOf(pictures, duration)
		});
	}
	const sounds = formats
		.filter((format) => format.acodec && format.acodec !== 'none' && format.vcodec === 'none')
		.map((format) => bytesOf(format, duration) ?? 0);
	const key = raw.extractor_key ?? '';
	return {
		kind: playlist ? 'playlist' : 'video',
		url: raw.webpage_url ?? raw.original_url ?? url,
		title: raw.title ?? 'Untitled',
		thumbnail,
		uploader: raw.uploader ?? raw.channel ?? null,
		site: SITES[key] ?? (key.replace(/(Vod|Clips?|Video|Tab|Stream)$/, '') || 'The web'),
		duration,
		videos,
		audioBytes: sounds.length ? Math.max(...sounds) : null,
		video,
		live: !!raw.is_live || raw.live_status === 'is_live',
		count: entries?.length ?? raw.playlist_count ?? inIt.length,
		entries
	};
}

const handlers = new Map<string, (progress: Progress) => void>();
let listeningToProgress: Promise<unknown> | null = null;
function listenToProgress() {
	listeningToProgress ??= listen<Progress & { id: string }>('ytdlp-progress', ({ payload }) =>
		handlers.get(payload.id)?.(payload)
	).catch(() => (listeningToProgress = null));
	return listeningToProgress;
}

const randomId = () => Math.random().toString(36).slice(2, 10);
let lookingUp: string | null = null;

/**
 * What a link is (one at a time: a new one stops the one before); `onStep`: what it does;
 * `whole`: of a video in a playlist, the playlist
 */
export async function lookUp(
	url: string,
	cookies: string | null,
	onStep: (step: Step) => void = () => {},
	whole = false
): Promise<LinkInfo> {
	await readyFor(url);
	if (lookingUp) void invoke('ytdlp_cancel', { id: lookingUp }).catch(() => {});
	const id = (lookingUp = `info-${randomId()}`);
	await listenToProgress();
	handlers.set(id, (progress) => progress.step && onStep(progress.step));
	try {
		const json = await invoke<string>('ytdlp_info', { id, url, cookies, whole });
		return readInfo(JSON.parse(json), url);
	} finally {
		handlers.delete(id);
		if (lookingUp === id) lookingUp = null;
	}
}

// --- Downloading ---------------------------------------------------------------------------

export interface DownloadRequest {
	url: string;
	kind: 'video' | 'audio';
	/** A video's container (mp4, webm, mkv), or the sound's format (mp3, …, "original") */
	format: string;
	codec: Codec | null;
	height: number | null;
	audioKbps: number | null;
	sections: [number, number][];
	exactCuts: boolean;
	sponsorblock: boolean;
	playlist: boolean;
	/** Which of a playlist's videos ("1-10"; null: all) */
	playlistItems: string | null;
	cookies: string | null;
	/** The file's name, without its extension (a download link's title); null: the video's title */
	fileName?: string | null;
	/**
	 * For editing (Premiere, …): the best there is, made an MP4 for editing after the download
	 * (see jobs.ts); a part cut exactly made so as it's cut (see ytdlp.rs)
	 */
	editing?: boolean;
}

export interface Progress {
	phase: string;
	percent: number | null;
	speed: string | null;
	eta: string | null;
	/** Which of a playlist's videos, of how many */
	index: number | null;
	count: number | null;
	/** The picture or the sound (of a video downloaded as two) */
	stream: 'video' | 'audio' | null;
	/** Phase "step": what it does before the download (see `Step`) */
	step?: Step | null;
	/** Phase "cut": how much of the part is made (s) */
	seconds?: number | null;
}

/**
 * What yt-dlp does before (and between) the downloads: the link opened, the sign-in read, the
 * site's page loaded, YouTube's check solved, the qualities found, the download started, the
 * part cut out, a wait the site asks for, the sponsors found; all of it downloaded, as the site
 * refused the part on its own (to be cut out here)
 */
export type Step =
	| 'open'
	| 'cookies'
	| 'page'
	| 'challenge'
	| 'formats'
	| 'start'
	| 'cut'
	| 'wait'
	| 'sponsors'
	| 'whole';

export interface Downloaded {
	files: { path: string; size: number }[];
	cancelled: boolean;
	/** What went wrong with some (a playlist's private videos, …) */
	error: string | null;
}

export async function download(
	id: string,
	request: DownloadRequest,
	progress: (progress: Progress) => void,
	/** Stopped while it got ready (nothing to stop yet then) */
	stopped: () => boolean = () => false
): Promise<Downloaded> {
	await readyFor(request.url);
	if (stopped()) return { files: [], cancelled: true, error: null };
	await listenToProgress();
	handlers.set(id, progress);
	try {
		const result = await invoke<Downloaded | null>('ytdlp_download', { id, request });
		return result ?? { files: [], cancelled: false, error: null };
	} finally {
		handlers.delete(id);
	}
}

export function stopDownload(id: string) {
	return invoke('ytdlp_cancel', { id }).catch(() => {});
}
