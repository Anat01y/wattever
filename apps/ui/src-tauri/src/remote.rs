//! Optional Wi-Fi remote: serves the app's own interface and relays bytes between paired
//! browsers and the desktop interface. Off until the user turns it on.
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Extension, Request, State as Shared};
use axum::http::{header, HeaderMap, Response, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, State};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};

const PORT: u16 = 8150;
const MAX_CLIENTS: usize = 4;
/// Wrong codes from one address before it is refused, and from all addresses together.
const MAX_WRONG_CODES: u32 = 5;
const MAX_WRONG_TOTAL: u32 = 50;
const MAX_MESSAGE: usize = 4096;
const MAX_CONNECTIONS: usize = 64;
const MAX_CONNECTIONS_PER_ADDRESS: usize = 16;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(60);
const CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; \
    font-src 'self' data:; connect-src 'self' ws:; frame-ancestors 'none'";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    /// A phone gave the right code and waits for the user at the computer.
    Asking {
        id: u32,
        address: String,
    },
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
    /// Too many wrong codes in total: new phones are refused until sharing is restarted.
    Locked,
}

#[derive(Serialize)]
pub struct Info {
    url: String,
    code: String,
}

type Assets = Box<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

struct Server {
    address: SocketAddr,
    assets: Assets,
    events: Box<dyn Fn(Event) + Send + Sync>,
    code: String,
    next_id: AtomicU32,
    wrong: Mutex<HashMap<IpAddr, u32>>,
    /// Addresses the user has allowed, so a phone that slept can come back by itself.
    allowed: Mutex<HashSet<IpAddr>>,
    asking: Mutex<HashMap<u32, oneshot::Sender<bool>>>,
    clients: Mutex<HashMap<u32, mpsc::Sender<Vec<u8>>>>,
    connections: Mutex<HashMap<IpAddr, usize>>,
    /// Turns true when sharing ends. Every connection watches it.
    ended: watch::Sender<bool>,
}

/// One open connection. Kept until both its request and its socket are finished.
struct Permit(Arc<Server>, IpAddr);

impl Permit {
    fn take(server: &Arc<Server>, ip: IpAddr) -> Option<Arc<Self>> {
        let mut open = server.connections.lock().unwrap();
        let mine = open.get(&ip).copied().unwrap_or(0);
        if mine >= MAX_CONNECTIONS_PER_ADDRESS || open.values().sum::<usize>() >= MAX_CONNECTIONS {
            return None;
        }
        open.insert(ip, mine + 1);
        Some(Arc::new(Permit(server.clone(), ip)))
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut open = self.0.connections.lock().unwrap();
        match open.get_mut(&self.1) {
            Some(count) if *count > 1 => *count -= 1,
            _ => {
                open.remove(&self.1);
            }
        }
    }
}

#[derive(Default)]
pub struct Remote(Mutex<Option<Arc<Server>>>);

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

impl Server {
    fn new(address: SocketAddr, code: String, assets: Assets, events: Box<dyn Fn(Event) + Send + Sync>) -> Arc<Self> {
        Arc::new(Server {
            address,
            assets,
            events,
            code,
            next_id: AtomicU32::new(1),
            wrong: Mutex::default(),
            allowed: Mutex::default(),
            asking: Mutex::default(),
            clients: Mutex::default(),
            connections: Mutex::default(),
            ended: watch::Sender::new(false),
        })
    }

    fn stop(&self) {
        self.ended.send_replace(true);
        self.asking.lock().unwrap().clear();
        self.clients.lock().unwrap().clear();
    }

    /// Checks a code and counts it if it is wrong. One lock, so parallel guesses cannot pass the limit.
    fn check(&self, ip: IpAddr, code: &str) -> Result<(), &'static str> {
        let known = self.allowed.lock().unwrap().contains(&ip);
        let mut wrong = self.wrong.lock().unwrap();
        let total: u32 = wrong.values().sum();
        // Someone else's guesses must not shut out a phone that is already trusted.
        if wrong.get(&ip).is_some_and(|n| *n >= MAX_WRONG_CODES) || (total >= MAX_WRONG_TOTAL && !known) {
            return Err("locked");
        }
        if code == self.code {
            return Ok(());
        }
        let mine = wrong.entry(ip).or_default();
        *mine += 1;
        let locked = *mine >= MAX_WRONG_CODES;
        if total + 1 == MAX_WRONG_TOTAL {
            (self.events)(Event::Locked);
        }
        Err(if locked { "locked" } else { "wrong" })
    }
}

async fn until_ended(ended: &mut watch::Receiver<bool>) {
    let _ = ended.wait_for(|ended| *ended).await;
}

