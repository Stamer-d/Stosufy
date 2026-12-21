use tauri::Manager;

mod clipboard;
mod fetch;
mod ffmpeg;
pub mod mcp;
mod tray;
mod ytdlp;

/// Opened by Claude (see mcp.rs): the window starts minimized instead of in front
fn in_background(args: &[String]) -> bool {
    args.iter().any(|arg| arg == "--background")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First, so a second start hands over to the running app before anything else starts
        // (with the deep-link feature it passes on its link, e.g. the login or an invite)
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if in_background(&argv) {
                return;
            }
            // (also out of the tray)
            tray::show_main(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        // Remembers folders the user picked (e.g. the osu! Songs folder) across restarts
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_drpc::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_prevent_default::debug())
        .manage(ffmpeg::FfmpegState::default())
        .manage(clipboard::ClipboardState::default())
        .manage(ytdlp::YtdlpState::default())
        .manage(tray::TrayState::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                tray::on_window_destroyed(window.app_handle(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            ffmpeg::ffmpeg_status,
            ffmpeg::ffmpeg_install,
            ffmpeg::ffmpeg_run,
            ffmpeg::ffmpeg_probe,
            ffmpeg::ffmpeg_cancel,
            ffmpeg::files_pick,
            ffmpeg::files_replace,
            ffmpeg::files_read,
            clipboard::copy_files,
            clipboard::clipboard_link,
            ytdlp::ytdlp_status,
            ytdlp::ytdlp_install,
            ytdlp::deno_install,
            ytdlp::ytdlp_info,
            ytdlp::ytdlp_download,
            ytdlp::cookies_info,
            ytdlp::cookies_add,
            ytdlp::cookies_remove,
            ytdlp::ytdlp_cancel,
            mcp::mcp_status,
            mcp::mcp_set_enabled,
            mcp::mcp_set_allow_changes,
            mcp::mcp_ready,
            mcp::mcp_reply,
            mcp::mcp_claude_desktop,
            mcp::mcp_connect_claude_desktop,
            mcp::mcp_disconnect_claude_desktop,
            tray::tray_available,
            tray::tray_update,
            tray::app_quit,
            tray::main_show,
            tray::mini_toggle,
            tray::mini_resize
        ])
        .setup(|app| {
            mcp::setup(app.handle());
            tray::setup(app.handle());
            if in_background(&std::env::args().collect::<Vec<_>>()) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.minimize();
                }
            }
            // (off the start's way: it could be big)
            let handle = app.handle().clone();
            std::thread::spawn(move || ffmpeg::clean_work_folders(&handle));
            // The login link (stosufynew://) opens the app. On Linux this needs the desktop's
            // tools (xdg-utils): without them the app still starts, just without the link
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(error) = app.deep_link().register_all() {
                    eprintln!("Could not register the login link: {error}");
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| match event {
            // (a conversion that's still running ends with the app)
            tauri::RunEvent::Exit => {
                app.state::<ffmpeg::FfmpegState>().stop_all();
                app.state::<ytdlp::YtdlpState>().stop_all();
            }
            // macOS: a click on the Dock icon brings the window back
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => tray::show_main(app),
            _ => {}
        });
}
