//! Optional Wi-Fi remote: serves the app's own interface and relays bytes between paired
//! browsers and the desktop interface. Off until the user turns it on.
use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State as Shared;
use axum::http::{header, HeaderMap, Response, StatusCode, Uri};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::{mpsc, oneshot};

const PORT: u16 = 8150;
const MAX_CLIENTS: usize = 4;
const MAX_WRONG_CODES: u32 = 5;
const MAX_MESSAGE: usize = 4096;
const CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; \
    font-src 'self' data:; connect-src 'self' ws:; frame-ancestors 'none'";

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    Joined {
        id: u32,
    },
    Data {
        id: u32,
        bytes: Vec<u8>,
    },
    Left {
        id: u32,
    },
    /// Too many wrong codes: pairing is locked until sharing is restarted.
    Locked,
}

#[derive(Serialize)]
pub struct Info {
    url: String,
    code: String,
}

struct Server {
    app: AppHandle,
    code: String,
    wrong: AtomicU32,
    next_id: AtomicU32,
    events: Channel<Event>,
    clients: Mutex<HashMap<u32, mpsc::Sender<Vec<u8>>>>,
}

#[derive(Default)]
pub struct Remote(Mutex<Option<(Arc<Server>, oneshot::Sender<()>)>>);

fn new_code() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(format!("{:06}", u64::from_le_bytes(bytes) % 1_000_000))
}

/// The address of the default network interface. Connecting a UDP socket sends nothing.
fn local_ip() -> Option<IpAddr> {
    // Lets development builds be tested without opening the system firewall.
    if cfg!(debug_assertions) && std::env::var_os("WATTEVER_REMOTE_LOOPBACK").is_some() {
        return Some(IpAddr::from([127, 0, 0, 1]));
    }
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    socket.local_addr().ok().map(|a| a.ip())
}

#[tauri::command]
pub async fn remote_start(app: AppHandle, events: Channel<Event>, remote: State<'_, Remote>) -> Result<Info, String> {
    remote_stop(remote.clone());
    let ip = local_ip().ok_or("This computer is not on a network")?;
    let listener = match tokio::net::TcpListener::bind((ip, PORT)).await {
        Ok(listener) => listener,
        Err(_) => tokio::net::TcpListener::bind((ip, 0))
            .await
            .map_err(|e| e.to_string())?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let code = new_code()?;
    let server = Arc::new(Server {
        app,
        code: code.clone(),
        wrong: AtomicU32::new(0),
        next_id: AtomicU32::new(1),
        events,
        clients: Mutex::default(),
    });
    let router = Router::new()
        .route("/ws", get(upgrade))
        .fallback(asset)
        .with_state(server.clone());
    let (stop, stopped) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = async { axum::serve(listener, router).await } => {}
            _ = stopped => {}
        }
    });
    *remote.0.lock().unwrap() = Some((server, stop));
    Ok(Info {
        url: format!("http://{ip}:{port}/"),
        code,
    })
}

#[tauri::command]
pub fn remote_stop(remote: State<'_, Remote>) {
    if let Some((server, stop)) = remote.0.lock().unwrap().take() {
        let _ = stop.send(());
        server.clients.lock().unwrap().clear(); // Dropping the senders closes each socket.
    }
}

#[tauri::command]
pub fn remote_send(id: u32, bytes: Vec<u8>, remote: State<'_, Remote>) {
    if let Some((server, _)) = remote.0.lock().unwrap().as_ref() {
        let mut clients = server.clients.lock().unwrap();
        // A phone too slow to keep up is dropped instead of building a backlog.
        if clients.get(&id).is_some_and(|c| c.try_send(bytes).is_err()) {
            clients.remove(&id);
        }
    }
}

#[tauri::command]
pub fn remote_kick(id: u32, remote: State<'_, Remote>) {
    if let Some((server, _)) = remote.0.lock().unwrap().as_ref() {
        server.clients.lock().unwrap().remove(&id);
    }
}

async fn asset(Shared(server): Shared<Arc<Server>>, uri: Uri) -> impl IntoResponse {
    let path = if uri.path() == "/" { "/index.html" } else { uri.path() };
    let Some(asset) = server.app.asset_resolver().get(path.to_string()) else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::empty())
            .unwrap();
    };
    let mut bytes = asset.bytes;
    if path == "/index.html" {
        // Tells the interface it is a remote.
        bytes = String::from_utf8_lossy(&bytes)
            .replacen("<html", "<html data-remote", 1)
            .into_bytes();
    }
    Response::builder()
        .header(header::CONTENT_TYPE, asset.mime_type)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::X_FRAME_OPTIONS, "DENY")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .body(Body::from(bytes))
        .unwrap()
}

/// Only pages served by this server may connect, so other websites cannot reach the supply.
fn same_origin(headers: &HeaderMap) -> bool {
    let value = |name| headers.get(name).and_then(|v| v.to_str().ok());
    match (value(header::ORIGIN), value(header::HOST)) {
        (Some(origin), Some(host)) => origin.strip_prefix("http://") == Some(host),
        _ => false,
    }
}

async fn upgrade(Shared(server): Shared<Arc<Server>>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response<Body> {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(MAX_MESSAGE)
        .on_upgrade(move |socket| client(server, socket))
}

async fn client(server: Arc<Server>, mut socket: WebSocket) {
    if server.wrong.load(Ordering::SeqCst) >= MAX_WRONG_CODES {
        let _ = socket.send(Message::Text("locked".into())).await;
        return;
    }
    let first = tokio::time::timeout(Duration::from_secs(10), socket.recv()).await;
    let Ok(Some(Ok(Message::Text(code)))) = first else {
        return;
    };
    // Count the attempt before checking it, so parallel guesses cannot pass the limit.
    let attempts = server.wrong.fetch_add(1, Ordering::SeqCst);
    if attempts >= MAX_WRONG_CODES || code.as_str() != server.code {
        if attempts + 1 == MAX_WRONG_CODES {
            let _ = server.events.send(Event::Locked);
        }
        let reply = if attempts + 1 >= MAX_WRONG_CODES {
            "locked"
        } else {
            "wrong"
        };
        let _ = socket.send(Message::Text(reply.into())).await;
        return;
    }
    server.wrong.fetch_sub(1, Ordering::SeqCst);

    let id = server.next_id.fetch_add(1, Ordering::SeqCst);
    let (sender, mut outgoing) = mpsc::channel::<Vec<u8>>(256);
    let full = {
        let mut clients = server.clients.lock().unwrap();
        let full = clients.len() >= MAX_CLIENTS;
        if !full {
            clients.insert(id, sender);
        }
        full
    };
    if full {
        let _ = socket.send(Message::Text("full".into())).await;
        return;
    }
    let _ = server.events.send(Event::Joined { id });
    let (mut sink, mut stream) = socket.split();
    if sink.send(Message::Text("ok".into())).await.is_ok() {
        loop {
            tokio::select! {
                message = outgoing.recv() => match message {
                    Some(bytes) => if sink.send(Message::Binary(bytes.into())).await.is_err() { break },
                    None => break,
                },
                message = stream.next() => match message {
                    Some(Ok(Message::Binary(bytes))) => { let _ = server.events.send(Event::Data { id, bytes: bytes.to_vec() }); }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
            }
        }
    }
    let _ = sink.close().await;
    server.clients.lock().unwrap().remove(&id);
    let _ = server.events.send(Event::Left { id });
}
