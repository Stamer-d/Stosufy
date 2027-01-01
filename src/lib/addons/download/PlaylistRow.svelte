<script>
	// A playlist on the list of downloads: how many of its videos are done, what's downloading
	// now, all of it stopped or what's missing downloaded again; its videos shown when opened.
	import { slide } from 'svelte/transition';
	import CopyButton from '../files/CopyButton.svelte';
	import { dragOut } from '../files/dragout.ts';
	import { ms } from '../files/motion.ts';
	import { goOn, onBreak, removeGroup, retry, stopGroup } from './jobs.ts';

	/**
	 * `jobs`: its videos, in the playlist's order; `row`: one of them, as the list shows it;
	 * `summary`: what's downloaded of each (the format, …)
	 * @type {{
	 *   id: string,
	 *   jobs: import('./jobs.ts').DownloadJob[],
	 *   summary: string,
	 *   row: import('svelte').Snippet<[import('./jobs.ts').DownloadJob]>,
	 *   onshow: (path: string) => void,
	 *   onconvert?: (jobs: import('./jobs.ts').DownloadJob[]) => void
	 * }}
	 */
	let { id, jobs, summary, row, onshow, onconvert } = $props();

	/** Shown at first when it's opened (a channel has thousands) */
	const STEP = 50;
	/** Dragged out or copied together: at most this many files */
	const TOGETHER = 100;
	let open = $state(false);
	let limit = $state(STEP);

	let title = $derived(jobs[0].group?.title ?? '');
	let thumbnail = $derived(jobs.find((job) => job.info.thumbnail)?.info.thumbnail);
	let working = $derived(jobs.filter((job) => job.status === 'working'));
	let waiting = $derived(jobs.filter((job) => job.status === 'waiting').length);
	let failed = $derived(jobs.filter((job) => job.status === 'failed'));
	let missing = $derived(jobs.filter((job) => job.status === 'done' && job.missing));
	let done = $derived(jobs.filter((job) => job.status === 'done' && !job.missing));
	let saved = $derived(done.flatMap((job) => job.saved));
	let active = $derived(working.length + waiting > 0);
	/** What isn't there: failed, stopped when Stosufy was closed, or moved since */
	let again = $derived([...failed, ...missing]);
	/** 0–100, with how far those downloading now are */
	let percent = $derived(
		((done.length +
			missing.length +
			failed.length +
			working.reduce((sum, job) => sum + (job.percent ?? 0) / 100, 0)) /
			jobs.length) *
			100
	);
	/** On a break the site asked for (or offline): when it goes on */
	let pause = $derived($onBreak && waiting && !working.length ? $onBreak : null);
	let goesOn = $derived(
		pause
			? new Date(pause.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
			: ''
	);
	let progress = $derived(
		[
			`${done.length + missing.length} of ${jobs.length} done`,
			waiting && `${waiting} waiting`,
			failed.length && `${failed.length} failed`
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<li
	class="flex flex-col gap-2 p-3 rounded-xl bg-white/[0.04] ring-1 ring-white/5"
	aria-label={title}
	data-status={active ? 'working' : again.length ? 'failed' : 'done'}
>
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<button
			class="min-w-0 flex-1 basis-64 flex items-center gap-3 text-left cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
			aria-expanded={open}
			title={open ? 'Hide its videos' : 'Show its videos'}
			onclick={() => (open = !open)}
		>
			<span
				class="w-20 aspect-video shrink-0 rounded-md bg-black/40 overflow-hidden grid place-items-center"
			>
				{#if thumbnail}
					<img src={thumbnail} alt="" class="size-full object-cover" referrerpolicy="no-referrer" />
				{:else}
					<span class="icon-[mingcute--playlist-line] size-5 text-white/30"></span>
				{/if}
			</span>
			<span class="min-w-0 flex-1">
				<span class="flex items-center gap-1 font-semibold">
					<span class="truncate" {title}>{title}</span>
					<span
						class="icon-[mingcute--down-line] size-4 shrink-0 text-white/50 transition-transform {open
							? 'rotate-180'
							: ''}"
					></span>
				</span>
				<span class="block text-xs text-secondary-600">
					{jobs[0].info.site} · {summary} · {jobs.length}
					{jobs.length === 1 ? 'video' : 'videos'}
				</span>
			</span>
		</button>

		<div class="flex flex-wrap items-center justify-end gap-2 text-sm">
			{#if active}
				<div class="w-64 flex flex-col gap-1">
					<div
						class="h-1.5 rounded-full bg-white/10 overflow-hidden"
						role="progressbar"
						aria-label="Downloading {title}"
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={Math.round(percent)}
						aria-valuetext={progress}
					>
						<div
							class="h-full rounded-full bg-rose-400 transition-[width]"
							style="width: {percent}%"
						></div>
					</div>
					<p class="text-xs text-white/60 tabular-nums truncate" title={progress}>{progress}</p>
				</div>
			{:else}
				{#if saved.length}
					<button
						class="h-8 pl-2.5 pr-3 flex items-center gap-1.5 rounded-full font-semibold text-emerald-300 bg-emerald-400/10 hover:bg-emerald-400/20 cursor-pointer transition"
						title={saved.length > TOGETHER
							? 'Show them in their folder'
							: 'Drag them out into a folder, or click to show them in theirs'}
						use:dragOut={saved.length > TOGETHER ? [] : saved.map((file) => file.path)}
						onclick={() => onshow(saved[0].path)}
					>
						<span class="icon-[mingcute--check-circle-fill] size-4"></span>
						{saved.length}
						{saved.length === 1 ? 'file' : 'files'}
					</button>
					{#if saved.length <= TOGETHER}
						<CopyButton files={saved} />
					{/if}
					{#if onconvert}
						<button
							class="h-8 px-3 flex items-center gap-1.5 rounded-full font-semibold bg-white/[0.08] hover:bg-white/15 cursor-pointer transition"
							title="Make them into another format in the file converter"
							onclick={() => onconvert(done)}
						>
							<span class="icon-[mingcute--transfer-line] size-4"></span>
							Convert
						</button>
					{/if}
				{/if}
				{#if again.length}
					<button
						class="h-8 px-3 flex items-center gap-1.5 rounded-full font-semibold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer transition"
						title="Those that failed, were stopped or aren't there any more"
						onclick={() => retry(...again.map((job) => job.id))}
					>
						<span class="icon-[mingcute--download-3-line] size-4"></span>
						Download the missing {again.length}
					</button>
				{/if}
			{/if}
			{#if active}
				<button
					class="size-8 grid place-items-center rounded-full text-white/55 hover:text-white hover:bg-white/10 cursor-pointer transition"
					aria-label="Stop {title}"
					title="Stop (what's downloaded stays)"
					onclick={() => stopGroup(id)}
				>
					<span class="icon-[mingcute--stop-circle-line] size-4"></span>
				</button>
			{:else}
				<button
					class="size-8 grid place-items-center rounded-full text-white/55 hover:text-white hover:bg-white/10 cursor-pointer transition"
					aria-label="Remove {title}"
					title="Take it off the list (the files stay)"
					onclick={() => removeGroup(id)}
				>
					<span class="icon-[mingcute--close-line] size-4"></span>
				</button>
			{/if}
		</div>
	</div>

	{#if pause}
		<p class="flex flex-wrap items-center gap-1.5 text-xs text-amber-200" role="status">
			<span class="icon-[mingcute--time-line] size-3.5 shrink-0"></span>
			<span title={pause.message}>
				{pause.why === 'busy'
					? `${jobs[0].info.site} wants a break after so many: goes on by itself at ${goesOn}`
					: `${jobs[0].info.site} can't be reached: tried again at ${goesOn}`}
			</span>
			<button class="font-semibold underline cursor-pointer" onclick={goOn}>Go on now</button>
		</p>
	{/if}

	{#if open}
		<ul
			class="max-h-96 overflow-y-auto flex flex-col gap-1.5 pr-1"
			aria-label="Videos of {title}"
			transition:slide={{ duration: ms(150) }}
		>
			{#each jobs.slice(0, limit) as job (job.id)}
				{@render row(job)}
			{/each}
			{#if jobs.length > limit}
				<li class="flex justify-center py-1">
					<button
						class="h-8 px-3 rounded-full text-sm font-semibold text-white/60 hover:text-white hover:bg-white/10 cursor-pointer transition"
						onclick={() => (limit += STEP * 4)}
					>
						Show more ({jobs.length - limit} left)
					</button>
				</li>
			{/if}
		</ul>
	{/if}
</li>
