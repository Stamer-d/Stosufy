// The editor's size limit (each file saved under it, for Discord and the like), kept for next
// time.

import { writable } from 'svelte/store';

const KEY = 'stosufy-edit-limit';

function load() {
	try {
		const value = Number(localStorage.getItem(KEY));
		return value > 0 ? value : 0;
	} catch {
		return 0;
	}
}

export const sizeLimit = writable(typeof window === 'undefined' ? 0 : load());
sizeLimit.subscribe((value) => {
	if (typeof window === 'undefined') return;
	try {
		localStorage.setItem(KEY, String(value));
	} catch {
		// (only a convenience)
	}
});
