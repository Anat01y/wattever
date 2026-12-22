#[cfg(desktop)]
mod serial;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.manage(serial::Serial::default()).invoke_handler(tauri::generate_handler![
        serial::serial_ports,
        serial::serial_open,
        serial::serial_write,
        serial::serial_close,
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
    builder.run(tauri::generate_context!()).expect("could not start WattEver");
}

/// The stock Quit item ends the process without a close request, which would skip the
/// "output is on" prompt. This one closes the window instead.
#[cfg(target_os = "macos")]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "Quit WattEver").accelerator("Cmd+Q").build(app)?;
    let main = SubmenuBuilder::new(app, "WattEver").about(None).separator().hide().hide_others().show_all().separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&main, &edit, &window]).build()
}
