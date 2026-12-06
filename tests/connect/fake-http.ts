// Tauri's fetch, for connect.ts: each call handed to what the test put in `server.answer`
export const server: {
	answer: (init: RequestInit) => Promise<Response>;
	calls: number;
} = {
	answer: () => new Promise(() => {}),
	calls: 0
};

export function fetch(_url: string, init: RequestInit): Promise<Response> {
	server.calls++;
	return new Promise((resolve, reject) => {
		const signal = init.signal;
		if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
		signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
		server.answer(init).then(resolve, reject);
	});
}
