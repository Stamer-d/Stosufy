// Stosufy in the background: closed, it plays on in the system tray, whose menu shows the song
// and controls it, and the mini player shows it in a small window over the others. The windows
// and the tray are made in src-tauri/src/tray.rs; the player is here, in the main window.

import { derived, get, writable } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen as onEvent } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
	currentSong,
	hasNext,
	playbackTime,
	skipBackward,
	skipForward,
	songQueue,
	togglePlayback,
	upNext
} from './audio';
import { connect, positionOf, remote } from './connect';
import { flushMapData, thumbnailUrl } from './data';
import { isFavourite, toggleFavourite } from './favourites';
import { goOffline } from './friends';
import { flushHistory } from './history';
import { DEFAULT_VOLUME, MAX_VOLUME, setVolume } from './mixer';
import { userSettings } from './user';
import { windowHidden } from '../addons/overlay';
import { notifySystem } from '../addons/files/notify';
import {
	MINI_CALL,
	MINI_COMMAND,
	MINI_SONG,
	MINI_STATE,
	miniPosition,
	type MiniCommand,
	type MiniState
} from '../mini/protocol';
import type { MapSet, Settings } from '../types';

const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
const isMac = /Mac/i.test(agent);
const isLinux = /Linux/i.test(agent);

/** The app has its icon in the tray (some Linux desktops have none) */
export const trayAvailable = writable(false);

/**
 * Whether closing the window leaves the music playing in the tray. Not by default on Linux:
 * GNOME doesn't show the tray's icons, the app would seem gone
 */
export const closesToTray = (settings: Settings | undefined) => settings?.closeToTray ?? !isLinux;

/** Whether the mini player is open */
export const miniOpen = writable(false);

export function toggleMini() {
	return invoke('mini_toggle').catch((error) =>
		console.error('Could not open the mini player:', error)
	);
}

// --- The song, here or on another device ----------------------------------------------------

/** What plays: here, or on the device that does (Stosufy Connect), as in the song bar */
const playing = derived([currentSong, connect], ([$here, $connect]) => {
	const away = $connect.remote ? $connect.playback : null;
	return away
		? { song: away.song as MapSet, isPlaying: away.playing, away }
		: { song: $here.song, isPlaying: $here.isPlaying && !!$here.song, away: null };
});

const elsewhere = () => !!get(playing).away;
const toggle = () => (elsewhere() ? remote.toggle() : togglePlayback());
const next = () => (elsewhere() ? remote.next() : skipForward());
const previous = () => (elsewhere() ? remote.previous() : skipBackward());

function seek(seconds: number) {
	if (elsewhere()) return remote.seek(seconds);
	const audio = get(songQueue).audio;
	if (audio) audio.currentTime = Math.max(0, Math.min(audio.duration || Infinity, seconds));
}

// --- The tray -------------------------------------------------------------------------------

/** A menu as wide as a song's title is long would cover half the screen */
const TRAY_LENGTH = 60;

function followInTray() {
	let shown = '';
	playing.subscribe(({ song, isPlaying }) => {
		let label = song ? `${song.artist} – ${song.title}` : null;
		if (label && label.length > TRAY_LENGTH) label = label.slice(0, TRAY_LENGTH - 1) + '…';
		const key = `${isPlaying}:${label}`;
		if (key === shown) return;
		shown = key;
		invoke('tray_update', { song: label, playing: isPlaying }).catch((error) =>
			console.warn('Could not show the song in the tray:', error)
		);
	});
	onEvent<string>('tray-command', ({ payload }) => {
		if (payload === 'toggle') toggle();
		else if (payload === 'next') next();
		else if (payload === 'previous') previous();
	}).catch(() => {});
}

// --- The mini player ------------------------------------------------------------------------

