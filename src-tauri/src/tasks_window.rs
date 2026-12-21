use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "tasks";

// Keep the URL and label fixed here. The main window needs no generic webview creation permission.
// `x`/`y` (screen points) place a new window where the Tasks header was pulled out to;
// without them the system picks the spot.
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
    if let (Some(x), Some(y)) = (x, y) {
        if x.is_finite() && y.is_finite() {
            builder = builder.position(x.max(0.0), y.max(0.0));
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
