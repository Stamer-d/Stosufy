// What the main window and the mini player (a window of its own, see src-tauri/src/tray.rs)
// tell each other. The music plays in the main window: the mini player shows what that one says
// and sends it what's clicked. Nothing of the app is imported here (nor in the mini player):
// its stores would start a second player and save the settings a second time.

/** The song, sent when it changes */
export interface MiniSong {
	title: string;
	artist: string;
	/** An address the mini player can show (web or data:, not the main window's own blob:) */
	cover: string | null;
}

/** How it plays, sent when it changes (the position moves on by itself in between) */
export interface MiniState {
	playing: boolean;
	/** Seconds into the song at `at` (Date.now()) */
	position: number;
	at: number;
	duration: number;
	rate: number;
	/** null: can't be liked (not one of osu!'s songs) */
	liked: boolean | null;
	canSkip: boolean;
	/** 0–1, null if it can't be set from here */
	volume: number | null;
	/** The other device it plays on (Stosufy Connect) */
	device: string | null;
	accent: string;
}

export type MiniCommand =
	/** The mini player is open: the song and the state, please */
	| { type: 'hello' }
	| { type: 'toggle' }
	| { type: 'next' }
	| { type: 'previous' }
	| { type: 'like' }
	| { type: 'seek'; value: number }
	| { type: 'volume'; value: number };

/** The events they're sent as */
export const MINI_SONG = 'mini-song';
export const MINI_STATE = 'mini-state';
export const MINI_COMMAND = 'mini-command';
/** The main window started (again): an open mini player says hello */
export const MINI_CALL = 'mini-call';

/** Where the song is now */
export function miniPosition(state: MiniState, now = Date.now()) {
	const at = state.position + (state.playing ? ((now - state.at) / 1000) * state.rate : 0);
	return Math.max(0, state.duration > 0 ? Math.min(at, state.duration) : at);
}
