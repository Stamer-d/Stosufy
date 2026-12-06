// Lets Node run connect.ts as it is, with the app's network and login swapped for stand-ins
// (fakes.ts): Tauri's fetch, the API, the login and the toasts. Imports without `.ts` get it.
const FAKES = {
	'@tauri-apps/plugin-http': 'fake-http',
	'../api': 'fake-api',
	'./auth': 'fake-auth',
	'./toast': 'fake-toast'
};

export async function resolve(specifier, context, next) {
	if (context.parentURL?.endsWith('/src/lib/stores/connect.ts') && FAKES[specifier])
		return next(new URL(`./${FAKES[specifier]}.ts`, import.meta.url).href, context);
	if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
		try {
			return await next(`${specifier}.ts`, context);
		} catch {
			// Not a .ts file: as it was
		}
	}
	return next(specifier, context);
}
