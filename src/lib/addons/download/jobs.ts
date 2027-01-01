// The downloads: what's been asked for (as many as you like: a few at a time, the rest wait
// for their turn), their progress, and what they made, moved to ~/Stosufy/Downloads. A
// playlist's videos are each a download of their own, in a group: what's done is there at
// once, and stays there whatever happens to the rest. Leaving the page stops nothing; the list is kept for the next
// time Stosufy opens (what was still downloading then: stopped, to try again). A video for
// editing (Premiere, …), downloaded whole, is made an MP4 for editing right after, once.

import { get, writable } from 'svelte/store';
import { exists, remove } from '@tauri-apps/plugin-fs';
import { saveFile, type SavedFile } from '../files/save';
import { notifyDone } from '../files/notify';
import {
	cancel as cancelFfmpeg,
	forgetCancelled,
	probe,
	runFfmpeg,
	type Made
} from '../files/ffmpeg';
import { PickedFile } from '../files/picked';
import { videoArgs } from '../files/presets';
import { pack, unpack } from './kept';
import {
	download,
	stopDownload,
	type DownloadRequest,
	type Downloaded,
	type LinkInfo,
	type Step
} from './ytdlp';

export const FOLDER = 'Downloads';
/** At once (more would only share the same line); how many wait has no limit */
const PARALLEL = 3;
/** Kept for next time: the last this many (a playlist is one), and all that isn't done */
const KEPT = 50;
const STORE_KEY = 'stosufy-downloads';

/** "ready": on the list, filled in (a clip's scene), started by hand */
export type Status = 'ready' | 'waiting' | 'working' | 'done' | 'failed';

/** The playlist a download is one of the videos of */
export interface Group {
	id: string;
	/** The playlist's: their folder */
	title: string;
	/** Which of its videos (1: the first), of how many */
	index: number;
	count: number;
}

export interface DownloadJob {
	id: string;
	group?: Group;
	info: LinkInfo;
	request: DownloadRequest;
	status: Status;
	/** "download", or what's done after it (Merger, ExtractAudio, …; "editing": made an MP4 for
	 * editing) */
	phase: string;
	/** 0–100 of what's downloaded now: the picture or the sound, which of a playlist's videos */
	percent: number | null;
	stream: 'video' | 'audio' | null;
	index: number | null;
	count: number | null;
	speed: string | null;
	eta: string | null;
	/** What it does before the download (the link opened, …; null: not told yet) */
	step?: Step | null;
	error?: string;
	/** Some of it couldn't be downloaded (a playlist's private videos, …) */
	note?: string;
	saved: SavedFile[];
	/** Its files aren't there any more (moved or deleted) */
	missing?: boolean;
}

/** The list as it was kept: what was still to do then, stopped */
function load(): DownloadJob[] {
	try {
		return unpack(JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]')).map((job) =>
			job.status === 'done' || job.status === 'failed' || job.status === 'ready'
				? job
				: {
						...job,
						status: 'failed',
						error: 'Stopped when Stosufy was closed',
						percent: null,
						speed: null,
						eta: null
					}
		);
	} catch {
		return [];
	}
}

export const downloads = writable<DownloadJob[]>(typeof window === 'undefined' ? [] : load());

/** What the kept list depends on: not how far a download is */
const stateOf = (all: DownloadJob[]) => {
	let changes = all.length;
	for (const job of all)
		changes = (changes * 31 + STATES.indexOf(job.status) + (job.missing ? 7 : 0)) | 0;
	return changes;
};
const STATES: Status[] = ['ready', 'waiting', 'working', 'done', 'failed'];

/** From this many on, the list is kept less often (it's big then) */
const MANY = 200;
const SOON = 300;
const LATER = 20_000;

/** Kept as it is now: soon, or (a long list whose downloads go on) now and then */
let keeping: ReturnType<typeof setTimeout> | undefined;
let keepAt = Infinity;
let keptState = NaN;
let keptLength = -1;
function keep() {
	clearTimeout(keeping);
	keeping = undefined;
	keepAt = Infinity;
	const all = get(downloads);
	const rows = new Set<string>();
	const kept = all.filter((job) => {
		rows.add(job.group?.id ?? job.id);
		return rows.size <= KEPT || job.status !== 'done';
	});
	try {
		localStorage.setItem(STORE_KEY, JSON.stringify(pack(kept)));
	} catch {
		// (only a convenience)
	}
}
downloads.subscribe((all) => {
	if (typeof window === 'undefined') return;
	const state = stateOf(all);
	if (state === keptState) return;
	const wait = all.length > MANY && all.length === keptLength ? LATER : SOON;
	keptState = state;
	keptLength = all.length;
	// (not put off by what changes meanwhile: it'd never be kept while downloads go on)
	if (Date.now() + wait >= keepAt) return;
	clearTimeout(keeping);
	keepAt = Date.now() + wait;
	keeping = setTimeout(keep, wait);
});
if (typeof window !== 'undefined')
	window.addEventListener('pagehide', () => keeping !== undefined && keep());

