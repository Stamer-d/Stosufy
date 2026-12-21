//! Stosufy in the background: its icon in the system tray (macOS: the menu bar) with the song
//! and the player's controls, and the mini player, a small window that stays on top. The player
//! itself is in the main window's page: what's chosen here goes there as events, and it says
//! what plays (src/lib/stores/background.ts).

use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalSize, WebviewUrl, WebviewWindowBuilder, Wry,
};

const MAIN: &str = "main";
const MINI: &str = "mini";
/// The mini player as a bar (as it opens), and with the big cover
const MINI_BAR: (f64, f64) = (340.0, 92.0);
const MINI_COVER: (f64, f64) = (300.0, 420.0);
/// How far from the corner of the screen it opens the first time
const MINI_MARGIN: f64 = 24.0;
/// The page saves what's left to save before the app quits: not waited for longer than this
const QUIT_WITHIN: Duration = Duration::from_secs(4);

/// The tray's menu items that change with the song (none: there's no tray here)
#[derive(Default)]
pub struct TrayState(Mutex<Option<TrayItems>>);

struct TrayItems {
    song: MenuItem<Wry>,
    toggle: MenuItem<Wry>,
    next: MenuItem<Wry>,
    previous: MenuItem<Wry>,
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        // (Linux's window managers place a window that was hidden anew)
        let hidden = cfg!(target_os = "linux") && !window.is_visible().unwrap_or(true);
        let at = window.outer_position().ok().filter(|_| hidden);
        let _ = window.show();
        if let Some(at) = at {
            let _ = window.set_position(at);
        }
        let _ = window.unminimize();
        let _ = window.set_focus();
        // (the page rests while it's in the tray)
        let _ = window.emit_to(MAIN, "app-shown", ());
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<TrayItems> {
    let item = |id: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    let items = TrayItems {
        song: item("song", "Nothing playing", false)?,
        toggle: item("toggle", "Play", false)?,
        next: item("next", "Next", false)?,
        previous: item("previous", "Previous", false)?,
    };
    let menu = Menu::with_items(
        app,
        &[
            &items.song,
            &PredefinedMenuItem::separator(app)?,
            &items.toggle,
            &items.next,
            &items.previous,
            &PredefinedMenuItem::separator(app)?,
            &item("mini", "Mini player", true)?,
            &item("open", "Open Stosufy", true)?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Quit Stosufy", true)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id(MAIN)
        .tooltip("Stosufy")
        .menu(&menu)
        // (macOS's menu bar icons open their menu; elsewhere a click opens the app)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "mini" => toggle_mini(app),
            "quit" => quit(app),
            id @ ("toggle" | "next" | "previous") => {
                let _ = app.emit_to(MAIN, "tray-command", id);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if !cfg!(target_os = "macos") {
                    show_main(tray.app_handle());
                }
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(items)
}

/// Puts the icon in the tray. Without one (a Linux desktop without its library, which is a
/// panic there) the app works as ever, only closing it quits it.
pub fn setup(app: &AppHandle) {
    let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build_tray(app)));
    match built {
        Ok(Ok(items)) => *app.state::<TrayState>().0.lock().unwrap() = Some(items),
        Ok(Err(error)) => eprintln!("No tray icon: {error}"),
        Err(_) => eprintln!("No tray icon: its library isn't installed"),
    }
}

/// Whether the app has its icon in the tray (closing the window can leave it there)
#[tauri::command]
pub fn tray_available(state: tauri::State<TrayState>) -> bool {
    state.0.lock().unwrap().is_some()
}

/// The song in the tray's menu and tooltip (none: nothing plays)
#[tauri::command]
pub fn tray_update(
    app: AppHandle,
    state: tauri::State<TrayState>,
    song: Option<String>,
    playing: bool,
) -> Result<(), String> {
    let items = state.0.lock().unwrap();
    let Some(items) = items.as_ref() else {
        return Ok(());
    };
    let loaded = song.is_some();
    let text = song.as_deref().unwrap_or("Nothing playing");
    let update = || -> tauri::Result<()> {
        // (& marks a menu's shortcut letter)
        items.song.set_text(text.replace('&', "&&"))?;
        items.toggle.set_text(if playing { "Pause" } else { "Play" })?;
        items.toggle.set_enabled(loaded)?;
        items.next.set_enabled(loaded)?;
        items.previous.set_enabled(loaded)?;
        if let Some(tray) = app.tray_by_id(MAIN) {
            tray.set_tooltip(Some(if loaded { text } else { "Stosufy" }))?;
        }
        Ok(())
    };
    update().map_err(|error| error.to_string())
}

/// Quits: the page is asked to save what's left first (it calls app_quit then)
fn quit(app: &AppHandle) {
    let _ = app.emit_to(MAIN, "app-quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WITHIN);
        app.exit(0);
    });
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn main_show(app: AppHandle) {
    show_main(&app);
}

/// Opens the mini player, or closes it. Async: on Windows a window made in a command that
/// isn't (or in a menu's event) blocks the app for ever.
#[tauri::command]
pub async fn mini_toggle(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(MINI) {
        return window.close().map_err(|error| error.to_string());
    }
    let (width, height) = MINI_BAR;
    let mut builder = WebviewWindowBuilder::new(&app, MINI, WebviewUrl::App("mini".into()))
        .title("Stosufy mini player")
        .inner_size(width, height)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true);
    // (GTK makes a window that can't be resized at least 200 high, whatever is asked for: there
    // its smallest and biggest size hold it)
    if cfg!(target_os = "linux") {
        builder = builder
            .resizable(true)
            .min_inner_size(width, height)
            .max_inner_size(width, height);
    }
    // The bottom right corner, above the taskbar; where it was the last time once it was moved
    // (the window-state plugin puts it there)
    let monitor = app
        .get_webview_window(MAIN)
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let at = area.position.to_logical::<f64>(scale);
        let size: LogicalSize<f64> = area.size.to_logical(scale);
        builder = builder.position(
            at.x + size.width - width - MINI_MARGIN,
            at.y + size.height - height - MINI_MARGIN,
        );
    }
    builder.build().map(|_| ()).map_err(|error| error.to_string())
}

