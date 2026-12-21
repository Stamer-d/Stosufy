<script>
	// How big a file may get: a size often asked for, or an own one, typed in as MB next to it.
	import { tick } from 'svelte';
	import Dropdown from './Dropdown.svelte';
	import { LIMITS, limitText, parseLimit } from './limits.ts';

	/** @type {{ value: number, onchange: (bytes: number) => void }} */
	let { value, onchange } = $props();

	const OWN = 'own';
	const isPreset = (bytes) => LIMITS.some((limit) => limit.value === bytes);

	/** "Own size" was chosen (one that isn't in the list is one anyway) */
	let choseOwn = $state(false);
	let own = $derived(choseOwn || !isPreset(value));
	/** What's being typed, null while nothing is: then the field shows the limit there is */
	let typed = $state(/** @type {string | null} */ (null));
	let text = $derived(typed ?? limitText(value));
	let wrong = $derived(typed !== null && parseLimit(typed) === null);
	let field = $state(/** @type {HTMLInputElement | undefined} */ (undefined));

	async function choose(chosen) {
		choseOwn = chosen === OWN;
		if (!choseOwn) return onchange(chosen);
		// (it starts from what was chosen before; from Discord's when that was any size)
		if (!value) onchange(LIMITS[2].value);
		await tick();
		field?.focus();
		field?.select();
	}

	/** Counts as it's typed, so a click on Export right after it takes it */
	function type(event) {
		typed = event.currentTarget.value;
		const bytes = parseLimit(typed);
		// (it stays an own one while it's typed: 20 on the way to 200)
		choseOwn = true;
		if (bytes !== null && bytes !== value) onchange(bytes);
	}
</script>

<Dropdown
	label="Size limit"
	icon="icon-[mingcute--arrow-down-line]"
	options={[...LIMITS, { value: OWN, label: 'Own size' }]}
	value={own ? OWN : value}
	onchange={choose}
/>
{#if own}
	<label
		class="h-10 px-3 flex items-center gap-1.5 rounded-lg bg-secondary-300 text-sm font-medium cursor-text focus-within:ring-2 {wrong
			? 'ring-2 ring-rose-400'
			: 'focus-within:ring-primary-300'}"
		title={wrong ? 'A number of MB, 0.1 or more' : 'The most a file may have'}
	>
		<input
			bind:this={field}
			class="bg-transparent text-center tabular-nums outline-none"
			style="width: calc({Math.max(2, text.length)}ch + 2px)"
			inputmode="decimal"
			autocomplete="off"
			maxlength="8"
			aria-label="Own size limit in MB"
			aria-invalid={wrong}
			value={text}
			oninput={type}
			onfocus={(event) => event.currentTarget.select()}
			onblur={() => (typed = null)}
			onkeydown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
		/>
		<span class="text-secondary-600">MB</span>
	</label>
{/if}