/** The kept downloads whose files aren't there any more: said so */
export async function checkFiles() {
	const done = get(downloads).filter((job) => job.status === 'done' && job.saved.length);
	const changed = new Map<string, boolean>();
	for (const job of done) {
		const there = await Promise.all(job.saved.map((file) => exists(file.path).catch(() => true)));
		const missing = !there.some(Boolean);
		if (missing !== !!job.missing) changed.set(job.id, missing);
	}
	// (all at once: a playlist moved away can be thousands)
	if (changed.size)
		downloads.update((all) =>
			all.map((job) =>
				changed.has(job.id) && job.status === 'done'
					? { ...job, missing: changed.get(job.id) }
					: job
			)
		);
}

let nextId = 1;
/** Stopped before yt-dlp ran (while it got ready) */
const stopped = new Set<string>();
let workers = 0;
let finished = 0;

function change(id: string, patch: Partial<DownloadJob>) {
	downloads.update((all) => all.map((job) => (job.id === id ? { ...job, ...patch } : job)));
}

/**
 * Asks for a download (it starts when it's its turn); `ready`: only put on the list, to be
 * started by hand (`startReady`)
 */
export function addDownload(info: LinkInfo, request: DownloadRequest, ready = false) {
	const job = newJob(info, request, ready ? 'ready' : 'waiting');
	downloads.update((all) => [job, ...all]);
	if (!ready) void run();
	return job.id;
}

const newId = () => `dl-${Date.now().toString(36)}-${nextId++}`;

const newJob = (info: LinkInfo, request: DownloadRequest, status: Status): DownloadJob => ({
	id: newId(),
	info,
	request,
	status,
	phase: 'download',
	percent: null,
	stream: null,
	index: null,
	count: null,
	speed: null,
	eta: null,
	saved: []
});

/**
 * Asks for a playlist's videos, each a download of its own (`index`: which of the playlist's),
 * the first one first
 */
export function addPlaylist(
	title: string,
	videos: { info: LinkInfo; request: DownloadRequest; index: number }[]
) {
	const id = newId();
	const jobs = videos.map(({ info, request, index }) => ({
		...newJob(info, request, 'waiting'),
		group: { id, title, index, count: videos.length }
	}));
	// (the newest is first on the list, and the last one waiting is next)
	downloads.update((all) => [...jobs.reverse(), ...all]);
	run();
}

/** Ready ones started (these, else all of them), in the order they're on the list */
export function startReady(ids?: string[]) {
	downloads.update((all) =>
		all.map((job) =>
			job.status === 'ready' && (!ids || ids.includes(job.id)) ? { ...job, status: 'waiting' } : job
		)
	);
	run();
}

// --- A break: the site says it's too much (YouTube does, after some hundred videos), or it
// can't be reached: a playlist's videos wait and go on by themselves, instead of all failing

export interface Break {
	/** When it goes on (ms) */
	until: number;
	why: 'busy' | 'offline';
	/** What the site said */
	message: string;
}
export const onBreak = writable<Break | null>(null);

/** How long, the first time and after each break that wasn't enough */
const BUSY_BREAKS = [5, 10, 20, 30].map((minutes) => minutes * 60_000);
const OFFLINE_BREAK = 60_000;
/** A video that can't be reached while others can: given up after this often */
const UNREACHED = 3;
let breaks = 0;
let breakOver: ReturnType<typeof setTimeout> | undefined;
/** When a download last worked */
let worked = 0;
const unreached = new Map<string, { at: number; times: number }>();