async fn serve(listener: TcpListener, server: Arc<Server>) {
    let router = Router::new()
        .route("/ws", get(upgrade))
        .fallback(asset)
        .layer(middleware::from_fn_with_state(server.clone(), own_host))
        .with_state(server.clone());
    let mut ended = server.ended.subscribe();
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            _ = until_ended(&mut ended) => return,
        };
        let Ok((stream, peer)) = accepted else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Some(permit) = Permit::take(&server, peer.ip()) else {
            continue;
        };
        let service = TowerToHyperService::new(router.clone().layer(Extension(permit)));
        let mut ended = server.ended.subscribe();
        tokio::spawn(async move {
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADER_TIMEOUT)
                .keep_alive(false)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::select! {
                _ = tokio::time::timeout(REQUEST_TIMEOUT, connection) => {}
                _ = until_ended(&mut ended) => {}
            }
        });
    }
}

#[tauri::command]
pub async fn remote_start(app: AppHandle, events: Channel<Event>, remote: State<'_, Remote>) -> Result<Info, String> {
    remote_stop(remote.clone());
    let ip = local_ip().ok_or("This computer is not on a network")?;
    let listener = match TcpListener::bind((ip, PORT)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind((ip, 0)).await.map_err(|e| e.to_string())?,
    };
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let code = new_code()?;
    let server = Server::new(
        address,
        code.clone(),
        Box::new(move |path| {
            let asset = app.asset_resolver().get(path.to_string())?;
            Some((asset.bytes, asset.mime_type))
        }),
        Box::new(move |event| {
            let _ = events.send(event);
        }),
    );
    if let Some(old) = remote.0.lock().unwrap().replace(server.clone()) {
        old.stop();
    }
    tauri::async_runtime::spawn(serve(listener, server));
    Ok(Info {
        url: format!("http://{address}/"),
        code,
    })
}

#[tauri::command]
pub fn remote_stop(remote: State<'_, Remote>) {
    if let Some(server) = remote.0.lock().unwrap().take() {
        server.stop();
    }
}

/// The user's answer to `Event::Asking`.
#[tauri::command]
pub fn remote_answer(id: u32, allow: bool, remote: State<'_, Remote>) {
    if let Some(server) = remote.0.lock().unwrap().as_ref() {
        if let Some(answer) = server.asking.lock().unwrap().remove(&id) {
            let _ = answer.send(allow);
        }
    }
}

#[tauri::command]
pub fn remote_send(id: u32, bytes: Vec<u8>, remote: State<'_, Remote>) {
    if let Some(server) = remote.0.lock().unwrap().as_ref() {
        let mut clients = server.clients.lock().unwrap();
        // A phone too slow to keep up is dropped instead of building a backlog.
        if clients.get(&id).is_some_and(|c| c.try_send(bytes).is_err()) {
            clients.remove(&id);
        }
    }
}

#[tauri::command]
pub fn remote_kick(id: u32, remote: State<'_, Remote>) {
    if let Some(server) = remote.0.lock().unwrap().as_ref() {
        server.clients.lock().unwrap().remove(&id);
    }
}