/// The mini player with the big cover, or as a bar again. The corner nearest to the screen's
/// stays where it is: at the bottom it grows upwards, not off the screen.
#[tauri::command]
pub fn mini_resize(window: tauri::WebviewWindow, cover: bool) -> Result<(), String> {
    let resize = || -> tauri::Result<()> {
        let (width, height) = if cover { MINI_COVER } else { MINI_BAR };
        let scale = window.scale_factor()?;
        let to: PhysicalSize<i32> = LogicalSize::new(width, height).to_physical(scale);
        let from = window.inner_size()?.cast::<i32>();
        let mut at = window.outer_position()?;
        if let Some(monitor) = window.current_monitor()? {
            let area = monitor.work_area();
            let (left, top) = (area.position.x, area.position.y);
            let (wide, high) = (area.size.width as i32, area.size.height as i32);
            if at.x + from.width / 2 > left + wide / 2 {
                at.x += from.width - to.width;
            }
            if at.y + from.height / 2 > top + high / 2 {
                at.y += from.height - to.height;
            }
            at.x = at.x.min(left + wide - to.width).max(left);
            at.y = at.y.min(top + high - to.height).max(top);
        }
        // (see mini_toggle; without limits in between, one of them would be in the way)
        let limited = cfg!(target_os = "linux");
        if limited {
            window.set_min_size(None::<PhysicalSize<i32>>)?;
            window.set_max_size(None::<PhysicalSize<i32>>)?;
        }
        window.set_size(to)?;
        if limited {
            window.set_min_size(Some(to))?;
            window.set_max_size(Some(to))?;
        }
        window.set_position(at)
    };
    resize().map_err(|error| error.to_string())
}

fn toggle_mini(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = mini_toggle(app).await {
            eprintln!("Could not open the mini player: {error}");
        }
    });
}

/// The windows closed: the page is told the mini player is gone; without the main window (its
/// page plays the music) the app is over, also with the mini player or the tray icon left
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    match label {
        MINI => {
            let _ = app.emit_to(MAIN, "mini-closed", ());
        }
        MAIN => app.exit(0),
        _ => {}
    }
}