/** Whether what went wrong is the site's (or the connection's), not the video's */
function breakFor(job: DownloadJob, message: string): Break['why'] | null {
	if (!job.group) return null;
	if (/too many downloads|isn't a bot/i.test(message)) return 'busy';
	if (!/couldn't be reached/i.test(message)) return null;
	const before = unreached.get(job.id);
	const times = (before?.times ?? 0) + (before && worked > before.at ? 1 : 0);
	unreached.set(job.id, { at: Date.now(), times });
	return times < UNREACHED ? 'offline' : null;
}

function takeBreak(why: Break['why'], message: string) {
	// (the others downloading then run into the same: one break)
	if (get(onBreak)) return;
	const length =
		why === 'offline' ? OFFLINE_BREAK : BUSY_BREAKS[Math.min(breaks++, BUSY_BREAKS.length - 1)];
	onBreak.set({ until: Date.now() + length, why, message });
	breakOver = setTimeout(goOn, length);
}

/** The break over (or ended by hand) */
export function goOn() {
	clearTimeout(breakOver);
	onBreak.set(null);
	run();
}

function run() {
	while (workers < PARALLEL) {
		const resting = !!get(onBreak);
		const job = get(downloads).findLast(
			(job) => job.status === 'waiting' && !(resting && job.group)
		);
		if (!job) break;
		workers++;
		change(job.id, { status: 'working' });
		void work(job).finally(() => {
			workers--;
			if (get(downloads).some((job) => job.status === 'waiting')) run();
			else if (!workers && finished) {
				void notifyDone(
					finished === 1 ? 'Downloaded' : `${finished} downloads done`,
					'Ready in Stosufy/Downloads'
				);
				finished = 0;
			}
		});
	}
}

/** The browser's sign-in couldn't be read (it locks it, or isn't there) */
const signInFailed = (message: string) =>
	/sign-in couldn't be read|Full Disk Access/i.test(message);

async function work(job: DownloadJob) {
	try {
		const result = await downloadOrWithout(job);
		if (result.cancelled) {
			downloads.update((all) => all.filter((other) => other.id !== job.id));
			return;
		}
		await finish(job, result);
		worked = Date.now();
		if (job.group) breaks = 0;
		unreached.delete(job.id);
	} catch (error) {
		// (stopped while it was made ready for editing)
		if ((error as Error)?.name === 'Cancelled') {
			downloads.update((all) => all.filter((other) => other.id !== job.id));
			return;
		}
		console.warn('Could not download:', error);
		const why = breakFor(job, String((error as Error)?.message ?? error));
		if (why && !stopped.has(job.id)) {
			takeBreak(why, String((error as Error)?.message ?? error));
			return change(job.id, {
				status: 'waiting',
				phase: 'download',
				step: null,
				percent: null,
				speed: null,
				eta: null
			});
		}
		change(job.id, {
			status: 'failed',
			error: String((error as Error)?.message ?? error) || "It couldn't be downloaded"
		});
	} finally {
		stopped.delete(job.id);
		forgetCancelled(job.id);
	}
}

/** Downloaded; without the browser's sign-in, if that can't be read (said so) */
async function downloadOrWithout(job: DownloadJob) {
	try {
		return await downloadIt(job);
	} catch (error) {
		if (!job.request.cookies || !signInFailed(String((error as Error)?.message ?? error)))
			throw error;
		const request = { ...job.request, cookies: null };
		change(job.id, { request, note: "The browser's sign-in couldn't be read: without it" });
		return downloadIt({ ...job, request });
	}
}

/** How often a playlist's videos tell how far they are (the list they're on can be long) */
const TOLD_EVERY = 400;

function downloadIt(job: DownloadJob) {
	let told = 0;
	let phase = '';
	return download(
		job.id,
		job.request,
		(progress) => {
			if (job.group) {
				if (progress.phase === phase && Date.now() - told < TOLD_EVERY) return;
				told = Date.now();
				phase = progress.phase;
			}
			// (what it does before the download: told, not a phase of its own)
			if (progress.phase === 'step') return change(job.id, { step: progress.step ?? null });
			// (a part cut out by FFmpeg: how far, of the part's length)
			if (progress.phase === 'cut') {
				const [from, to] = job.request.sections[0] ?? [0, 0];
				const share = to > from ? ((progress.seconds ?? 0) / (to - from)) * 100 : null;
				return change(job.id, {
					phase: 'download',
					step: 'cut',
					percent: share === null ? null : Math.min(100, Math.max(0, share)),
					speed: progress.speed && progress.speed !== '0x' ? progress.speed : null,
					eta: null
				});
			}
			const patch: Partial<DownloadJob> = { phase: progress.phase };
			if (progress.phase === 'download') {
				patch.step = null;
				patch.percent = progress.percent;
				patch.speed =
					progress.speed && !/^0(\.0+)?B\/s$/.test(progress.speed) ? progress.speed : null;
				patch.eta = progress.eta;
				if (progress.stream) patch.stream = progress.stream;
				if (progress.index) patch.index = progress.index;
				if (progress.count) patch.count = progress.count;
			}
			change(job.id, patch);
		},
		() => stopped.has(job.id)
	);
}

/**
 * Whether what's downloaded is made an MP4 for editing after: all of it, or a part cut at the
 * keyframes (a part cut exactly is made so as it's cut)
 */
const madeAfter = (request: DownloadRequest) =>
	!!request.editing && request.kind === 'video' && !(request.sections.length && request.exactCuts);

/**
 * A video downloaded whole made an MP4 for editing (Premiere, After Effects, Resolve): H.264
 * as editors play it smoothly, at its best (see presets.ts), its progress told
 */
async function forEditing(
	job: DownloadJob,
	file: { path: string; size: number },
	name: string,
	index: number,
	count: number
): Promise<Made> {
	const extension = name.split('.').pop() ?? '';
	const input = new PickedFile(file.path, name, file.size);
	const told = (percent: number) =>
		change(job.id, {
			phase: 'editing',
			step: null,
			percent,
			speed: null,
			eta: null,
			index: count > 1 ? index : null,
			count: count > 1 ? count : null
		});
	told(0);
	const info = await probe(input, extension, job.id);
	return runFfmpeg(input, extension, videoArgs('editing', 'best', { fps: info.fps }), 'mp4', {
		id: job.id,
		duration: info.duration,
		progress: (share) => told(Math.min(100, Math.max(0, share * 100)))
	});
}

/** What was downloaded moved to Stosufy/Downloads (made an MP4 for editing first, if asked) */
async function finish(job: DownloadJob, result: Downloaded) {
	if (!result.files.length) throw new Error(result.error ?? 'Nothing was downloaded');
	// (a playlist's videos in a folder of its own, numbered as they are in it)
	const list = job.group?.title ?? (job.request.playlist ? job.info.title : null);
	// (as many digits as the last one has: in order in any file manager)
	const digits = Math.max(3, String(job.group?.count ?? 0).length);
	const number = job.group ? `${String(job.group.index).padStart(digits, '0')} ` : '';
	const folder = list === null ? '' : `${list.replace(/[\\/]/g, '_')}/${number}`;
	const saved: SavedFile[] = [];
	// (its folder in tmp: taken away after, whatever happened)
	const tmp = result.files[0].path.replace(/[\\/][^\\/]+$/, '');
	let failed = '';
	try {
		for (const [i, file] of result.files.entries()) {
			const name = file.path.split(/[\\/]/).pop()!;
			if (madeAfter(job.request)) {
				try {
					const made = await forEditing(job, file, name, i + 1, result.files.length);
					saved.push(await saveFile(FOLDER, folder + name.replace(/\.[^.]+$/, '.mp4'), made));
					continue;
				} catch (error) {
					if ((error as Error)?.name === 'Cancelled') throw error;
					// (not made ready: kept as it was downloaded, not lost, said so)
					console.warn('Could not make it ready for editing:', error);
					failed = String((error as Error)?.message ?? error);
				}
			}
			saved.push(await saveFile(FOLDER, folder + name, { path: file.path, size: file.size }));
		}
	} finally {
		await remove(tmp, { recursive: true }).catch(() => {});
	}
	change(job.id, {
		status: 'done',
		saved,
		percent: 100,
		phase: 'download',
		// (it couldn't be made ready for editing; what went wrong with some; else that it was
		// without the sign-in)
		note: failed
			? `Couldn't make it ready for Premiere (kept as downloaded): ${failed}`
			: (result.error ?? get(downloads).find((other) => other.id === job.id)?.note)
	});
	finished++;
}

/** Stops it (and takes it off the list), or takes a waiting one off */
export function stop(id: string) {
	const job = get(downloads).find((job) => job.id === id);
	if (job?.status === 'working') {
		stopped.add(id);
		void stopDownload(id);
		// (being made ready for editing: that stopped)
		if (job.phase === 'editing') void cancelFfmpeg(id);
	} else downloads.update((all) => all.filter((other) => other.id !== id));
}

/** Stops what's left of a playlist: off the list, what's downloaded stays */
export function stopGroup(id: string) {
	downloads.update((all) =>
		all.filter(
			(job) => job.group?.id !== id || (job.status !== 'waiting' && job.status !== 'ready')
		)
	);
	if (!get(downloads).some((job) => job.group && job.status === 'waiting')) goOn();
	for (const job of get(downloads))
		if (job.group?.id === id && job.status === 'working') stop(job.id);
}

/** Downloaded again (one, or several at once) */
export function retry(...ids: string[]) {
	const again = new Set(ids);
	downloads.update((all) =>
		all.map((job) =>
			again.has(job.id)
				? {
						...job,
						status: 'waiting',
						error: undefined,
						note: undefined,
						missing: false,
						saved: [],
						percent: null,
						stream: null,
						index: null,
						phase: 'download'
					}
				: job
		)
	);
	run();
}

export function removeDownload(id: string) {
	downloads.update((all) => all.filter((job) => job.id !== id || job.status === 'working'));
}

/** A playlist taken off the list (its files stay) */
export function removeGroup(id: string) {
	downloads.update((all) => all.filter((job) => job.group?.id !== id || job.status === 'working'));
}

/** What's finished taken off the list; a playlist once all of it is */
export function clearFinished() {
	const isActive = (job: DownloadJob) =>
		job.status === 'working' || job.status === 'waiting' || job.status === 'ready';
	downloads.update((all) => {
		const going = new Set(all.filter(isActive).map((job) => job.group?.id ?? job.id));
		return all.filter((job) => going.has(job.group?.id ?? job.id));
	});
}
