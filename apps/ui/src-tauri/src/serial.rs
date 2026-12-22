//! Desktop serial access: a byte pipe with no knowledge of the protocol.
use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::Serialize;
use serialport::{SerialPort, SerialPortType};
use tauri::{ipc::Channel, State};

const VENDOR: u16 = 0x2e3c;
const PRODUCT: u16 = 0x5740;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum Event {
    Data(Vec<u8>),
    Lost(String),
}

struct Connection {
    port: Box<dyn SerialPort>,
    stop: Arc<AtomicBool>,
    reader: JoinHandle<()>,
}

#[derive(Default)]
pub struct Serial(Mutex<Option<Connection>>);

#[tauri::command(async)]
pub fn serial_ports() -> Result<Vec<String>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .filter(|p| matches!(&p.port_type, SerialPortType::UsbPort(u) if u.vid == VENDOR && u.pid == PRODUCT))
        .map(|p| p.port_name)
        // macOS lists each device twice; the tty.* node waits for carrier detect.
        .filter(|name| !name.starts_with("/dev/tty."))
        .collect())
}

#[tauri::command(async)]
pub fn serial_open(path: String, events: Channel<Event>, serial: State<Serial>) -> Result<(), String> {
    if !serial_ports()?.contains(&path) {
        return Err("That port is not a supported supply".into());
    }
    let mut slot = serial.0.lock().unwrap();
    if let Some(old) = slot.take() {
        shut(old);
    }
    let port = serialport::new(&path, 115_200)
        .timeout(Duration::from_millis(100))
        .open()
        .map_err(|e| format!("Could not open {path}: {e}"))?;
    let mut input = port.try_clone().map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let reader = thread::spawn(move || {
        let mut buffer = [0u8; 1024];
        while !stopped.load(Ordering::Relaxed) {
            match input.read(&mut buffer) {
                Ok(0) => {
                    let _ = events.send(Event::Lost("The supply was unplugged".into()));
                    break;
                }
                Ok(n) => {
                    let _ = events.send(Event::Data(buffer[..n].to_vec()));
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::TimedOut | ErrorKind::Interrupted | ErrorKind::WouldBlock
                    ) => {}
                Err(_) => {
                    let _ = events.send(Event::Lost("The supply was unplugged".into()));
                    break;
                }
            }
        }
    });
    *slot = Some(Connection { port, stop, reader });
    Ok(())
}

#[tauri::command(async)]
pub fn serial_write(bytes: Vec<u8>, serial: State<Serial>) -> Result<(), String> {
    if !is_safe_frame(&bytes) {
        return Err("That is not a supported command".into());
    }
    let mut slot = serial.0.lock().unwrap();
    let connection = slot.as_mut().ok_or("Port is not open")?;
    connection.port.write_all(&bytes).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn serial_close(serial: State<Serial>) {
    if let Some(connection) = serial.0.lock().unwrap().take() {
        shut(connection);
    }
}

/// One complete read, write or session frame. Command 0xC0 would put the supply into
/// firmware-update mode, so it is refused here too and not only in the interface.
fn is_safe_frame(bytes: &[u8]) -> bool {
    matches!(bytes, [0xf1, 0xa1 | 0xb1 | 0xc1, _, len, rest @ ..] if rest.len() == *len as usize + 1)
}

fn shut(connection: Connection) {
    connection.stop.store(true, Ordering::Relaxed);
    let _ = connection.reader.join();
}

#[cfg(test)]
mod tests {
    use super::is_safe_frame;

    #[test]
    fn only_single_known_frames_reach_the_supply() {
        assert!(is_safe_frame(&[0xf1, 0xc1, 0, 1, 1, 2]));
        assert!(is_safe_frame(&[0xf1, 0xb1, 193, 4, 0, 0, 0, 0, 197]));
        assert!(!is_safe_frame(&[0xf1, 0xc0, 0, 1, 1, 2]));
        assert!(!is_safe_frame(&[0xf1, 0xc1, 0, 1, 1, 2, 0xf1, 0xc0, 0, 1, 1, 2]));
        assert!(!is_safe_frame(&[0xf1, 0xb1, 193]));
    }
}
