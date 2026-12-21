use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "tasks";

// Keep the URL and label fixed here. The main window needs no generic webview creation permission.
// `x`/`y` place a new window where the Tasks header was pulled out to: points from the
// top-left of the main window's page (the page's own screen coordinates are per display,
// so they put the window on the wrong one). Without them the system picks the spot.
#[tauri::command]
pub async fn open_tasks_window<R: Runtime>(app: AppHandle<R>, x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html?view=tasks".into()))
        .title("Focusbox · Tasks")
        .inner_size(440.0, 690.0)
        .min_inner_size(320.0, 340.0)
        .disable_drag_drop_handler();
    if let (Some(x), Some(y), Some(main)) = (x, y, app.get_webview_window("main")) {
        if let (true, true, Ok(corner), Ok(scale)) = (x.is_finite(), y.is_finite(), main.inner_position(), main.scale_factor()) {
            builder = builder.position(corner.x as f64 / scale + x, corner.y as f64 / scale + y);
        }
    }
    builder
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_tasks_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}
