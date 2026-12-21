// The size limits of the converter and the editor (each file made to fit under one): those that
// are often asked for, and any other one in MB.

const MB = 1024 * 1024;

export const LIMITS = [
	{ value: 0, label: 'Any size' },
	{ value: 10 * MB, label: 'Up to 10 MB' },
	{ value: 20 * MB, label: 'Up to 20 MB', hint: 'Discord' },
	{ value: 25 * MB, label: 'Up to 25 MB', hint: 'Email' },
	{ value: 50 * MB, label: 'Up to 50 MB', hint: 'Discord with Nitro Basic' },
	{ value: 100 * MB, label: 'Up to 100 MB' }
];

/** The most MB that can be typed in (100 GB) */
const MOST = 100_000;

/** A size typed in as MB ("35", "9.5", "9,5", "35 MB") in bytes; null if it's none */
export function parseLimit(text: string): number | null {
	const [, digits] = /^\s*(\d+(?:[.,]\d*)?|[.,]\d+)\s*(?:mb)?\s*$/i.exec(text) ?? [];
	const mb = Number(digits?.replace(',', '.'));
	// (at least 0.1 MB: nothing to look at or listen to fits in less)
	return mb >= 0.1 && mb <= MOST ? Math.round(mb * MB) : null;
}

/** A limit as the MB to type in: 36700160 → "35" */
export const limitText = (bytes: number) => String(+(bytes / MB).toFixed(2));
