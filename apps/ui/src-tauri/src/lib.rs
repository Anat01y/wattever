#[cfg(desktop)]
mod remote;
#[cfg(desktop)]
mod serial;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(desktop)]
    let builder = builder
        .manage(serial::Serial::default())
        .manage(remote::Remote::default())
        .invoke_handler(tauri::generate_handler![
            serial::serial_ports,
            serial::serial_open,
            serial::serial_write,
            serial::serial_close,
            save_text,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_send,
            remote::remote_kick,
        ]);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        use tauri::Manager;
        if event.id() == "quit" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        }
    });
    builder
        .run(tauri::generate_context!())
        .expect("could not start WattEver");
}

/// Asks where to save, then writes the file. Cancelling is not an error.
#[cfg(desktop)]
#[tauri::command(async)]
fn save_text(app: tauri::AppHandle, name: String, content: String) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(path) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(());
    };
    std::fs::write(path.into_path().map_err(|e| e.to_string())?, content).map_err(|e| format!("Could not save: {e}"))
}

/// The stock Quit item ends the process without a close request, which would skip the
/// "output is on" prompt. This one closes the window instead.
#[cfg(target_os = "macos")]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "Quit WattEver")
        .accelerator("Cmd+Q")
        .build(app)?;
    let main = SubmenuBuilder::new(app, "WattEver")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&main, &edit, &window]).build()
}
