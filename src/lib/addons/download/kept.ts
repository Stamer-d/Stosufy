// The list of downloads as it's kept for the next time: small, as a playlist can have
// thousands of videos. What all of a playlist's share (its format, quality, folder, …) is kept
// once, each video only with what's its own.

import type { DownloadJob, Status } from './jobs';
import type { LinkInfo } from './ytdlp';

/** A video of a playlist: which, its link, title, picture, channel, length, how it went, what it
 * made (names and sizes), what went wrong, a note */
type Video = [
	index: number,
	id: string,
	url: string,
	title: string,
	thumbnail: string | null,
	uploader: string | null,
	duration: number,
	status: Status,
	files: [string, number][],
	error: string | null,
	note: string | null
];

interface Playlist {
	playlist: { id: string; title: string; count: number };
	info: LinkInfo;
	request: DownloadJob['request'];
	/** The folder its files are in: on the disk, and in Stosufy/Downloads */
	path: string;
	folder: string;
	videos: Video[];
}

/** What's before a file's name in its path (with the slash) */
const folderOf = (path: string) => path.slice(0, path.length - path.split(/[\\/]/).pop()!.length);

/** Only what's needed again: not a link's every quality */
const slim = (job: DownloadJob): DownloadJob => ({
	...job,
	info: { ...job.info, videos: job.info.videos.map((video) => ({ ...video, qualities: [] })) }
});

export function pack(jobs: DownloadJob[]): (DownloadJob | Playlist)[] {
	const all: (DownloadJob | Playlist)[] = [];
	const playlists = new Map<string, Playlist>();
	for (const job of jobs) {
		if (!job.group) {
			all.push(slim(job));
			continue;
		}
		const { id, title, index, count } = job.group;
		let list = playlists.get(id);
		if (!list) {
			const { info, request } = slim(job);
			list = { playlist: { id, title, count }, info, request, path: '', folder: '', videos: [] };
			playlists.set(id, list);
			all.push(list);
		}
		const first = job.saved[0];
		if (first && !list.path) {
			list.path = folderOf(first.path);
			list.folder = folderOf(first.name);
		}
		list.videos.push([
			index,
			job.id,
			job.info.url,
			job.info.title,
			job.info.thumbnail,
			job.info.uploader,
			job.info.duration,
			job.status,
			job.saved.map((file) => [file.path.slice(list.path.length), file.size]),
			job.error ?? null,
			job.note ?? null
		]);
	}
	return all;
}

export function unpack(kept: unknown): DownloadJob[] {
	if (!Array.isArray(kept)) return [];
	return (kept as (DownloadJob | Playlist)[]).flatMap((entry) => {
		if (!entry?.info || !entry.request) return [];
		if (!('playlist' in entry)) return entry.id ? [entry] : [];
		return entry.videos.map(
			([index, id, url, title, thumbnail, uploader, duration, status, files, error, note]) => ({
				id,
				group: { ...entry.playlist, index },
				info: { ...entry.info, url, title, thumbnail, uploader, duration },
				request: { ...entry.request, url },
				status,
				phase: 'download',
				percent: null,
				stream: null,
				index: null,
				count: null,
				speed: null,
				eta: null,
				error: error ?? undefined,
				note: note ?? undefined,
				saved: files.map(([name, size]) => ({
					name: entry.folder + name,
					path: entry.path + name,
					size
				}))
			})
		);
	});
}
