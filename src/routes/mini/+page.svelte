<script>
	// The mini player's window (made in src-tauri/src/tray.rs). Outside of the (app) group: the
	// app's layout would start the player, the login and the settings a second time.
	import '../../app.css';
	import MiniPlayer from '#lib/mini/MiniPlayer.svelte';
</script>

<MiniPlayer />