/// Refuses requests addressed to any other name, so a website cannot point its own domain
/// at this computer (DNS rebinding).
async fn own_host(Shared(server): Shared<Arc<Server>>, request: Request, next: Next) -> Response<Body> {
    let host = request.headers().get(header::HOST).and_then(|v| v.to_str().ok());
    if host != Some(server.address.to_string().as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(request).await
}

async fn asset(Shared(server): Shared<Arc<Server>>, uri: Uri) -> impl IntoResponse {
    let path = if uri.path() == "/" { "/index.html" } else { uri.path() };
    let Some((mut bytes, mime)) = (server.assets)(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if path == "/index.html" {
        // Tells the interface it is a remote.
        bytes = String::from_utf8_lossy(&bytes)
            .replacen("<html", "<html data-remote", 1)
            .into_bytes();
    }
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::X_FRAME_OPTIONS, "DENY")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .body(Body::from(bytes))
        .unwrap()
}

async fn upgrade(
    Shared(server): Shared<Arc<Server>>,
    Extension(permit): Extension<Arc<Permit>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response<Body> {
    // Only pages served by this server may connect, so other websites cannot reach the supply.
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if origin != Some(format!("http://{}", server.address).as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| async move {
            let mut ended = server.ended.subscribe();
            tokio::select! {
                _ = client(server, permit.1, socket) => {}
                _ = until_ended(&mut ended) => {}
            }
            drop(permit);
        })
}

/// Removes a phone however its connection ends, including when sharing stops.
struct Leave(Arc<Server>, u32);

impl Drop for Leave {
    fn drop(&mut self) {
        self.0.asking.lock().unwrap().remove(&self.1);
        self.0.clients.lock().unwrap().remove(&self.1);
        (self.0.events)(Event::Left { id: self.1 });
    }
}

async fn refuse(mut socket: WebSocket, reason: &'static str) {
    let _ = socket.send(Message::Text(reason.into())).await;
}

async fn client(server: Arc<Server>, ip: IpAddr, mut socket: WebSocket) {
    let first = tokio::time::timeout(Duration::from_secs(10), socket.recv()).await;
    let Ok(Some(Ok(Message::Text(code)))) = first else {
        return;
    };
    if let Err(reason) = server.check(ip, &code) {
        return refuse(socket, reason).await;
    }

    let id = server.next_id.fetch_add(1, Ordering::SeqCst);
    let known = server.allowed.lock().unwrap().contains(&ip);
    if !known {
        let (answer, answered) = oneshot::channel();
        let full = {
            let mut asking = server.asking.lock().unwrap();
            let full = asking.len() >= MAX_CLIENTS;
            if !full {
                asking.insert(id, answer);
            }
            full
        };
        if full {
            return refuse(socket, "full").await;
        }
        let _waiting = Leave(server.clone(), id);
        (server.events)(Event::Asking {
            id,
            address: ip.to_string(),
        });
        let allowed = tokio::select! {
            answer = tokio::time::timeout(APPROVAL_TIMEOUT, answered) => matches!(answer, Ok(Ok(true))),
            _ = socket.recv() => return, // It left, or spoke before it was allowed to.
        };
        if !allowed {
            return refuse(socket, "refused").await;
        }
        server.allowed.lock().unwrap().insert(ip);
    }
    run(server, id, socket).await;
}

async fn run(server: Arc<Server>, id: u32, mut socket: WebSocket) {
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
        return refuse(socket, "full").await;
    }
    let _joined = Leave(server.clone(), id);
    (server.events)(Event::Joined { id });
    if socket.send(Message::Text("ok".into())).await.is_err() {
        return;
    }
    let (mut sink, mut stream) = socket.split();
    loop {
        tokio::select! {
            message = outgoing.recv() => match message {
                Some(bytes) => if sink.send(Message::Binary(bytes.into())).await.is_err() { break },
                None => break,
            },
            message = stream.next() => match message {
                Some(Ok(Message::Binary(bytes))) => (server.events)(Event::Data { id, bytes: bytes.to_vec() }),
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
    let _ = sink.close().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as Text};
    use tokio_tungstenite::WebSocketStream;

    type Events = Arc<Mutex<Vec<Event>>>;

    /// `answer` is what the user says to every new phone; None leaves them waiting.
    async fn start(answer: Option<bool>) -> (Arc<Server>, Events) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let events = Events::default();
        let log = events.clone();
        let (ask, mut asked) = mpsc::unbounded_channel();
        let server = Server::new(
            listener.local_addr().unwrap(),
            "123456".into(),
            Box::new(|path| (path == "/index.html").then(|| (b"<html>".to_vec(), "text/html".into()))),
            Box::new(move |event| {
                if let Event::Asking { id, .. } = event {
                    let _ = ask.send(id);
                }
                log.lock().unwrap().push(event);
            }),
        );
        tokio::spawn(serve(listener, server.clone()));
        let answering = server.clone();
        tokio::spawn(async move {
            while let Some(id) = asked.recv().await {
                if let (Some(allow), Some(sender)) = (answer, answering.asking.lock().unwrap().remove(&id)) {
                    let _ = sender.send(allow);
                }
            }
        });
        (server, events)
    }

    async fn socket(server: &Server, host: &str) -> Option<WebSocketStream<TcpStream>> {
        let stream = TcpStream::connect(server.address).await.unwrap();
        let mut request = format!("ws://{host}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", format!("http://{host}").parse().unwrap());
        Some(tokio_tungstenite::client_async(request, stream).await.ok()?.0)
    }

    async fn pair(server: &Server, code: &str) -> (String, WebSocketStream<TcpStream>) {
        let mut socket = socket(server, &server.address.to_string()).await.unwrap();
        socket.send(Text::Text(code.into())).await.unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(5), socket.next()).await;
        (
            reply.unwrap().unwrap().unwrap().into_text().unwrap().to_string(),
            socket,
        )
    }

    async fn get(server: &Server, host: &str) -> String {
        let mut stream = TcpStream::connect(server.address).await.unwrap();
        stream
            .write_all(format!("GET / HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut reply = String::new();
        let _ = stream.read_to_string(&mut reply).await;
        reply
    }

    #[tokio::test]
    async fn serves_the_page_only_under_its_own_address() {
        let (server, _) = start(Some(true)).await;
        let page = get(&server, &server.address.to_string()).await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("<html data-remote>"));
        assert!(get(&server, "evil.example:8150").await.starts_with("HTTP/1.1 403"));
        assert!(socket(&server, "evil.example:8150").await.is_none());
    }

    #[tokio::test]
    async fn asks_once_per_phone_and_relays_bytes() {
        let (server, events) = start(Some(true)).await;
        let (reply, mut phone) = pair(&server, "123456").await;
        assert_eq!(reply, "ok");
        phone.send(Text::Binary(vec![1, 2].into())).await.unwrap();
        phone.close(None).await.unwrap();
        while phone.next().await.is_some() {}
        assert_eq!(pair(&server, "123456").await.0, "ok");
        let events = events.lock().unwrap();
        assert_eq!(events.iter().filter(|e| matches!(e, Event::Asking { .. })).count(), 1);
        assert!(events
            .iter()
            .any(|e| matches!(e, Event::Data { bytes, .. } if bytes == &[1, 2])));
    }

    #[tokio::test]
    async fn a_refused_phone_never_joins() {
        let (server, events) = start(Some(false)).await;
        assert_eq!(pair(&server, "123456").await.0, "refused");
        assert!(!events.lock().unwrap().iter().any(|e| matches!(e, Event::Joined { .. })));
    }

    #[tokio::test]
    async fn parallel_guesses_cannot_pass_the_limit() {
        let (server, _) = start(Some(true)).await;
        let guesses = (0..8).map(|_| async { pair(&server, "000000").await.0 });
        let replies = futures_util::future::join_all(guesses).await;
        assert_eq!(replies.iter().filter(|r| *r == "wrong").count(), 4);
        assert_eq!(pair(&server, "123456").await.0, "locked");
    }

    #[test]
    fn a_stranger_cannot_lock_out_other_phones() {
        let address = "192.0.2.1:8150".parse().unwrap();
        let server = Server::new(address, "123456".into(), Box::new(|_| None), Box::new(|_| {}));
        let ip = |n: u8| IpAddr::from([192, 0, 2, n]);
        server.allowed.lock().unwrap().insert(ip(200));
        for _ in 0..9 {
            let _ = server.check(ip(2), "000000");
        }
        assert_eq!(server.check(ip(2), "123456"), Err("locked"));
        assert_eq!(server.check(ip(3), "123456"), Ok(()));
        for n in 10..30 {
            for _ in 0..5 {
                let _ = server.check(ip(n), "000000");
            }
        }
        assert_eq!(server.wrong.lock().unwrap().values().sum::<u32>(), MAX_WRONG_TOTAL);
        assert_eq!(server.check(ip(99), "123456"), Err("locked"));
        assert_eq!(server.check(ip(200), "123456"), Ok(()));
    }

    #[tokio::test]
    async fn idle_connections_are_capped_and_closed_when_sharing_ends() {
        let (server, events) = start(Some(true)).await;
        let (_, mut phone) = pair(&server, "123456").await;
        let mut idle = Vec::new();
        for _ in 0..40 {
            idle.push(TcpStream::connect(server.address).await.unwrap());
        }
        // The last one was over the limit, so it is closed at once.
        let mut byte = [0u8; 1];
        let last = tokio::time::timeout(Duration::from_secs(5), idle.last_mut().unwrap().read(&mut byte)).await;
        assert!(!matches!(last.unwrap(), Ok(n) if n > 0));
        assert_eq!(
            server.connections.lock().unwrap().values().sum::<usize>(),
            MAX_CONNECTIONS_PER_ADDRESS
        );
        server.stop();
        let closed = async { while matches!(phone.next().await, Some(Ok(_))) {} };
        tokio::time::timeout(Duration::from_secs(5), closed).await.unwrap();
        for _ in 0..100 {
            if server.connections.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(server.connections.lock().unwrap().is_empty());
        assert!(events.lock().unwrap().iter().any(|e| matches!(e, Event::Left { .. })));
    }

    #[tokio::test]
    async fn oversized_messages_end_the_connection() {
        let (server, _) = start(Some(true)).await;
        let mut socket = socket(&server, &server.address.to_string()).await.unwrap();
        let _ = socket.send(Text::Text("1".repeat(MAX_MESSAGE + 1).into())).await;
        let reply = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await
            .unwrap();
        assert!(!matches!(reply, Some(Ok(Text::Text(_)))));
    }
}