/** A cover from this window's memory (blob:) can't be shown by another window: as data */
async function shareable(url: string | null): Promise<string | null> {
	if (!url?.startsWith('blob:')) return url;
	const blob = await (await fetch(url)).blob();
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

function miniState(): MiniState {
	const { song, isPlaying, away } = get(playing);
	const audio = get(songQueue).audio;
	const settings = get(userSettings).settings;
	return {
		playing: isPlaying,
		position: away ? positionOf(away) : (audio?.currentTime ?? 0),
		at: Date.now(),
		duration: away ? away.duration : audio?.duration || 0,
		rate: (away ? away.rate : audio?.playbackRate) || 1,
		liked: Number(song?.beatmaps?.[0]?.id) > 0 ? get(isFavourite)(song) : null,
		canSkip: !!away || hasNext(get(songQueue), get(upNext), settings?.repeat ?? 'off'),
		volume: away
			? away.volume
			: settings?.muted
				? 0
				: (settings?.volume ?? DEFAULT_VOLUME) / MAX_VOLUME,
		device: away ? (get(connect).remoteDevice?.name ?? 'another device') : null,
		accent: settings?.appearance?.accent ?? 'violet'
	};
}

/** The position may be off by this much (s) before it's sent again */
const DRIFT = 0.35;

let sentSong: MapSet | null | undefined;
let sentState: MiniState | null = null;

async function sendSong(again = false) {
	const { song } = get(playing);
	if (!again && song === sentSong) return;
	sentSong = song;
	const cover = song
		? await thumbnailUrl(song.id, song.track ?? 0, true)
				.then(shareable)
				.catch(() => null)
		: null;
	// (another song meanwhile)
	if (get(playing).song !== song) return;
	await emitTo(
		'mini',
		MINI_SONG,
		song ? { title: song.title ?? '', artist: song.artist ?? '', cover } : null
	);
}

function sendState(again = false) {
	const state = miniState();
	if (!again && sentState) {
		const same = (Object.keys(state) as (keyof MiniState)[]).every(
			(key) => key === 'position' || key === 'at' || state[key] === sentState[key]
		);
		if (same && Math.abs(miniPosition(sentState) - state.position) < DRIFT) return;
	}
	sentState = state;
	void emitTo('mini', MINI_STATE, state);
}

function runMiniCommand(command: MiniCommand) {
	switch (command.type) {
		case 'hello':
			miniOpen.set(true);
			sendSong(true);
			break;
		case 'toggle':
			toggle();
			break;
		case 'next':
			next();
			break;
		case 'previous':
			previous();
			break;
		case 'like': {
			const { song } = get(playing);
			if (song) toggleFavourite(song);
			break;
		}
		case 'seek':
			seek(command.value);
			break;
		case 'volume':
			if (elsewhere()) remote.setVolume(command.value);
			else setVolume(command.value * MAX_VOLUME);
			break;
	}
	sendState(command.type === 'hello');
}

function followInMini() {
	const update = () => {
		if (!get(miniOpen)) return;
		sendSong();
		sendState();
	};
	playing.subscribe(update);
	playbackTime.subscribe(update);
	isFavourite.subscribe(update);
	userSettings.subscribe(update);
	upNext.subscribe(update);
	onEvent<MiniCommand>(MINI_COMMAND, ({ payload }) => runMiniCommand(payload))
		// (open already, when this window's page was loaded again)
		.then(() => emitTo('mini', MINI_CALL))
		.catch(() => {});
	onEvent('mini-closed', () => miniOpen.set(false)).catch(() => {});
}

// --- Closing the window, and quitting -------------------------------------------------------

/** What's left to save, and friends see the user go offline right away, not after minutes */
const wrapUp = () => Promise.all([goOffline(), flushMapData(), flushHistory()]);

/** Told once where the app went */
const TOLD = 'stosufy-told-tray';
function tellOnce() {
	try {
		if (localStorage.getItem(TOLD)) return;
		localStorage.setItem(TOLD, '1');
	} catch {
		return;
	}
	void notifySystem(
		'Stosufy is still open',
		`It plays on in the ${isMac ? 'menu bar' : 'system tray'}. Quit it there, or change this in Settings → Playback.`
	);
}

/**
 * WebKit (Linux, maybe macOS) stops the music when its window is hidden or minimized, as if a
 * page had started it by itself; started again, it goes on. The pause comes right after.
 */
function playOnHidden() {
	document.addEventListener('visibilitychange', () => {
		const { audio } = get(songQueue);
		if (!document.hidden || !audio || !get(currentSong).isPlaying) return;
		const resume = () => {
			if (get(songQueue).audio === audio && !audio.ended) audio.play().catch(() => {});
		};
		audio.addEventListener('pause', resume, { once: true });
		setTimeout(() => audio.removeEventListener('pause', resume), 500);
	});
}

export function startBackground() {
	playOnHidden();
	invoke<boolean>('tray_available')
		.then((there) => trayAvailable.set(!!there))
		.catch(() => {});
	followInTray();
	followInMini();
	const main = getCurrentWindow();
	main
		.onCloseRequested(async (event) => {
			if (get(trayAvailable) && closesToTray(get(userSettings).settings)) {
				event.preventDefault();
				await main.hide();
				windowHidden.set(true);
				tellOnce();
				return;
			}
			// (closed after this: without the main window the app quits, see tray.rs)
			await wrapUp();
		})
		.catch(() => {});
	onEvent('app-shown', () => windowHidden.set(false)).catch(() => {});
	// "Quit" in the tray's menu
	onEvent('app-quit', async () => {
		await wrapUp().catch(() => {});
		invoke('app_quit').catch(() => {});
	}).catch(() => {});
}
