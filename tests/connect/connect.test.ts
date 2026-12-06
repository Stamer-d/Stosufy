// Stosufy Connect's connection (src/lib/stores/connect.ts) over a stand-in network: it comes
// back after the stream drops (and loads what Claude changed meanwhile), never gives up,
// gives up on an answer that doesn't come, and connects again after the computer slept, when
// the network is back and when the server's keep-alives stop.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
(globalThis as any).window = new EventTarget();

const { server } = await import('./fake-http.ts');
const { keyStore } = await import('./fake-auth.ts');
const { connect, useConnectPlayer, onConnectCommand } =
	await import('../../src/lib/stores/connect.ts');

/** Lets the promises in between run (the stand-in network answers in them) */
async function settle() {
	for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
}
async function wait(ms: number) {
	mock.timers.tick(ms);
	await settle();
}

const STATE = {
	devices: [{ id: 'me', name: 'PC', kind: 'computer', isActive: false }],
	activeDeviceId: null,
	playback: null,
	queue: null,
	queueVersion: 1,
	command: null,
	serverTime: 1_800_000_000_000
};

/** A stream the test writes to: events, comments, its end */
function stream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
	const encode = (text: string) => controller.enqueue(new TextEncoder().encode(text));
	return {
		response: new Response(body, { status: 200 }),
		state: (extra = {}) =>
			encode(`data: ${JSON.stringify({ data: { connect: { ...STATE, ...extra } } })}\n\n`),
		keepAlive: () => encode(':\n\n'),
		end: () => controller.close()
	};
}

const refreshes: unknown[] = [];
onConnectCommand('refresh', (data) => refreshes.push(data));

/** The streams the server opened, the newest last */
const streams: ReturnType<typeof stream>[] = [];
const open = async () => {
	streams.push(stream());
	return streams.at(-1)!.response;
};
server.answer = open;
const latest = () => streams.at(-1)!;

useConnectPlayer(
	{
		state: () => null,
		queue: () => null,
		watch() {},
		play() {},
		pause() {},
		next() {},
		previous() {},
		seek() {},
		setVolume() {},
		setShuffle() {},
		setRepeat() {},
		playSongs() {},
		queueSong() {},
		jumpTo() {},
		takeOver() {},
		release() {}
	},
	true
);

test('connects once logged in', async () => {
	keyStore.set({ access_token: 'x', refresh_token: 'r', expiry_time: 0 });
	await settle();
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
	assert.equal(server.calls, 1);
	assert.equal(refreshes.length, 0, 'the first connection loads nothing again');
});

test('back after the stream drops, with what Claude changed meanwhile', async () => {
	latest().end();
	await settle();
	assert.equal(get(connect).status, 'connecting');
	await wait(1000);
	assert.equal(server.calls, 2);
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
	assert.deepEqual(refreshes, [{ what: ['playlists', 'favourites'] }]);
});

test('never gives up while the server is gone, and is back when it is', async () => {
	server.answer = async () => {
		throw new Error('offline');
	};
	latest().end();
	await settle();
	// (1, 2, 5, 10, 20, 30 s, then said so)
	for (const delay of [1000, 2000, 5000, 10000, 20000, 30000]) await wait(delay);
	assert.equal(get(connect).status, 'error');
	const calls = server.calls;
	await wait(60_000);
	assert.equal(server.calls, calls + 1, 'tried again after a minute');
	server.answer = open;
	await wait(60_000);
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
});

test("an answer that doesn't come is given up on, and tried again", async () => {
	server.answer = () => new Promise(() => {});
	latest().end();
	await settle();
	await wait(1000);
	const calls = server.calls;
	await wait(29_000);
	assert.equal(server.calls, calls, 'still waiting for the answer');
	server.answer = open;
	// (given up on at 30 s, tried again 2 s after)
	await wait(1000);
	await wait(2000);
	assert.equal(server.calls, calls + 1);
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
});

test('after the computer slept: connected again (its connection may be dead)', async () => {
	const calls = server.calls;
	const asleep = latest();
	// (a quarter of an hour passes, no timer running)
	mock.timers.setTime(Date.now() + 15 * 60_000);
	await wait(15_000);
	assert.equal(server.calls, calls + 1);
	asleep.end();
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
});

test('the network back: connected again', async () => {
	const calls = server.calls;
	(globalThis as any).window.dispatchEvent(new Event('online'));
	await settle();
	assert.equal(server.calls, calls + 1);
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
});

test("the server's keep-alives stop: connected again; while they come, not", async () => {
	latest().keepAlive();
	await settle();
	const calls = server.calls;
	for (let i = 0; i < 8; i++) {
		await wait(15_000);
		latest().keepAlive();
	}
	await settle();
	assert.equal(server.calls, calls, 'alive: left as it is');
	const silent = latest();
	for (let i = 0; i < 7; i++) await wait(15_000);
	assert.equal(server.calls, calls + 1);
	silent.end();
	latest().state();
	await settle();
	assert.equal(get(connect).status, 'live');
});

test('without keep-alives, a quiet connection is left as it is', async () => {
	const calls = server.calls;
	// (ten minutes, the timers running all along: not a sleep)
	for (let i = 0; i < 40; i++) await wait(15_000);
	assert.equal(server.calls, calls);
	assert.equal(get(connect).status, 'live');
});
