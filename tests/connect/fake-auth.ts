import { writable } from 'svelte/store';
export const keyStore = writable({ access_token: '', refresh_token: '', expiry_time: 0 });
export async function freshToken() {
	return 'token';
}
