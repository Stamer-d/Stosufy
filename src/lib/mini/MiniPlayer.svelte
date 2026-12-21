<script lang="ts">
	// The mini player: the song and its controls in a small window over the others, as a bar or
	// with the big cover. The music plays in the main window (see protocol.ts).
	import { onMount } from 'svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { emitTo, listen } from '@tauri-apps/api/event';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import Range from '#lib/components/Range.svelte';
	import {
		MINI_CALL,
		MINI_COMMAND,
		MINI_SONG,
		MINI_STATE,
		miniPosition,
		type MiniCommand,
		type MiniSong,
		type MiniState
	} from './protocol';

	let song: MiniSong | null = $state(null);
	let player: MiniState | null = $state(null);
	let coverFailed = $state(false);

	// (which of its two sizes the window has: also right when it opens as it was the last time)
	let height = $state(0);
	let big = $derived(height > 200);

	const send = (command: MiniCommand) => emitTo('main', MINI_COMMAND, command);
	const hello = () => send({ type: 'hello' });

	onMount(() => {
		const stops = [
			listen<MiniSong | null>(MINI_SONG, ({ payload }) => {
				song = payload;
				coverFailed = false;
			}),
			listen<MiniState>(MINI_STATE, ({ payload }) => {
				player = payload;
				now = Date.now();
			}),
			listen(MINI_CALL, hello)
		];
		// (asked once the answers are listened for)
		Promise.all(stops).then(hello);
		return () => stops.forEach((stop) => stop.then((off) => off()));
	});

	$effect(() => {
		document.documentElement.dataset.accent = player?.accent ?? 'violet';
	});

	// The position goes on by itself between what the main window says
	let now = $state(Date.now());
	$effect(() => {
		if (!player?.playing) return;
		const timer = setInterval(() => (now = Date.now()), 250);
		return () => clearInterval(timer);
	});
	/** Dragged there: shown right away, sent once the slider rests a moment */
	let dragged: number | null = $state(null);
	let position = $derived(dragged ?? (player ? miniPosition(player, now) : 0));
	let seekTimer: ReturnType<typeof setTimeout> | undefined;
	function seek(value: number) {
		dragged = value;
		clearTimeout(seekTimer);
		seekTimer = setTimeout(async () => {
			await send({ type: 'seek', value });
			if (player) player = { ...player, position: value, at: Date.now() };
			now = Date.now();
			dragged = null;
		}, 120);
	}

	/** The volume while it's changed with the mouse wheel, shown for a moment */
	let shownVolume: number | null = $state(null);
	let volumeTimer: ReturnType<typeof setTimeout> | undefined;
	const VOLUME_STEP = 0.05;
	function onwheel(event: WheelEvent) {
		if (player?.volume == null || !event.deltaY) return;
		const from = shownVolume ?? player.volume;
		shownVolume = Math.min(1, Math.max(0, from - Math.sign(event.deltaY) * VOLUME_STEP));
		send({ type: 'volume', value: shownVolume });
		clearTimeout(volumeTimer);
		volumeTimer = setTimeout(() => (shownVolume = null), 1000);
	}

	function onkeydown(event: KeyboardEvent) {
		// (Space on a button is that one's)
		if (event.target instanceof HTMLElement && event.target.closest('button')) return;
		if (event.code !== 'Space') return;
		event.preventDefault();
		send({ type: 'toggle' });
	}

	const time = (seconds: number) =>
		`${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

	const SMALL =
		'size-7 grid place-items-center rounded-full cursor-pointer transition disabled:opacity-30 disabled:pointer-events-none';
	const PLAIN = 'text-white/70 hover:text-white';
	const WINDOW =
		'size-6 grid place-items-center rounded-md cursor-pointer text-white/80 hover:text-white hover:bg-white/20 transition';
</script>

<svelte:window bind:innerHeight={height} {onwheel} {onkeydown} />

{#snippet cover(classes: string)}
	{#if song?.cover && !coverFailed}
		<img
			src={song.cover}
			alt=""
			draggable="false"
			class="object-cover pointer-events-none {classes}"
			onerror={() => (coverFailed = true)}
		/>
	{:else}
		<div class="grid place-items-center bg-secondary-300 pointer-events-none {classes}">
			<img src="/NoLetterLogo.png" alt="" draggable="false" class="w-2/5 opacity-60" />
		</div>
	{/if}
{/snippet}

{#snippet names()}
	<div class="min-w-0 pointer-events-none">
		<p class="text-sm leading-tight font-semibold truncate">{song?.title ?? 'Nothing playing'}</p>
		<p class="mt-0.5 text-xs leading-tight text-white/60 truncate">
			{#if player?.device}
				<span class="text-primary-500">On {player.device}</span> ·
			{/if}
			{song?.artist ?? 'Choose a song in Stosufy'}
		</p>
	</div>
{/snippet}

{#snippet controls()}
	<button
		title="Previous"
		aria-label="Previous"
		class="{SMALL} {PLAIN}"
		disabled={!song}
		onclick={() => send({ type: 'previous' })}
	>
		<span class="icon-[mingcute--skip-previous-fill] size-[18px]"></span>
	</button>
	<button
		title={player?.playing ? 'Pause' : 'Play'}
		aria-label={player?.playing ? 'Pause' : 'Play'}
		class="{big
			? 'size-10'
			: 'size-8'} grid place-items-center rounded-full bg-white text-black cursor-pointer transition hover:scale-105 disabled:opacity-30 disabled:pointer-events-none"
		disabled={!song}
		onclick={() => send({ type: 'toggle' })}
	>
		<span
			class="{player?.playing ? 'icon-[mingcute--pause-fill]' : 'icon-[mingcute--play-fill]'} {big
				? 'size-5'
				: 'size-[18px]'}"
		></span>
	</button>
	<button
		title="Next"
		aria-label="Next"
		class="{SMALL} {PLAIN}"
		disabled={!song || !player?.canSkip}
		onclick={() => send({ type: 'next' })}
	>
		<span class="icon-[mingcute--skip-forward-fill] size-[18px]"></span>
	</button>
{/snippet}

{#snippet like()}
	{@const liked = !!player?.liked}
	<button
		title={liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
		aria-label={liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
		aria-pressed={liked}
		class="-mr-1.5 {SMALL} {liked ? 'text-primary-500 hover:text-primary-400' : PLAIN}"
		disabled={player?.liked == null}
		onclick={() => send({ type: 'like' })}
	>
		<span
			class="{liked ? 'icon-[mingcute--heart-fill]' : 'icon-[mingcute--heart-line]'} size-[18px]"
		></span>
	</button>
{/snippet}

{#snippet windowButtons()}
	<div
		class="absolute top-1.5 right-1.5 flex gap-0.5 rounded-lg p-0.5 bg-black/80 backdrop-blur-md opacity-0 transition-opacity group-hover/mini:opacity-100 group-focus-within/mini:opacity-100"
	>
		<button
			title={big ? 'Smaller' : 'Bigger, with the cover'}
			aria-label={big ? 'Smaller' : 'Bigger, with the cover'}
			class={WINDOW}
			onclick={() => invoke('mini_resize', { cover: !big })}
		>
			<span
				class="{big
					? 'icon-[mingcute--fold-vertical-line]'
					: 'icon-[mingcute--unfold-vertical-line]'} size-4"
			></span>
		</button>
		<button
			title="Open Stosufy"
			aria-label="Open Stosufy"
			class={WINDOW}
			onclick={() => invoke('main_show')}
		>
			<span class="icon-[mingcute--external-link-line] size-4"></span>
		</button>
		<button
			title="Close"
			aria-label="Close"
			class={WINDOW}
			onclick={() => getCurrentWindow().close()}
		>
			<span class="icon-[mingcute--close-line] size-4"></span>
		</button>
	</div>
{/snippet}

<!-- Dragged anywhere but on its buttons (what isn't one lets the pointer through to it) -->
<!-- (clip, not hidden: the slider at the bottom sticks out a bit, and would scroll it all up) -->
<main
	class="group/mini relative h-screen overflow-clip bg-app ring-1 ring-inset ring-white/10"
	data-tauri-drag-region
>
	{#if song}
		<!-- The cover's colors behind it all -->
		<div class="absolute inset-0 pointer-events-none">
			{@render cover('size-full blur-2xl scale-125 opacity-45')}
		</div>
	{/if}

	{#if big}
		<div class="relative h-full flex flex-col p-3 pointer-events-none">
			{@render cover('w-full aspect-square rounded-lg shadow-lg shadow-black/40')}
			<div class="mt-3 flex items-center justify-between gap-2">
				{@render names()}
				<div class="pointer-events-auto shrink-0">{@render like()}</div>
			</div>
			<div class="mt-auto pointer-events-auto flex items-center gap-2" data-tauri-drag-region>
				<span class="text-[11px] text-white/60 tabular-nums">{time(position)}</span>
				<Range
					label="Where the song is"
					value={position}
					max={player?.duration || 1}
					step={0.1}
					disabled={!song}
					onchange={seek}
				/>
				<span class="text-[11px] text-white/60 tabular-nums">{time(player?.duration ?? 0)}</span>
			</div>
			<div
				class="mt-1 pointer-events-auto flex items-center justify-center gap-3"
				data-tauri-drag-region
			>
				{@render controls()}
			</div>
		</div>
	{:else}
		<!-- (centered above the bar at the bottom) -->
		<div class="relative h-full flex items-center gap-3 px-2.5 pb-1 pointer-events-none">
			{@render cover('size-[72px] shrink-0 rounded-lg shadow-lg shadow-black/40')}
			<div class="min-w-0 flex-1 flex flex-col gap-1">
				{@render names()}
				<div class="flex items-center gap-1 pointer-events-auto" data-tauri-drag-region>
					<div class="-ml-1.5 flex items-center gap-1">{@render controls()}</div>
					<span
						class="ml-auto text-[11px] text-white/60 tabular-nums pointer-events-none"
						class:invisible={!song}
					>
						{time(position)} / {time(player?.duration ?? 0)}
					</span>
					{@render like()}
				</div>
			</div>
		</div>
		<!-- (the keyboard's outline inside: around it, the window's edges would cut it off) -->
		<div class="absolute inset-x-0 bottom-0 flex [&_input]:-outline-offset-2">
			<Range
				label="Where the song is"
				value={position}
				max={player?.duration || 1}
				step={0.1}
				disabled={!song}
				onchange={seek}
			/>
		</div>
	{/if}

	{@render windowButtons()}

	{#if shownVolume !== null}
		<div
			class="absolute left-1/2 -translate-x-1/2 {big
				? 'top-6'
				: 'top-1/2 -translate-y-1/2'} flex items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs font-semibold tabular-nums pointer-events-none"
			role="status"
		>
			<span
				class="{shownVolume === 0
					? 'icon-[mingcute--volume-mute-line]'
					: 'icon-[mingcute--volume-line]'} size-4"
			></span>
			{Math.round(shownVolume * 100)}%
		</div>
	{/if}
</main>
