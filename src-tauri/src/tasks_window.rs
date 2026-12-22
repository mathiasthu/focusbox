use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "tasks";

// Keep the URL and label fixed here. The main window needs no generic webview creation permission.
// `x`/`y` place a new window where the Tasks header was pulled out to: points from the
// top-left of the main window's page (the page's own screen coordinates are per display,
// so they put the window on the wrong one). Without them the window goes back to where it
// last was; the first time the system picks the spot. Its last size comes back either way.
// `quiet` is the reopening at app start: the main window keeps the keyboard, unless the
// two windows overlap. Then Tasks stays in front, or it would come back hidden behind main.
#[tauri::command]
pub async fn open_tasks_window<R: Runtime>(
    app: AppHandle<R>,
    x: Option<f64>,
    y: Option<f64>,
    quiet: Option<bool>,
) -> Result<(), String> {
    let quiet = quiet.unwrap_or(false);
    if let Some(window) = app.get_webview_window(LABEL) {
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html?view=tasks".into()))
        .title("Focusbox · Tasks")
        .inner_size(440.0, 690.0)
        .min_inner_size(320.0, 340.0)
        // Hidden until it has its remembered place and size, so it does not jump.
        .visible(false)
        .focused(!quiet)
        .disable_drag_drop_handler();
    let mut placed = false;
    if let (Some(x), Some(y), Some(main)) = (x, y, app.get_webview_window("main")) {
        if let (true, true, Ok(corner), Ok(scale)) = (x.is_finite(), y.is_finite(), main.inner_position(), main.scale_factor()) {
            builder = builder.position(corner.x as f64 / scale + x, corner.y as f64 / scale + y);
            placed = true;
        }
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    let main = app.get_webview_window("main");
    // The rest runs on the main thread. From this thread the plugin's restore would hold
    // its lock while asking the main thread for the window's size, and the main thread,
    // busy registering the new window with the same plugin, would wait for that lock:
    // the app froze the moment Tasks was opened.
    app.run_on_main_thread(move || {
        #[cfg(desktop)]
        {
            use tauri_plugin_window_state::{StateFlags, WindowExt};
            let flags = if placed { StateFlags::SIZE } else { StateFlags::SIZE | StateFlags::POSITION };
            // A place on a display that is no longer there is skipped by the plugin.
            let _ = window.restore_state(flags);
        }
        #[cfg(not(desktop))]
        let _ = placed;
        let _ = window.show();
        if !quiet {
            let _ = window.set_focus();
        } else if let Some(main) = main {
            // Showing a window takes the keyboard and puts it in front. Hand the keyboard
            // back (that also raises main), but never un-hide main or cover Tasks with it.
            let apart = matches!((frame(&window), frame(&main)), (Some(a), Some(b)) if !overlaps(a, b));
            if apart && main.is_visible().unwrap_or(false) {
                let _ = main.set_focus();
            }
        }
    })
    .map_err(|e| e.to_string())
}

/// A window's outer frame in screen pixels: left, top, width, height.
type Frame = (i32, i32, u32, u32);

fn frame<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Option<Frame> {
    let (at, size) = (window.outer_position().ok()?, window.outer_size().ok()?);
    Some((at.x, at.y, size.width, size.height))
}

/// Whether two frames share any area. Touching edges do not count.
fn overlaps(a: Frame, b: Frame) -> bool {
    let (ar, ab) = (a.0 as i64 + a.2 as i64, a.1 as i64 + a.3 as i64);
    let (br, bb) = (b.0 as i64 + b.2 as i64, b.1 as i64 + b.3 as i64);
    (a.0 as i64) < br && (b.0 as i64) < ar && (a.1 as i64) < bb && (b.1 as i64) < ab
}

#[tauri::command]
pub async fn close_tasks_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::overlaps;

    #[test]
    fn side_by_side_windows_do_not_overlap() {
        // Main on the left, Tasks to its right with a gap, then edge to edge.
        assert!(!overlaps((0, 0, 1380, 1080), (1396, 0, 596, 1080)));
        assert!(!overlaps((0, 0, 1380, 1080), (1380, 0, 596, 1080)));
        // One above the other on a display below the first.
        assert!(!overlaps((100, -900, 800, 600), (100, 0, 800, 600)));
    }

    #[test]
    fn a_window_on_top_of_another_overlaps() {
        assert!(overlaps((526, 1368, 1160, 700), (600, 1429, 888, 520)));
        // Only a corner.
        assert!(overlaps((0, 0, 500, 500), (499, 499, 300, 300)));
        assert!(overlaps((499, 499, 300, 300), (0, 0, 500, 500)));
    }
}
