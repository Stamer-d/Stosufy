// Whether the app is online. Offline, only downloaded songs play, the library comes from the
// copy saved on this computer, and nothing complains about failed requests.

import { writable, get } from 'svelte/store';
import { fetch } from '@tauri-apps/plugin-http';
import { notify, dismiss } from './notifications';

export const offline = writable(typeof navigator !== 'undefined' ? !navigator.onLine : false);

/** Whether an error is a failed connection (not an answer from a server) */
export function isNetworkError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	return (
		!navigator.onLine ||
		/error sending request|failed to fetch|network|dns|connect|timed out|offline/i.test(message)
	);
}

/**
 * `request` given up on when it hasn't answered within `ms` (as on a connection dead since the
 * computer slept: it would wait for ever). It fails then with "timed out", which counts as no
 * connection (see isNetworkError): the app goes on offline and tries again, rather than waiting
 * or taking it for a login turned down.
 */
export async function withinTime<T>(
	ms: number,
	request: (signal: AbortSignal) => Promise<T>
): Promise<T> {
	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(), ms);
	try {
		return await request(timeout.signal);
	} catch (error) {
		if (timeout.signal.aborted) throw new Error(`The connection timed out (${ms / 1000} s)`);
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

/** Notes a failed connection: the app goes offline until a check gets through again */
export function noteNetworkError(error: unknown) {
	if (isNetworkError(error)) setOffline(true);
}

let checking: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

/** Called once the app is back online */
export function whenOnline(callback: () => void) {
	listeners.add(callback);
	return () => listeners.delete(callback);
}

/** The "You're offline" notification, taken away once back online */
let offlineNotice: number | null = null;

function setOffline(value: boolean) {
	if (get(offline) === value) return;
	offline.set(value);
	if (offlineNotice !== null) dismiss(offlineNotice);
	offlineNotice = notify(
		value
			? {
					kind: 'connection',
					title: "You're offline",
					body: 'Your downloaded songs still play.',
					icon: 'icon-[mingcute--wifi-off-line]',
					tone: 'text-amber-300',
					duration: 8000
				}
			: {
					kind: 'connection',
					title: 'Back online',
					icon: 'icon-[mingcute--wifi-line]',
					tone: 'text-green-400',
					duration: 3000
				}
	);
	if (value) {
		// Checks every 20 s whether the connection is back
		checking ??= setInterval(check, 20_000);
	} else {
		if (checking) clearInterval(checking);
		checking = null;
		for (const callback of listeners) callback();
	}
}

/** Asked to see whether the connection is back: any answer counts (an error page too) */
const CHECKS = ['https://api.stamer-d.de/v2/stosufy/web-login', 'https://osu.ppy.sh/favicon.ico'];

async function check() {
	if (!navigator.onLine) return;
	for (const url of CHECKS) {
		try {
			await fetch(url, { method: url.endsWith('.ico') ? 'HEAD' : 'GET', cache: 'no-store' });
			setOffline(false);
			return;
		} catch {
			// (not this one: the next, else still offline)
		}
	}
}

if (typeof window !== 'undefined') {
	window.addEventListener('offline', () => setOffline(true));
	window.addEventListener('online', () => check());
	// (back to the app: the connection may be back too)
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && get(offline)) check();
	});
	if (!navigator.onLine) checking = setInterval(check, 20_000);
}
