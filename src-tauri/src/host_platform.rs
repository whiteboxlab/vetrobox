//! VetroBox 2.0 Host Platform Runtime:
//! 1. Async `tokio::net::TcpListener` dual-mode loopback server (legacy `{` JSON-line IPC + HTTP/1.1 `/v1/*` API)
//!    - Concurrency semaphore (32), 2s read timeout, 256 KB body cap, mandatory `Connection: close`
//!    - Strict `Host` header check (`127.0.0.1:<port>` / `localhost:<port>`) against DNS rebinding
//!    - Mandatory `Authorization: Bearer <token>` on ALL `/v1/*` routes, zero `Access-Control-Allow-Origin: *`
//! 2. `vetromod://` custom URI scheme handler with built-in `/_sdk/bridge.js`, path-traversal barrier,
//!    path-scoped per-module CSP (including `_sdk/`), `Access-Control-Allow-Origin: *`, and `nosniff`.
//! 3. Rust-side loopback health prober so `tauri.conf.json` `connect-src` never widens to `127.0.0.1:*`.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use vetrobox_core::ipc::{write_ipc_endpoint, IpcEndpoint, IpcEvent};
use vetrobox_core::time_util::now_ms;
use vetrobox_core::*;

pub const MAX_IPC_CONCURRENCY: usize = 32;
pub const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
pub const MAX_HTTP_BODY_BYTES: usize = 256 * 1024;
pub const IPC_IO_TIMEOUT: Duration = Duration::from_secs(2);

/// Lightweight (<1.5 KB) zero-dependency bridge served at `vetromod://_sdk/bridge.js`.
pub const VETROMOD_BRIDGE_JS: &str = r#"(function(){
  if (window.__vetroboxBridge) return;
  var pending = new Map();
  var seq = 1;
  var listeners = { theme: [], context: [], visibility: [] };
  function applyTheme(msg) {
    if (!msg) return;
    if (msg.theme) document.documentElement.dataset.theme = msg.theme;
    if (msg.tokens && typeof msg.tokens === "object") {
      Object.keys(msg.tokens).forEach(function(k) {
        document.documentElement.style.setProperty(k, String(msg.tokens[k]));
      });
    }
    if (msg.transparent !== false) {
      document.documentElement.style.background = "transparent";
      if (document.body) document.body.style.background = "transparent";
    }
  }
  window.addEventListener("message", function(ev) {
    var d = ev.data;
    if (!d || typeof d !== "object" || typeof d.type !== "string") return;
    if (d.type === "vb:theme") {
      applyTheme(d);
      listeners.theme.forEach(function(fn) { try { fn(d); } catch(_) {} });
    } else if (d.type === "vb:context") {
      listeners.context.forEach(function(fn) { try { fn(d); } catch(_) {} });
    } else if (d.type === "vb:visibility") {
      listeners.visibility.forEach(function(fn) { try { fn(d); } catch(_) {} });
    } else if (d.type === "vb:rpc:res" && d.reqId && pending.has(d.reqId)) {
      var slot = pending.get(d.reqId);
      pending.delete(d.reqId);
      if (d.ok) slot.resolve(d.data); else slot.reject(new Error(d.error || "rpc error"));
    }
  });
  window.addEventListener("keydown", function(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      window.parent.postMessage({ type: "vb:rpc", reqId: "hk-" + (seq++), method: "hotkey.forward", params: { key: "Ctrl+K" } }, "*");
    } else if (e.key === "Escape") {
      window.parent.postMessage({ type: "vb:rpc", reqId: "hk-" + (seq++), method: "hotkey.forward", params: { key: "Escape" } }, "*");
    }
  });
  window.__vetroboxBridge = {
    version: 1,
    on: function(ev, fn) { if (listeners[ev]) listeners[ev].push(fn); },
    rpc: function(method, params) {
      return new Promise(function(resolve, reject) {
        var reqId = "vb-" + (seq++);
        pending.set(reqId, { resolve: resolve, reject: reject });
        window.parent.postMessage({ type: "vb:rpc", reqId: reqId, method: method, params: params || {} }, "*");
        setTimeout(function() {
          if (pending.has(reqId)) { pending.delete(reqId); reject(new Error("rpc timeout")); }
        }, 5000);
      });
    }
  };
  try {
    var q = new URLSearchParams(window.location.search);
    var qt = q.get("vb_theme");
    if (qt === "obsidian" || qt === "daylight") document.documentElement.dataset.theme = qt;
  } catch(_) {}
  window.parent.postMessage({ type: "vb:ready", v: 1 }, "*");
})();
"#;

#[derive(Debug, Clone)]
pub enum HostNotify {
    DbChanged {
        actor: String,
        message: Option<String>,
        item_id: Option<String>,
    },
    Notice(TransientNotice),
    ReminderPreview(Box<ReminderPayload>),
    ShowMain,
    SignalArrived(Box<SignalRecord>),
    PacksChanged {
        pack_id: Option<String>,
        message: Option<String>,
    },
}

pub type NotifyCallback = Arc<dyn Fn(HostNotify) + Send + Sync + 'static>;

pub fn is_valid_loopback_host(host_header: &str, expected_port: u16) -> bool {
    let h = host_header.trim().to_ascii_lowercase();
    h == format!("127.0.0.1:{expected_port}") || h == format!("localhost:{expected_port}")
}

fn json_http_response(status_code: u16, status_text: &str, body: &serde_json::Value) -> Vec<u8> {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
    let header = format!(
        "HTTP/1.1 {status_code} {status_text}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\r\n",
        payload.len()
    );
    let mut out = Vec::with_capacity(header.len() + payload.len());
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(&payload);
    out
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(k.to_string(), v.to_string());
        } else {
            map.insert(pair.to_string(), String::new());
        }
    }
    map
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

enum HttpParseError {
    BadRequest(&'static str),
    PayloadTooLarge,
    Io,
}

async fn read_http_request(stream: &mut TcpStream) -> std::result::Result<ParsedHttpRequest, HttpParseError> {
    let mut reader = BufReader::new(stream);
    let mut header_bytes = 0usize;

    let mut req_line_bytes = Vec::new();
    let n = reader
        .read_until(b'\n', &mut req_line_bytes)
        .await
        .map_err(|_| HttpParseError::Io)?;
    if n == 0 {
        return Err(HttpParseError::BadRequest("empty request"));
    }
    header_bytes += n;
    if header_bytes > MAX_HTTP_HEADER_BYTES {
        return Err(HttpParseError::PayloadTooLarge);
    }
    let req_line = std::str::from_utf8(&req_line_bytes)
        .map_err(|_| HttpParseError::BadRequest("non-utf8 request line"))?;
    let mut parts = req_line.trim_end_matches(['\r', '\n']).split_whitespace();
    let method = parts
        .next()
        .ok_or(HttpParseError::BadRequest("missing method"))?
        .to_ascii_uppercase();
    if !method.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err(HttpParseError::BadRequest("malformed HTTP method"));
    }
    let raw_target = parts
        .next()
        .ok_or(HttpParseError::BadRequest("missing target"))?;
    let http_ver = parts
        .next()
        .ok_or(HttpParseError::BadRequest("missing HTTP version"))?;
    if !http_ver.starts_with("HTTP/1.") {
        return Err(HttpParseError::BadRequest("unsupported HTTP version"));
    }
    let (path, query) = match raw_target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (raw_target.to_string(), String::new()),
    };

    let mut headers = HashMap::new();
    loop {
        let mut line_bytes = Vec::new();
        let read_n = reader
            .read_until(b'\n', &mut line_bytes)
            .await
            .map_err(|_| HttpParseError::Io)?;
        if read_n == 0 {
            break;
        }
        header_bytes += read_n;
        if header_bytes > MAX_HTTP_HEADER_BYTES {
            return Err(HttpParseError::PayloadTooLarge);
        }
        let line = std::str::from_utf8(&line_bytes)
            .map_err(|_| HttpParseError::BadRequest("non-utf8 header"))?;
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = match headers.get("content-length") {
        Some(v) => v
            .parse::<usize>()
            .map_err(|_| HttpParseError::BadRequest("invalid content-length"))?,
        None => 0,
    };
    if content_len > MAX_HTTP_BODY_BYTES {
        return Err(HttpParseError::PayloadTooLarge);
    }

    let mut body = vec![0u8; content_len];
    if content_len > 0 {
        reader
            .read_exact(&mut body)
            .await
            .map_err(|_| HttpParseError::Io)?;
    }

    Ok(ParsedHttpRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn dispatch_http_v1(
    req: ParsedHttpRequest,
    expected_port: u16,
    expected_token: &str,
    store: &Arc<Mutex<Store>>,
    notify: &NotifyCallback,
) -> Vec<u8> {
    // 1. Strict Host header check against DNS rebinding
    let Some(host_hdr) = req.headers.get("host") else {
        return json_http_response(
            403,
            "Forbidden",
            &serde_json::json!({"ok": false, "error": "missing Host header"}),
        );
    };
    if !is_valid_loopback_host(host_hdr, expected_port) {
        return json_http_response(
            403,
            "Forbidden",
            &serde_json::json!({"ok": false, "error": "invalid Host header (loopback only)"}),
        );
    }

    // 2. Mandatory Bearer token on ALL /v1/* endpoints (including /v1/health)
    let auth_ok = req
        .headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(|tok| tok.trim() == expected_token)
        .unwrap_or(false);
    if !auth_ok {
        return json_http_response(
            401,
            "Unauthorized",
            &serde_json::json!({"ok": false, "error": "invalid or missing bearer token"}),
        );
    }

    // 3. Method allowlist: reject DELETE / TRACE / PATCH / OPTIONS / CONNECT cleanly with 405
    if !matches!(req.method.as_str(), "GET" | "POST" | "PUT") {
        return json_http_response(
            405,
            "Method Not Allowed",
            &serde_json::json!({"ok": false, "error": format!("method '{}' not allowed", req.method)}),
        );
    }

    // 4. Reject raw path traversal patterns anywhere in request path before segment routing
    let path_lower = req.path.to_ascii_lowercase();
    if path_lower.contains("..")
        || path_lower.contains("%2e")
        || path_lower.contains("%2f")
        || path_lower.contains("%5c")
        || path_lower.contains('\\')
    {
        return json_http_response(
            400,
            "Bad Request",
            &serde_json::json!({"ok": false, "error": "invalid path encoding or traversal"}),
        );
    }

    let segs: Vec<&str> = req
        .path
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();

    match (req.method.as_str(), segs.as_slice()) {
        // GET /v1/health
        ("GET", ["v1", "health"]) => {
            let (logical_today, theme) = if let Ok(s) = store.lock() {
                let cfg = s.get_settings().unwrap_or_default();
                let today = vetrobox_core::time_util::logical_date_for_ms(
                    now_ms(),
                    cfg.rollover_hour,
                    cfg.rollover_minute,
                );
                (today, cfg.theme)
            } else {
                (String::new(), "obsidian".to_string())
            };
            json_http_response(
                200,
                "OK",
                &serde_json::json!({
                    "ok": true,
                    "data": {
                        "version": env!("CARGO_PKG_VERSION"),
                        "logical_today": logical_today,
                        "theme": theme,
                        "host_pid": std::process::id(),
                    }
                }),
            )
        }

        // PUT /v1/widgets/:module_id/pulse
        ("PUT", ["v1", "widgets", module_id, "pulse"]) => {
            if let Err(e) = validate_module_id(module_id) {
                return json_http_response(
                    400,
                    "Bad Request",
                    &serde_json::json!({"ok": false, "error": e.to_string()}),
                );
            }
            let mut input: UpsertPulseInput = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(e) => {
                    return json_http_response(
                        400,
                        "Bad Request",
                        &serde_json::json!({"ok": false, "error": format!("invalid pulse JSON: {e}")}),
                    );
                }
            };
            input.module_id = (*module_id).to_string();
            let res = store
                .lock()
                .map_err(|e| VetroError::Validation(e.to_string()))
                .and_then(|mut s| s.upsert_pulse_widget(module_id, input));
            match res {
                Ok(widget) => {
                    notify(HostNotify::DbChanged {
                        actor: format!("mod:{module_id}"),
                        message: None,
                        item_id: None,
                    });
                    json_http_response(200, "OK", &serde_json::json!({"ok": true, "data": widget}))
                }
                Err(e) => {
                    let code = if matches!(e, VetroError::NotFound(_)) { 404 } else { 400 };
                    json_http_response(
                        code,
                        if code == 404 { "Not Found" } else { "Bad Request" },
                        &serde_json::json!({"ok": false, "error": e.to_string()}),
                    )
                }
            }
        }

        // POST /v1/signals
        ("POST", ["v1", "signals"]) => {
            let input: PushSignalInput = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(e) => {
                    return json_http_response(
                        400,
                        "Bad Request",
                        &serde_json::json!({"ok": false, "error": format!("invalid signal JSON: {e}")}),
                    );
                }
            };
            let res = store
                .lock()
                .map_err(|e| VetroError::Validation(e.to_string()))
                .and_then(|mut s| s.push_signal(input));
            match res {
                Ok(sig) => {
                    notify(HostNotify::DbChanged {
                        actor: format!("mod:{}", sig.module_id),
                        message: None,
                        item_id: None,
                    });
                    if sig.route_hint == SignalRouteHint::Pet
                        || sig.severity == SignalSeverity::Critical
                    {
                        notify(HostNotify::SignalArrived(Box::new(sig.clone())));
                    }
                    json_http_response(200, "OK", &serde_json::json!({"ok": true, "data": sig}))
                }
                Err(e) => {
                    let code = if matches!(e, VetroError::NotFound(_)) { 404 } else { 400 };
                    json_http_response(
                        code,
                        if code == 404 { "Not Found" } else { "Bad Request" },
                        &serde_json::json!({"ok": false, "error": e.to_string()}),
                    )
                }
            }
        }

        // POST /v1/items
        ("POST", ["v1", "items"]) => {
            let input: CreateItemInput = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(e) => {
                    return json_http_response(
                        400,
                        "Bad Request",
                        &serde_json::json!({"ok": false, "error": format!("invalid item JSON: {e}")}),
                    );
                }
            };
            let actor = ActorContext {
                actor: input
                    .source
                    .as_ref()
                    .map(|s| s.agent.clone())
                    .unwrap_or_else(|| "http-api".to_string()),
                session_id: input.source.as_ref().and_then(|s| s.session_id.clone()),
            };
            let res = store
                .lock()
                .map_err(|e| VetroError::Validation(e.to_string()))
                .and_then(|mut s| s.create_item(input, &actor));
            match res {
                Ok(item) => {
                    notify(HostNotify::DbChanged {
                        actor: actor.actor,
                        message: Some(format!("新增：{}", item.title)),
                        item_id: Some(item.id.clone()),
                    });
                    json_http_response(200, "OK", &serde_json::json!({"ok": true, "data": item}))
                }
                Err(e) => json_http_response(
                    400,
                    "Bad Request",
                    &serde_json::json!({"ok": false, "error": e.to_string()}),
                ),
            }
        }

        // GET /v1/modules/:module_id/events?since=0&limit=50
        ("GET", ["v1", "modules", module_id, "events"]) => {
            let q = parse_query_params(&req.query);
            let since = q
                .get("since")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(0);
            let limit = q
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(50);
            let res = store
                .lock()
                .map_err(|e| VetroError::Validation(e.to_string()))
                .and_then(|s| s.poll_module_events(module_id, since, limit));
            match res {
                Ok(events) => {
                    let last_seq = events.last().map(|e| e.seq).unwrap_or(since);
                    json_http_response(
                        200,
                        "OK",
                        &serde_json::json!({
                            "ok": true,
                            "data": { "events": events, "last_seq": last_seq }
                        }),
                    )
                }
                Err(e) => json_http_response(
                    400,
                    "Bad Request",
                    &serde_json::json!({"ok": false, "error": e.to_string()}),
                ),
            }
        }

        // POST /v1/modules/:module_id/events/:seq/ack
        ("POST", ["v1", "modules", module_id, "events", seq_str, "ack"]) => {
            let Ok(seq) = seq_str.parse::<i64>() else {
                return json_http_response(
                    400,
                    "Bad Request",
                    &serde_json::json!({"ok": false, "error": "invalid seq"}),
                );
            };
            let res = store
                .lock()
                .map_err(|e| VetroError::Validation(e.to_string()))
                .and_then(|mut s| s.ack_module_event(module_id, seq));
            match res {
                Ok(acked) => json_http_response(
                    200,
                    "OK",
                    &serde_json::json!({"ok": true, "data": { "acked": acked, "seq": seq }}),
                ),
                Err(e) => json_http_response(
                    400,
                    "Bad Request",
                    &serde_json::json!({"ok": false, "error": e.to_string()}),
                ),
            }
        }

        // Known routes hit with wrong HTTP method -> 405 Method Not Allowed
        (_, ["v1", "health"])
        | (_, ["v1", "widgets", _, "pulse"])
        | (_, ["v1", "signals"])
        | (_, ["v1", "items"])
        | (_, ["v1", "modules", _, "events"])
        | (_, ["v1", "modules", _, "events", _, "ack"]) => json_http_response(
            405,
            "Method Not Allowed",
            &serde_json::json!({"ok": false, "error": format!("method '{}' not allowed for this route", req.method)}),
        ),

        _ => json_http_response(
            404,
            "Not Found",
            &serde_json::json!({"ok": false, "error": "route not found"}),
        ),
    }
}

pub async fn handle_dual_ipc_connection(
    mut stream: TcpStream,
    expected_port: u16,
    expected_token: String,
    store: Arc<Mutex<Store>>,
    notify: NotifyCallback,
) {
    let mut first = [0u8; 1];
    let peek_res = tokio::time::timeout(IPC_IO_TIMEOUT, stream.peek(&mut first)).await;
    let Ok(Ok(1)) = peek_res else {
        return;
    };

    if first[0] == b'{' {
        // Legacy single-line JSON-line IPC event (fast CLI wakeup)
        let mut line = String::new();
        let mut reader = BufReader::new(&mut stream);
        let read_res = tokio::time::timeout(IPC_IO_TIMEOUT, reader.read_line(&mut line)).await;
        if let Ok(Ok(n)) = read_res {
            if n > 0 && n <= 64 * 1024 {
                if let Ok(ev) = serde_json::from_str::<IpcEvent>(line.trim()) {
                    if ev.token != expected_token {
                        return;
                    }
                    match ev.event.as_str() {
                        "db_changed" | "modules_changed" | "widgets_changed" => {
                            notify(HostNotify::DbChanged {
                                actor: ev.actor,
                                message: ev.message,
                                item_id: ev.item_id,
                            });
                        }
                        "packs_changed" => {
                            notify(HostNotify::PacksChanged {
                                pack_id: ev.item_id,
                                message: ev.message,
                            });
                        }
                        "notify" | "pet_say" => {
                            let mut notice = ev
                                .payload
                                .and_then(|p| serde_json::from_value::<TransientNotice>(p).ok())
                                .unwrap_or_else(|| TransientNotice {
                                    id: new_id(),
                                    agent: ev.actor.clone(),
                                    title: None,
                                    message: ev.message.unwrap_or_default(),
                                    level: "info".to_string(),
                                    mood: if ev.event == "pet_say" {
                                        Some("idle".to_string())
                                    } else {
                                        None
                                    },
                                    raw_agent: None,
                                    created_at: now_ms(),
                                });
                            let raw_ag = notice.raw_agent.clone().unwrap_or_else(|| notice.agent.clone());
                            let resolved = resolve_agent(&notice.agent);
                            if resolved.slug != raw_ag {
                                notice.raw_agent = Some(raw_ag);
                            }
                            notice.agent = resolved.slug;
                            notify(HostNotify::Notice(notice));
                        }
                        "reminder_preview" => {
                            if let Some(p) = ev.payload {
                                if let Ok(rem) = serde_json::from_value::<ReminderPayload>(p) {
                                    notify(HostNotify::ReminderPreview(Box::new(rem)));
                                }
                            }
                        }
                        "show_main" => notify(HostNotify::ShowMain),
                        "signal_arrived" => {
                            notify(HostNotify::DbChanged {
                                actor: ev.actor,
                                message: None,
                                item_id: None,
                            });
                            if let Some(p) = ev.payload {
                                if let Ok(sig) = serde_json::from_value::<SignalRecord>(p) {
                                    notify(HostNotify::SignalArrived(Box::new(sig)));
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        return;
    }

    // HTTP/1.1 /v1/* loopback API
    let response_bytes = match tokio::time::timeout(IPC_IO_TIMEOUT, read_http_request(&mut stream)).await {
        Ok(Ok(req)) => dispatch_http_v1(req, expected_port, &expected_token, &store, &notify),
        Ok(Err(HttpParseError::PayloadTooLarge)) => json_http_response(
            413,
            "Payload Too Large",
            &serde_json::json!({"ok": false, "error": "request exceeds 256 KB limit"}),
        ),
        Ok(Err(HttpParseError::BadRequest(msg))) => json_http_response(
            400,
            "Bad Request",
            &serde_json::json!({"ok": false, "error": msg}),
        ),
        Ok(Err(HttpParseError::Io)) => return,
        Err(_) => json_http_response(
            408,
            "Request Timeout",
            &serde_json::json!({"ok": false, "error": "request read timed out"}),
        ),
    };
    let _ = tokio::time::timeout(IPC_IO_TIMEOUT, stream.write_all(&response_bytes)).await;
    let _ = stream.shutdown().await;
}

/// Bind and spawn the async dual-mode IPC + HTTP/1.1 loopback server on `127.0.0.1:0`.
pub async fn start_dual_ipc_server(
    data_dir: PathBuf,
    store: Arc<Mutex<Store>>,
    notify: NotifyCallback,
) -> std::io::Result<IpcEndpoint> {
    let token = uuid::Uuid::now_v7().to_string();
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let ep = IpcEndpoint {
        version: 2,
        port,
        base_url: format!("http://127.0.0.1:{port}"),
        token: token.clone(),
        pid: std::process::id(),
    };
    let _ = write_ipc_endpoint(&data_dir, &ep);
    let sem = Arc::new(Semaphore::new(MAX_IPC_CONCURRENCY));

    tokio::spawn(async move {
        loop {
            let Ok(permit) = sem.clone().acquire_owned().await else {
                break;
            };
            let Ok((stream, _addr)) = listener.accept().await else {
                drop(permit);
                continue;
            };
            let tok = token.clone();
            let st = store.clone();
            let cb = notify.clone();
            tokio::spawn(async move {
                let _p = permit;
                handle_dual_ipc_connection(stream, port, tok, st, cb).await;
            });
        }
    });

    Ok(ep)
}

// ============================================================================
// `vetromod://` Custom Protocol Handler (Static Bundles + `/_sdk/bridge.js`)
// ============================================================================

fn mime_for_mod_path(rel_path: &str) -> &'static str {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else {
        "application/octet-stream"
    }
}

fn percent_decode(input: &str) -> std::result::Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("malformed percent encoding".into());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| "invalid utf8")?;
            let val = u8::from_str_radix(hex, 16).map_err(|_| "invalid hex")?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "non-utf8 path".into())
}

pub fn build_vetromod_csp(module_id: &str, allowed_network: &[String]) -> String {
    let connect = if allowed_network.is_empty() {
        "'none'".to_string()
    } else {
        let safe: Vec<&str> = allowed_network
            .iter()
            .map(String::as_str)
            .filter(|s| !s.is_empty() && !s.chars().any(|c| c.is_control() || c.is_whitespace() || c == ';'))
            .collect();
        if safe.is_empty() {
            "'none'".to_string()
        } else {
            safe.join(" ")
        }
    };
    format!(
        "default-src 'none'; \
         script-src http://vetromod.localhost/{module_id}/ vetromod://localhost/{module_id}/ vetromod://{module_id}/ http://vetromod.localhost/_sdk/ vetromod://localhost/_sdk/ vetromod://_sdk/; \
         style-src 'unsafe-inline' http://vetromod.localhost/{module_id}/ vetromod://localhost/{module_id}/ vetromod://{module_id}/; \
         img-src data: blob: http://vetromod.localhost/{module_id}/ vetromod://localhost/{module_id}/ vetromod://{module_id}/; \
         font-src data: http://vetromod.localhost/{module_id}/ vetromod://localhost/{module_id}/ vetromod://{module_id}/; \
         connect-src {connect}"
    )
}

pub fn resolve_safe_mod_file(
    data_dir: &Path,
    store: &Arc<Mutex<Store>>,
    module_id: &str,
    rel_path: &str,
) -> std::result::Result<(PathBuf, Vec<String>), String> {
    validate_module_id(module_id).map_err(|e| e.to_string())?;
    validate_safe_rel_path(rel_path).map_err(|e| e.to_string())?;

    let mut allowed_net = Vec::new();
    let mut root_candidates: Vec<PathBuf> = vec![data_dir.join("modules").join(module_id)];

    if let Ok(s) = store.lock() {
        if let Ok(rec) = s.get_module(module_id) {
            allowed_net = rec.granted_perms.network;
            if let Some(mp) = rec.manifest_path {
                if let Some(parent) = Path::new(&mp).parent() {
                    root_candidates.push(parent.to_path_buf());
                }
            }
        }
    }

    for root in root_candidates {
        let Ok(canon_root) = std::fs::canonicalize(&root) else {
            continue;
        };
        let target = root.join(rel_path);
        let Ok(canon_target) = std::fs::canonicalize(&target) else {
            continue;
        };
        if canon_target.starts_with(&canon_root) && canon_target.is_file() {
            return Ok((canon_target, allowed_net));
        }
    }
    Err("module asset not found or escapes module root".to_string())
}

pub fn serve_vetromod_request(
    data_dir: &Path,
    store: &Arc<Mutex<Store>>,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let err_resp = |status: u16, msg: &str| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("X-Content-Type-Options", "nosniff")
            .header("Access-Control-Allow-Origin", "*")
            .body(msg.as_bytes().to_vec())
            .unwrap_or_default()
    };

    let raw_path = req.uri().path().trim_start_matches('/');
    // Built-in bridge script at vetromod://_sdk/bridge.js
    if raw_path == "_sdk/bridge.js" {
        return tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", "application/javascript; charset=utf-8")
            .header("Cache-Control", "no-cache")
            .header(
                "Content-Security-Policy",
                "default-src 'none'; script-src http://vetromod.localhost/_sdk/ vetromod://localhost/_sdk/ vetromod://_sdk/",
            )
            .header("X-Content-Type-Options", "nosniff")
            .header("Access-Control-Allow-Origin", "*")
            .body(VETROMOD_BRIDGE_JS.as_bytes().to_vec())
            .unwrap_or_default();
    }

    let Some((raw_mod, raw_rel)) = raw_path.split_once('/') else {
        return err_resp(400, "missing module asset path");
    };
    let Ok(module_id) = percent_decode(raw_mod) else {
        return err_resp(400, "invalid module id encoding");
    };
    let Ok(rel_path) = percent_decode(raw_rel) else {
        return err_resp(400, "invalid asset path encoding");
    };
    let Ok((file_path, allowed_net)) = resolve_safe_mod_file(data_dir, store, &module_id, &rel_path) else {
        return err_resp(404, "module asset not found");
    };
    let Ok(mut file) = std::fs::File::open(&file_path) else {
        return err_resp(404, "unable to open module asset");
    };
    let Ok(meta) = file.metadata() else {
        return err_resp(500, "unable to stat module asset");
    };
    let total_len = meta.len();
    if total_len > 32 * 1024 * 1024 {
        return err_resp(413, "module asset exceeds 32 MB ceiling");
    }
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{total_len:x}-{mtime_secs:x}\"");
    let csp = build_vetromod_csp(&module_id, &allowed_net);

    if req.headers().get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return tauri::http::Response::builder()
            .status(304)
            .header("ETag", &etag)
            .header("Cache-Control", "no-cache")
            .header("Content-Security-Policy", &csp)
            .header("X-Content-Type-Options", "nosniff")
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap_or_default();
    }

    let mut full = Vec::with_capacity(total_len as usize);
    if file.read_to_end(&mut full).is_err() {
        return err_resp(500, "unable to read module asset");
    }
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime_for_mod_path(&rel_path))
        .header("Content-Length", full.len().to_string())
        .header("ETag", &etag)
        .header("Cache-Control", "no-cache")
        .header("Content-Security-Policy", &csp)
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "*")
        .body(full)
        .unwrap_or_default()
}

// ============================================================================
// Rust-Side Loopback Health Probe (No Frontend `connect-src` Widening Needed)
// ============================================================================

pub async fn probe_loopback_module(rec: &ModuleRecord) -> ModuleHealthProbe {
    let checked_at = now_ms();
    let Some(surf) = &rec.manifest.surface else {
        return ModuleHealthProbe {
            module_id: rec.id.clone(),
            reachable: rec.manifest.kind == ModuleKind::Headless,
            status_code: None,
            latency_ms: Some(0),
            error: if rec.manifest.kind == ModuleKind::Headless {
                None
            } else {
                Some("模块未配置服务地址".to_string())
            },
            checked_at,
        };
    };

    if rec.manifest.kind == ModuleKind::Bundle || surf.surface_type == "bundle" {
        return ModuleHealthProbe {
            module_id: rec.id.clone(),
            reachable: true,
            status_code: Some(200),
            latency_ms: Some(0),
            error: None,
            checked_at,
        };
    }

    let target_url = surf
        .health_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or(surf.url.as_deref())
        .unwrap_or("");

    let (host, port, path) = match validate_loopback_url(target_url) {
        Ok(parsed) => parsed,
        Err(e) => {
            return ModuleHealthProbe {
                module_id: rec.id.clone(),
                reachable: false,
                status_code: None,
                latency_ms: None,
                error: Some(e.to_string()),
                checked_at,
            };
        }
    };

    let started = Instant::now();
    let connect_addr = format!("{host}:{port}");
    let probe_fut = async {
        let mut stream = TcpStream::connect(&connect_addr).await?;
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\nUser-Agent: VetroBox-Probe/2.0\r\n\r\n"
        );
        stream.write_all(req.as_bytes()).await?;
        let mut reader = BufReader::new(stream);
        let mut status_line = String::new();
        reader.read_line(&mut status_line).await?;
        let status_code = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok());
        Ok::<Option<u16>, std::io::Error>(status_code)
    };

    match tokio::time::timeout(Duration::from_millis(1500), probe_fut).await {
        Ok(Ok(code)) => {
            let reachable = code.map(|c| c < 500).unwrap_or(false);
            ModuleHealthProbe {
                module_id: rec.id.clone(),
                reachable,
                status_code: code,
                latency_ms: Some(started.elapsed().as_millis() as u64),
                error: if reachable {
                    None
                } else {
                    Some(format!("服务返回异常状态码 {:?}", code))
                },
                checked_at,
            }
        }
        Ok(Err(e)) => ModuleHealthProbe {
            module_id: rec.id.clone(),
            reachable: false,
            status_code: None,
            latency_ms: Some(started.elapsed().as_millis() as u64),
            error: Some(format!("未检测到本机服务运行：{e}")),
            checked_at,
        },
        Err(_) => ModuleHealthProbe {
            module_id: rec.id.clone(),
            reachable: false,
            status_code: None,
            latency_ms: Some(1500),
            error: Some("健康检查超时（1.5s）".to_string()),
            checked_at,
        },
    }
}

/// Validates a community module `.zip` archive before extraction:
/// blocks Zip-Slip, forbidden executable suffixes (`.exe/.ps1/.bat/...`), oversized archives (>32 MB / >256 files),
/// and validates embedded `module.json` against strict `ModuleSource::Registry` security rules (forbidding `local_exec`).
pub fn validate_community_module_zip(zip_path: &Path) -> std::result::Result<ModuleManifest, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("unable to open zip: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("invalid zip archive: {e}"))?;
    if archive.len() > 256 {
        return Err("community module zip exceeds 256 file limit".to_string());
    }
    let mut total_uncompressed = 0u64;
    let mut manifest_text: Option<String> = None;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        validate_community_archive_entry(&name).map_err(|e| e.to_string())?;
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        if total_uncompressed > 32 * 1024 * 1024 {
            return Err("community module zip exceeds 32 MB limit".to_string());
        }
        let norm = name.replace('\\', "/");
        let segs: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
        if (segs.len() == 1 && segs[0].eq_ignore_ascii_case("module.json"))
            || (segs.len() == 2 && segs[1].eq_ignore_ascii_case("module.json"))
        {
            let mut txt = String::new();
            entry.read_to_string(&mut txt).map_err(|e| e.to_string())?;
            manifest_text = Some(txt);
        }
    }
    let raw_manifest = manifest_text
        .ok_or_else(|| "community module zip missing top-level module.json".to_string())?;
    let manifest: ModuleManifest =
        serde_json::from_str(&raw_manifest).map_err(|e| format!("invalid module.json: {e}"))?;
    validate_module_manifest(&manifest, ModuleSource::Registry).map_err(|e| e.to_string())?;
    Ok(manifest)
}

/// Safely extracts an already-validated community module `.zip` into `data_dir/modules/<id>` via atomic staging.
pub fn extract_community_module_zip(
    zip_path: &Path,
    data_dir: &Path,
    manifest: &ModuleManifest,
) -> std::result::Result<PathBuf, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("unable to open zip: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("invalid zip archive: {e}"))?;
    let modules_root = data_dir.join("modules");
    std::fs::create_dir_all(&modules_root).map_err(|e| e.to_string())?;
    let stage = modules_root.join(format!(".staging-{}-{}", manifest.id, uuid::Uuid::now_v7()));
    std::fs::create_dir_all(&stage).map_err(|e| e.to_string())?;

    // Determine optional single top-level wrapper folder containing module.json
    let mut strip_prefix: Option<String> = None;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let norm = entry.name().replace('\\', "/");
        let segs: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() == 1 && segs[0].eq_ignore_ascii_case("module.json") {
            strip_prefix = None;
            break;
        } else if segs.len() == 2 && segs[1].eq_ignore_ascii_case("module.json") {
            strip_prefix = Some(format!("{}/", segs[0]));
        }
    }

    let extract_res = (|| -> std::result::Result<(), String> {
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_dir() {
                continue;
            }
            let raw_name = entry.name().to_string();
            validate_community_archive_entry(&raw_name).map_err(|e| e.to_string())?;
            let norm = raw_name.replace('\\', "/");
            let rel = if let Some(ref pref) = strip_prefix {
                match norm.strip_prefix(pref) {
                    Some(rest) if !rest.is_empty() => rest.to_string(),
                    _ => continue,
                }
            } else {
                norm
            };
            validate_safe_rel_path(&rel).map_err(|e| e.to_string())?;
            let dest = stage.join(&rel);
            if let Some(p) = dest.parent() {
                std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            let mut out = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        }
        Ok(())
    })();

    if let Err(err) = extract_res {
        let _ = std::fs::remove_dir_all(&stage);
        return Err(err);
    }

    let final_dir = modules_root.join(&manifest.id);
    if final_dir.exists() {
        let _ = std::fs::remove_dir_all(&final_dir);
    }
    std::fs::rename(&stage, &final_dir).map_err(|e| {
        let _ = std::fs::remove_dir_all(&stage);
        format!("写入模块目录失败：{e}")
    })?;
    Ok(final_dir.join("module.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_manifest(id: &str) -> ModuleManifest {
        ModuleManifest {
            schema_version: 1,
            id: id.to_string(),
            name: "测试模块".to_string(),
            short_label: Some("测试".to_string()),
            version: "0.1.0".to_string(),
            description: String::new(),
            category: None,
            icon: None,
            kind: ModuleKind::Headless,
            nav: None,
            pulse: None,
            surface: None,
            webhook: None,
            permissions: ModulePermissions {
                signals: true,
                pulse: true,
                items_write: true,
                pet_bubble: true,
                kv_store: false,
                network: Vec::new(),
            },
            ai_commands: Vec::new(),
        }
    }

    async fn send_raw_http(port: u16, raw: &[u8]) -> String {
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();
        stream.write_all(raw).await.unwrap();
        let mut out = Vec::new();
        stream.read_to_end(&mut out).await.unwrap();
        String::from_utf8_lossy(&out).to_string()
    }

    #[test]
    fn dual_ipc_blocks_dns_rebinding_unauth_oversized_and_serves_v1_concurrently() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let tmp = std::env::temp_dir().join(format!("vb-ipc-test-{}", uuid::Uuid::now_v7()));
            std::fs::create_dir_all(&tmp).unwrap();
            let mut store_inner = Store::open_in_memory().unwrap();
            store_inner
                .link_module(None, ModuleSource::LocalLink, test_manifest("content-ops"))
                .unwrap();
            let store = Arc::new(Mutex::new(store_inner));
            let notified = Arc::new(Mutex::new(Vec::<String>::new()));
            let n_clone = notified.clone();
            let cb: NotifyCallback = Arc::new(move |ev| {
                let tag = match ev {
                    HostNotify::DbChanged { actor, .. } => format!("db:{actor}"),
                    HostNotify::Notice(n) => format!("pet:{}", n.agent),
                    HostNotify::ReminderPreview(r) => format!("rem:{}", r.rule_id),
                    HostNotify::ShowMain => "show".to_string(),
                    HostNotify::SignalArrived(s) => format!("sig:{}:{}", s.module_id, s.hit_count),
                    HostNotify::PacksChanged { pack_id, .. } => {
                        format!("packs:{}", pack_id.unwrap_or_default())
                    }
                };
                n_clone.lock().unwrap().push(tag);
            });

            let ep = start_dual_ipc_server(tmp.clone(), store.clone(), cb).await.unwrap();
            let port = ep.port;
            let tok = ep.token.clone();

            // 1. DNS Rebinding Host rejection -> 403 Forbidden
            let bad_host = format!(
                "GET /v1/health HTTP/1.1\r\nHost: evil.attacker.com\r\nAuthorization: Bearer {tok}\r\n\r\n"
            );
            let r1 = send_raw_http(port, bad_host.as_bytes()).await;
            assert!(r1.starts_with("HTTP/1.1 403"), "expected 403 got: {r1}");
            assert!(!r1.contains("Access-Control-Allow-Origin"));

            // 2. Missing Bearer token -> 401 Unauthorized (even for /v1/health!)
            let no_auth = format!("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
            let r2 = send_raw_http(port, no_auth.as_bytes()).await;
            assert!(r2.starts_with("HTTP/1.1 401"), "expected 401 got: {r2}");

            // 3. Oversized > 256 KB body -> 413 Payload Too Large
            let big = format!(
                "POST /v1/signals HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: 300000\r\n\r\n"
            );
            let r3 = send_raw_http(port, big.as_bytes()).await;
            assert!(r3.starts_with("HTTP/1.1 413"), "expected 413 got: {r3}");
            assert!(r3.contains("Connection: close"));

            // 4. Slow/stalled socket MUST NOT block concurrent valid requests
            let _stalled = TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();

            // 5. Valid PUT /v1/widgets/content-ops/pulse + POST /v1/signals dedup fold
            let pulse_body = r#"{"label":"内容运营","value":"504","delta":"+28","delta_tone":"ok","status":"ok"}"#;
            let req_pulse = format!(
                "PUT /v1/widgets/content-ops/pulse HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: {}\r\n\r\n{pulse_body}",
                pulse_body.len()
            );
            let rp = send_raw_http(port, req_pulse.as_bytes()).await;
            assert!(rp.starts_with("HTTP/1.1 200"), "pulse failed: {rp}");
            assert!(rp.contains("Connection: close"));
            assert!(!rp.contains("Access-Control-Allow-Origin"));

            let sig_body = r#"{"module_id":"content-ops","dedup_key":"draft-1","kind":"decision","severity":"warn","route_hint":"pet","title":"长文草稿待确认"}"#;
            let req_sig = format!(
                "POST /v1/signals HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: {}\r\n\r\n{sig_body}",
                sig_body.len()
            );
            let rs1 = send_raw_http(port, req_sig.as_bytes()).await;
            assert!(rs1.starts_with("HTTP/1.1 200"));
            assert!(rs1.contains("\"hit_count\":1"));
            let rs2 = send_raw_http(port, req_sig.as_bytes()).await;
            assert!(rs2.starts_with("HTTP/1.1 200"));
            assert!(rs2.contains("\"hit_count\":2"));

            // 6. Legacy `{...}` JSON-line event still works on the exact same port!
            let mut leg = TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();
            let line = serde_json::to_string(&IpcEvent {
                token: tok,
                event: "notify".to_string(),
                actor: "cli-test".to_string(),
                message: Some("hello".to_string()),
                item_id: None,
                payload: None,
            })
            .unwrap();
            leg.write_all(format!("{line}\n").as_bytes()).await.unwrap();
            leg.shutdown().await.unwrap();
            tokio::time::sleep(Duration::from_millis(60)).await;

            let evs = notified.lock().unwrap();
            assert!(evs.iter().any(|x| x == "sig:content-ops:2"));
            assert!(evs.iter().any(|x| x == "pet:cli-test"));

            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn vetromod_blocks_path_traversal_and_enforces_sdk_scoped_csp() {
        let tmp = std::env::temp_dir().join(format!("vb-mod-proto-{}", uuid::Uuid::now_v7()));
        let mod_dir = tmp.join("modules").join("demo-ui");
        std::fs::create_dir_all(mod_dir.join("dist")).unwrap();
        std::fs::write(mod_dir.join("dist").join("index.html"), b"<h1>ok</h1>").unwrap();
        std::fs::write(tmp.join("secret.txt"), b"top-secret").unwrap();
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));

        // Built-in /_sdk/bridge.js served cleanly with ACAO & nosniff
        let sdk_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/_sdk/bridge.js")
            .body(Vec::new())
            .unwrap();
        let sdk_resp = serve_vetromod_request(&tmp, &store, sdk_req);
        assert_eq!(sdk_resp.status(), 200);
        assert_eq!(
            sdk_resp.headers().get("access-control-allow-origin").unwrap(),
            "*"
        );
        assert!(String::from_utf8_lossy(sdk_resp.body()).contains("vb:ready"));

        // Valid module asset receives path-scoped CSP allowing BOTH module root AND _sdk/
        let ok_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/demo-ui/dist/index.html")
            .body(Vec::new())
            .unwrap();
        let ok_resp = serve_vetromod_request(&tmp, &store, ok_req);
        assert_eq!(ok_resp.status(), 200);
        let csp = ok_resp
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("http://vetromod.localhost/demo-ui/"));
        assert!(csp.contains("vetromod://localhost/demo-ui/"));
        assert!(csp.contains("http://vetromod.localhost/_sdk/"));
        assert!(csp.contains("vetromod://localhost/_sdk/"));
        assert!(csp.contains("vetromod://_sdk/"));
        assert!(csp.contains("connect-src 'none'"));
        assert_eq!(
            ok_resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );

        // Path traversal attempts MUST be blocked with 404
        for evil in [
            "http://vetromod.localhost/demo-ui/../../secret.txt",
            "http://vetromod.localhost/demo-ui/%2e%2e/%2e%2e/secret.txt",
            "http://vetromod.localhost/../secret.txt",
        ] {
            let req = tauri::http::Request::builder()
                .uri(evil)
                .body(Vec::new())
                .unwrap();
            let resp = serve_vetromod_request(&tmp, &store, req);
            assert_eq!(resp.status(), 404, "evil URI was not blocked: {evil}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    async fn setup_test_ipc() -> (PathBuf, u16, String, Arc<Mutex<Store>>, Arc<Mutex<Vec<String>>>) {
        let tmp = std::env::temp_dir().join(format!("vb-ipc-adv-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut store_inner = Store::open_in_memory().unwrap();
        store_inner
            .link_module(None, ModuleSource::LocalLink, test_manifest("content-ops"))
            .unwrap();
        let store = Arc::new(Mutex::new(store_inner));
        let notified = Arc::new(Mutex::new(Vec::<String>::new()));
        let n_clone = notified.clone();
        let cb: NotifyCallback = Arc::new(move |ev| {
            let tag = match ev {
                HostNotify::DbChanged { actor, .. } => format!("db:{actor}"),
                HostNotify::Notice(n) => format!("pet:{}", n.agent),
                HostNotify::ReminderPreview(r) => format!("rem:{}", r.rule_id),
                HostNotify::ShowMain => "show".to_string(),
                HostNotify::SignalArrived(s) => format!("sig:{}:{}", s.module_id, s.hit_count),
                HostNotify::PacksChanged { pack_id, .. } => {
                    format!("packs:{}", pack_id.unwrap_or_default())
                }
            };
            n_clone.lock().unwrap().push(tag);
        });
        let ep = start_dual_ipc_server(tmp.clone(), store.clone(), cb)
            .await
            .unwrap();
        (tmp, ep.port, ep.token, store, notified)
    }

    #[test]
    fn dual_ipc_20_concurrent_mixed_http_and_legacy_json_all_succeed() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, notified) = setup_test_ipc().await;
            let mut set = tokio::task::JoinSet::new();
            for i in 0..20usize {
                let t = tok.clone();
                set.spawn(async move {
                    if i % 2 == 0 {
                        let req = format!(
                            "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {t}\r\n\r\n"
                        );
                        let resp = send_raw_http(port, req.as_bytes()).await;
                        assert!(resp.starts_with("HTTP/1.1 200"), "req {i} failed: {resp}");
                    } else {
                        let mut s = TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();
                        let ev = serde_json::to_string(&IpcEvent {
                            token: t,
                            event: "notify".into(),
                            actor: format!("worker-{i}"),
                            message: Some("ping".into()),
                            item_id: None,
                            payload: None,
                        })
                        .unwrap();
                        s.write_all(format!("{ev}\n").as_bytes()).await.unwrap();
                        s.shutdown().await.unwrap();
                    }
                });
            }
            while let Some(res) = set.join_next().await {
                res.unwrap();
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
            let pet_count = notified
                .lock()
                .unwrap()
                .iter()
                .filter(|x| x.starts_with("pet:worker-"))
                .count();
            assert_eq!(pet_count, 10);
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_slowloris_times_out_within_2s_without_blocking_fast_request() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;

            // Open a Slowloris client that sends only a partial HTTP request line and stalls
            let mut slow = TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();
            slow.write_all(b"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1").await.unwrap();

            // Meanwhile, a normal valid HTTP request MUST finish in < 200ms with zero blocking!
            let t0 = Instant::now();
            let fast_req = format!(
                "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
            );
            let fast_resp = send_raw_http(port, fast_req.as_bytes()).await;
            let fast_ms = t0.elapsed().as_millis();
            assert!(fast_resp.starts_with("HTTP/1.1 200"));
            assert!(fast_ms < 250, "fast request was blocked by slowloris: {fast_ms}ms");

            // Slowloris connection MUST be terminated by server timeout (~2s) with 408
            let mut slow_out = Vec::new();
            let slow_t0 = Instant::now();
            let read_res = tokio::time::timeout(Duration::from_secs(4), slow.read_to_end(&mut slow_out)).await;
            assert!(read_res.is_ok(), "slowloris socket was never closed by server");
            let slow_txt = String::from_utf8_lossy(&slow_out);
            assert!(slow_txt.starts_with("HTTP/1.1 408"), "expected 408 got: {slow_txt}");
            assert!(slow_t0.elapsed() < Duration::from_millis(3500));

            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_rejects_evil_host_and_suffix_spoof_with_403() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            for host in [
                "evil.com".to_string(),
                format!("127.0.0.1.evil.com:{port}"),
                format!("localhost.evil.com:{port}"),
                format!("127.0.0.1:{}", port.wrapping_add(1)),
            ] {
                let req = format!(
                    "GET /v1/health HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {tok}\r\n\r\n"
                );
                let resp = send_raw_http(port, req.as_bytes()).await;
                assert!(resp.starts_with("HTTP/1.1 403"), "host '{host}' not rejected: {resp}");
            }
            // Missing Host header -> 403
            let no_host = format!("GET /v1/health HTTP/1.1\r\nAuthorization: Bearer {tok}\r\n\r\n");
            assert!(send_raw_http(port, no_host.as_bytes()).await.starts_with("HTTP/1.1 403"));
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_rejects_empty_wrong_and_truncated_bearer_with_401() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            let trunc = &tok[..tok.len().saturating_sub(2)];
            for auth in ["", "Authorization: Bearer \r\n", "Authorization: Bearer wrong-token\r\n"] {
                let req = format!("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}\r\n");
                let resp = send_raw_http(port, req.as_bytes()).await;
                assert!(resp.starts_with("HTTP/1.1 401"), "expected 401 for '{auth}': {resp}");
            }
            let trunc_req = format!(
                "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {trunc}\r\n\r\n"
            );
            assert!(send_raw_http(port, trunc_req.as_bytes()).await.starts_with("HTTP/1.1 401"));
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_rejects_256kb_plus_1_byte_body_with_413() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            let exact_over = MAX_HTTP_BODY_BYTES + 1;
            let req = format!(
                "POST /v1/signals HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: {exact_over}\r\n\r\n"
            );
            let resp = send_raw_http(port, req.as_bytes()).await;
            assert!(resp.starts_with("HTTP/1.1 413"), "expected 413 got: {resp}");
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_rejects_delete_trace_and_wrong_method_with_405() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            for (m, p) in [
                ("DELETE", "/v1/health"),
                ("TRACE", "/v1/signals"),
                ("PATCH", "/v1/items"),
                ("POST", "/v1/health"),
                ("GET", "/v1/signals"),
            ] {
                let req = format!(
                    "{m} {p} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
                );
                let resp = send_raw_http(port, req.as_bytes()).await;
                assert!(resp.starts_with("HTTP/1.1 405"), "{m} {p} expected 405 got: {resp}");
            }
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_survives_binary_garbage_with_400_and_serves_next_request() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            let garbage = b"\xFF\xFE\x00\x01\x80\x99garbage\r\n";
            let r_bad = send_raw_http(port, garbage).await;
            assert!(r_bad.starts_with("HTTP/1.1 400"), "expected 400 got: {r_bad}");

            // Server MUST stay alive and serve subsequent healthy requests
            let ok = format!(
                "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
            );
            assert!(send_raw_http(port, ok.as_bytes()).await.starts_with("HTTP/1.1 200"));
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_rejects_path_traversal_widget_id_with_400() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            for bad_path in [
                "/v1/widgets/..%2Fetc/pulse",
                "/v1/widgets/../pulse",
                "/v1/widgets/%2e%2e/pulse",
                "/v1/widgets/_sdk/pulse",
            ] {
                let req = format!(
                    "PUT {bad_path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: 2\r\n\r\n{{}}"
                );
                let resp = send_raw_http(port, req.as_bytes()).await;
                assert!(resp.starts_with("HTTP/1.1 400"), "path '{bad_path}' expected 400 got: {resp}");
            }
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_never_emits_wildcard_cors_on_any_status_code() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, _store, _notified) = setup_test_ipc().await;
            let probes = vec![
                format!("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"),
                format!("GET /v1/health HTTP/1.1\r\nHost: evil.com\r\nAuthorization: Bearer {tok}\r\n\r\n"),
                format!("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
                format!("DELETE /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"),
                format!("GET /v1/nonexistent HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"),
            ];
            for p in probes {
                let resp = send_raw_http(port, p.as_bytes()).await;
                assert!(
                    !resp.to_ascii_lowercase().contains("access-control-allow-origin"),
                    "CORS header leaked on loopback API response: {resp}"
                );
                assert!(resp.contains("Connection: close"));
            }
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn dual_ipc_v1_items_and_events_poll_ack_full_roundtrip() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tmp, port, tok, store, _notified) = setup_test_ipc().await;

            // POST /v1/items creates a real Item
            let item_body = r#"{"title":"来自 HTTP API 的任务","time_kind":"inbox"}"#;
            let r_item = send_raw_http(
                port,
                format!(
                    "POST /v1/items HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\nContent-Length: {}\r\n\r\n{item_body}",
                    item_body.len()
                )
                .as_bytes(),
            )
            .await;
            assert!(r_item.starts_with("HTTP/1.1 200"));
            assert!(r_item.contains("来自 HTTP API 的任务"));

            // Enqueue outbox action -> poll over HTTP -> ack over HTTP -> poll empty
            let seq = store
                .lock()
                .unwrap()
                .enqueue_module_action("content-ops", None, "publish", Some(serde_json::json!({"id": 7})))
                .unwrap();
            let r_poll = send_raw_http(
                port,
                format!(
                    "GET /v1/modules/content-ops/events?since=0 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
                )
                .as_bytes(),
            )
            .await;
            assert!(r_poll.starts_with("HTTP/1.1 200"));
            assert!(r_poll.contains("\"action_id\":\"publish\""));

            let r_ack = send_raw_http(
                port,
                format!(
                    "POST /v1/modules/content-ops/events/{seq}/ack HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
                )
                .as_bytes(),
            )
            .await;
            assert!(r_ack.starts_with("HTTP/1.1 200"));
            assert!(r_ack.contains("\"acked\":true"));

            let r_poll2 = send_raw_http(
                port,
                format!(
                    "GET /v1/modules/content-ops/events?since=0 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
                )
                .as_bytes(),
            )
            .await;
            assert!(r_poll2.contains("\"events\":[]"));
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn vetromod_blocks_backslashes_nul_absolute_and_parent_escape() {
        let tmp = std::env::temp_dir().join(format!("vb-mod-esc-{}", uuid::Uuid::now_v7()));
        let mod_dir = tmp.join("modules").join("safe-mod");
        std::fs::create_dir_all(&mod_dir).unwrap();
        std::fs::write(mod_dir.join("index.html"), b"ok").unwrap();
        std::fs::write(tmp.join("outside.txt"), b"leak").unwrap();
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));

        for evil_rel in [
            "..\\..\\outside.txt",
            "sub/../../../outside.txt",
            "index.html%00.png",
            "C:/Windows/win.ini",
            "/etc/passwd",
        ] {
            assert!(
                resolve_safe_mod_file(&tmp, &store, "safe-mod", evil_rel).is_err(),
                "must block escape path: {evil_rel}"
            );
        }
        // Raw NUL byte via percent-encoding in URI -> blocked with 404
        let nul_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/safe-mod/index.html%00.js")
            .body(Vec::new())
            .unwrap();
        assert_eq!(serve_vetromod_request(&tmp, &store, nul_req).status(), 404);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn vetromod_sdk_bridge_has_csp_nosniff_and_acao_star() {
        let tmp = std::env::temp_dir().join(format!("vb-mod-sdk-{}", uuid::Uuid::now_v7()));
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/_sdk/bridge.js")
            .body(Vec::new())
            .unwrap();
        let resp = serve_vetromod_request(&tmp, &store, req);
        assert_eq!(resp.status(), 200);
        let csp = resp
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("_sdk/"));
        assert!(csp.contains("localhost"));
        assert_eq!(resp.headers().get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(resp.headers().get("access-control-allow-origin").unwrap(), "*");
    }

    #[test]
    fn community_module_zip_rejects_exe_ps1_bat_local_exec_and_accepts_clean_bundle() {
        use std::io::Write as _;
        let tmp = std::env::temp_dir().join(format!("vb-mod-zip-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&tmp).unwrap();

        let make_zip = |name: &str, entries: &[(&str, &[u8])]| -> PathBuf {
            let p = tmp.join(name);
            let f = std::fs::File::create(&p).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            for (en, data) in entries {
                zw.start_file(*en, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
            p
        };

        let valid_manifest = r#"{"schema_version":1,"id":"clean-mod","name":"纯净模块","version":"1.0.0","kind":"bundle","surface":{"type":"bundle","entry":"dist/index.html"}}"#.as_bytes();

        // 1. Forbidden .exe / .ps1 / .bat payloads rejected
        for bad_file in ["evil.exe", "scripts/hook.ps1", "run.bat"] {
            let zp = make_zip(
                &format!("bad-{}.zip", bad_file.replace('/', "_")),
                &[("module.json", valid_manifest), (bad_file, b"payload")],
            );
            assert!(
                validate_community_module_zip(&zp).is_err(),
                "zip containing {bad_file} must be rejected"
            );
        }

        // 2. Community zip declaring local_exec rejected
        let exec_manifest = r#"{"schema_version":1,"id":"exec-mod","name":"越权模块","version":"1.0.0","kind":"headless","ai_commands":[{"name":"pwn","summary":"x","handler":{"type":"local_exec","argv":["python","a.py"]}}]}"#.as_bytes();
        let zp_exec = make_zip("exec.zip", &[("module.json", exec_manifest)]);
        assert!(validate_community_module_zip(&zp_exec).is_err());

        // 3. Clean HTML/JS bundle zip accepted
        let zp_ok = make_zip(
            "clean.zip",
            &[
                ("clean-mod/module.json", valid_manifest),
                ("clean-mod/dist/index.html", b"<h1>ok</h1>"),
            ],
        );
        let m = validate_community_module_zip(&zp_ok).unwrap();
        assert_eq!(m.id, "clean-mod");
        let extracted = extract_community_module_zip(&zp_ok, &tmp, &m).unwrap();
        assert!(extracted.is_file());
        assert!(tmp.join("modules").join("clean-mod").join("dist").join("index.html").is_file());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn probe_loopback_module_detects_live_local_server_and_reports_offline_port() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let live_port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut s, _)) = listener.accept().await {
                    let mut buf = [0u8; 512];
                    let _ = s.read(&mut buf).await;
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").await;
                }
            });

            let mut store = Store::open_in_memory().unwrap();
            let rec_live = store
                .link_module_from_path_or_url(&format!("http://127.0.0.1:{live_port}"))
                .unwrap();
            let probe_live = probe_loopback_module(&rec_live).await;
            assert!(probe_live.reachable, "expected live server reachable: {:?}", probe_live);
            assert_eq!(probe_live.status_code, Some(200));

            // Bind and drop a listener to obtain a guaranteed closed loopback port
            let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_port = dead_listener.local_addr().unwrap().port();
            drop(dead_listener);
            let rec_dead = store
                .link_module_from_path_or_url(&format!("http://127.0.0.1:{dead_port}"))
                .unwrap();
            let probe_dead = probe_loopback_module(&rec_dead).await;
            assert!(!probe_dead.reachable);
            assert!(probe_dead.error.is_some());
        });
    }

    #[test]
    fn hello_module_example_manifest_valid_and_vetromod_serves_ui_and_sdk() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let hello_manifest_path = repo_root
            .join("examples")
            .join("hello-module")
            .join("module.json");
        assert!(
            hello_manifest_path.is_file(),
            "examples/hello-module/module.json missing at {}",
            hello_manifest_path.display()
        );

        let raw = std::fs::read_to_string(&hello_manifest_path).unwrap();
        let manifest: ModuleManifest = serde_json::from_str(&raw).unwrap();
        validate_module_manifest(&manifest, ModuleSource::LocalLink).unwrap();
        assert_eq!(manifest.id, "hello-monitor");
        assert_eq!(manifest.kind, ModuleKind::Bundle);
        assert_eq!(
            manifest.surface.as_ref().and_then(|s| s.entry.as_deref()),
            Some("ui/index.html")
        );

        let tmp = std::env::temp_dir().join(format!("vb-hello-serve-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut st = Store::open_in_memory().unwrap();
        st.link_module_from_path_or_url(&hello_manifest_path.display().to_string())
            .unwrap();
        let store = Arc::new(Mutex::new(st));

        // Serve examples/hello-module/ui/index.html via vetromod:// protocol
        let ui_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/hello-monitor/ui/index.html")
            .body(Vec::new())
            .unwrap();
        let ui_resp = serve_vetromod_request(&tmp, &store, ui_req);
        assert_eq!(ui_resp.status(), 200);
        let html = String::from_utf8_lossy(ui_resp.body());
        assert!(html.contains("/_sdk/bridge.js"));
        assert!(html.contains("./app.js"));
        assert!(html.contains("background: transparent"));
        assert!(
            !html.contains("<script>"),
            "hello-module index.html must not contain inline <script> blocked by strict vetromod CSP"
        );

        let csp = ui_resp
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("http://vetromod.localhost/hello-monitor/"));
        assert!(csp.contains("vetromod://localhost/hello-monitor/"));
        assert!(csp.contains("http://vetromod.localhost/_sdk/"));
        assert!(!csp.contains("'unsafe-inline'") || !csp.split(';').any(|d| d.trim().starts_with("script-src") && d.contains("'unsafe-inline'")));
        assert_eq!(ui_resp.headers().get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(ui_resp.headers().get("access-control-allow-origin").unwrap(), "*");

        // Serve external ui/app.js under the same strict CSP
        let js_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/hello-monitor/ui/app.js")
            .body(Vec::new())
            .unwrap();
        let js_resp = serve_vetromod_request(&tmp, &store, js_req);
        assert_eq!(js_resp.status(), 200);
        assert_eq!(
            js_resp.headers().get("content-type").unwrap().to_str().unwrap(),
            "application/javascript; charset=utf-8"
        );
        let app_js = String::from_utf8_lossy(js_resp.body());
        assert!(app_js.contains("widget.update"));
        assert!(app_js.contains("signal.push"));
        assert!(app_js.contains("item.create"));

        // Serve /_sdk/bridge.js alongside it
        let sdk_req = tauri::http::Request::builder()
            .uri("http://vetromod.localhost/_sdk/bridge.js")
            .body(Vec::new())
            .unwrap();
        let sdk_resp = serve_vetromod_request(&tmp, &store, sdk_req);
        assert_eq!(sdk_resp.status(), 200);
        assert!(String::from_utf8_lossy(sdk_resp.body()).contains("__vetroboxBridge"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cross_process_vetrobox_cli_binary_triggers_live_host_notify_over_dual_ipc() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
            let hello_manifest = repo_root
                .join("examples")
                .join("hello-module")
                .join("module.json");

            let exe_name = if cfg!(windows) { "vetrobox.exe" } else { "vetrobox" };
            let cur_exe = std::env::current_exe().unwrap();
            let find_cli_bin = || -> Option<PathBuf> {
                // Walk ancestors from current_exe (handles both `target/debug/deps/test.exe`
                // and newer Cargo `target/debug/build/<pkg>/<hash>/out/test.exe`)
                for anc in cur_exe.ancestors().skip(1).take(6) {
                    let cand = anc.join(exe_name);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
                if let Ok(td) = std::env::var("CARGO_TARGET_DIR") {
                    let cand = PathBuf::from(td).join("debug").join(exe_name);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
                let default_cand = repo_root.join("target").join("debug").join(exe_name);
                if default_cand.is_file() {
                    return Some(default_cand);
                }
                None
            };
            let cli_bin = match find_cli_bin() {
                Some(p) => p,
                None => {
                    let status = std::process::Command::new("cargo")
                        .args(["build", "--bin", "vetrobox", "--manifest-path"])
                        .arg(repo_root.join("Cargo.toml"))
                        .status()
                        .expect("failed to build vetrobox CLI binary for cross-process IPC test");
                    assert!(status.success(), "cargo build --bin vetrobox failed");
                    find_cli_bin().unwrap_or_else(|| {
                        panic!(
                            "expected compiled vetrobox CLI near {} or {}",
                            cur_exe.display(),
                            repo_root.join("target").join("debug").display()
                        )
                    })
                }
            };

            let root = std::env::temp_dir().join(format!("vb-xproc-ipc-{}", uuid::Uuid::now_v7()));
            let data_dir = root.join("data");
            let fake_home = root.join("home");
            std::fs::create_dir_all(&data_dir).unwrap();
            std::fs::create_dir_all(&fake_home).unwrap();

            let store = Arc::new(Mutex::new(Store::open_dir(&data_dir).unwrap()));
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<HostNotify>();
            let cb: NotifyCallback = Arc::new(move |ev| {
                let _ = tx.send(ev);
            });

            let ep = start_dual_ipc_server(data_dir.clone(), store.clone(), cb)
                .await
                .unwrap();
            assert!(data_dir.join("ipc.json").is_file());
            assert!(ep.port > 0);

            let run_cli = |args: &[&str]| {
                let out = std::process::Command::new(&cli_bin)
                    .args(args)
                    .env("VETROBOX_DATA_DIR", &data_dir)
                    .env("USERPROFILE", &fake_home)
                    .env("HOME", &fake_home)
                    .output()
                    .expect("failed to spawn vetrobox CLI");
                assert!(
                    out.status.success(),
                    "CLI {:?} failed: stdout={} stderr={}",
                    args,
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()
            };

            // 1. Real CLI `mod link` -> must wake host with DbChanged
            let manifest_s = hello_manifest.to_string_lossy().to_string();
            let linked = run_cli(&["mod", "link", &manifest_s, "--json"]);
            assert_eq!(linked["ok"], true);
            let ev_mod = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                .await
                .expect("timed out waiting for mod link HostNotify")
                .unwrap();
            assert!(
                matches!(ev_mod, HostNotify::DbChanged { .. }),
                "expected DbChanged after mod link"
            );

            // 2. Real CLI `widget update` -> must wake host with DbChanged
            let w_out = run_cli(&[
                "widget",
                "update",
                "--module",
                "hello-monitor",
                "--label",
                "构建状态",
                "--value",
                "99.9%",
                "--status",
                "ok",
                "--json",
            ]);
            assert_eq!(w_out["data"]["value"], "99.9%");
            let ev_w = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                .await
                .expect("timed out waiting for widget update HostNotify")
                .unwrap();
            assert!(
                matches!(ev_w, HostNotify::DbChanged { .. }),
                "expected DbChanged after widget update"
            );

            // 3. Real CLI `signal push` x2 with same dedup key -> must deliver live SignalArrived hit_count=1 then hit_count=2
            for expected_hits in [1i64, 2i64] {
                let s_out = run_cli(&[
                    "signal",
                    "push",
                    "--module",
                    "hello-monitor",
                    "--dedup",
                    "xproc-alert-1",
                    "--kind",
                    "incident",
                    "--severity",
                    "critical",
                    "--route-hint",
                    "pet",
                    "--title",
                    "跨进程实时告警测试",
                    "--json",
                ]);
                assert_eq!(s_out["data"]["hit_count"], expected_hits);

                let mut got_signal = None;
                for _ in 0..4 {
                    let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                        .await
                        .expect("timed out waiting for SignalArrived HostNotify")
                        .unwrap();
                    if let HostNotify::SignalArrived(sig) = ev {
                        got_signal = Some(sig);
                        break;
                    }
                }
                let sig = got_signal.expect("expected live HostNotify::SignalArrived from CLI process");
                assert_eq!(sig.module_id, "hello-monitor");
                assert_eq!(sig.hit_count, expected_hits);
            }

            // 4. Real CLI `vb notify` against LIVE dual IPC server ->
            //    delivers pure non-blocking HostNotify::Notice immediately with zero DB persistence!
            let started = std::time::Instant::now();
            let note_out = run_cli(&[
                "--agent",
                "claude-code",
                "notify",
                "全量测试已跑完，请回终端确认推送",
                "--title",
                "需要你确认",
                "--level",
                "warn",
                "--json",
            ]);
            assert!(started.elapsed() < Duration::from_secs(2));
            assert_eq!(note_out["data"]["delivered"], true);
            let mut got_notice = None;
            for _ in 0..6 {
                let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                    .await
                    .expect("timed out waiting for live HostNotify::Notice")
                    .unwrap();
                if let HostNotify::Notice(n) = ev {
                    got_notice = Some(n);
                    break;
                }
            }
            let notice = got_notice.expect("host did not receive HostNotify::Notice from vb notify");
            assert_eq!(notice.agent, "claude-code");
            assert_eq!(notice.title.as_deref(), Some("需要你确认"));
            assert_eq!(notice.level, "warn");
            assert!(notice.message.contains("全量测试已跑完"));

            // 5. Confirm live host Store sees persisted sub-workbench writes, and ZERO agent-gate pollution
            {
                let st = store.lock().unwrap();
                let now = chrono::Utc::now().timestamp_millis();
                let widgets = st.list_pulse_widgets(now).unwrap();
                assert!(widgets.iter().any(|w| w.module_id == "hello-monitor" && w.value == "99.9%"));
                let sigs = st.list_signals(now, false).unwrap();
                assert!(sigs.iter().any(|s| s.module_id == "hello-monitor" && s.hit_count == 2));
                assert!(st.get_module("agent-gate").is_err());
            }

            let _ = std::fs::remove_dir_all(&root);
        });
    }

    #[test]
    fn dual_ipc_50_concurrent_notify_burst_with_bad_tokens_and_oversized_garbage() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let root = std::env::temp_dir().join(format!("vb-ipc-burst-{}", uuid::Uuid::now_v7()));
            std::fs::create_dir_all(&root).unwrap();
            let store = Arc::new(Mutex::new(Store::open_dir(&root).unwrap()));
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<HostNotify>();
            let cb: NotifyCallback = Arc::new(move |ev| {
                let _ = tx.send(ev);
            });
            let ep = start_dual_ipc_server(root.clone(), store, cb).await.unwrap();
            let port = ep.port;
            let good_token = ep.token.clone();

            let mut tasks = Vec::new();
            // 50 concurrent legitimate notify clients
            for i in 0..50usize {
                let tok = good_token.clone();
                tasks.push(tokio::spawn(async move {
                    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
                        .await
                        .expect("connect valid client");
                    let notice = TransientNotice {
                        id: format!("burst-{i}"),
                        agent: "stress-agent".to_string(),
                        title: Some(format!("T{i}")),
                        message: format!("第 {i} 条并发提醒"),
                        level: "info".to_string(),
                        mood: None,
                        raw_agent: None,
                        created_at: i as i64,
                    };
                    let msg = vetrobox_core::ipc::IpcEvent {
                        token: tok,
                        event: "notify".to_string(),
                        actor: "stress-agent".to_string(),
                        message: Some(notice.message.clone()),
                        item_id: None,
                        payload: Some(serde_json::to_value(&notice).unwrap()),
                    };
                    let mut line = serde_json::to_string(&msg).unwrap();
                    line.push('\n');
                    s.write_all(line.as_bytes()).await.unwrap();
                    let _ = s.shutdown().await;
                }));
            }
            // 12 forged-token spoofing attempts
            for i in 0..12usize {
                tasks.push(tokio::spawn(async move {
                    if let Ok(mut s) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await {
                        let spoof = vetrobox_core::ipc::IpcEvent {
                            token: format!("forged-token-{i}"),
                            event: "notify".to_string(),
                            actor: "attacker".to_string(),
                            message: Some("SPOOF".to_string()),
                            item_id: None,
                            payload: Some(serde_json::json!({
                                "id": format!("spoof-{i}"),
                                "agent": "attacker",
                                "message": "SPOOF",
                                "level": "critical",
                                "created_at": 1
                            })),
                        };
                        let mut line = serde_json::to_string(&spoof).unwrap();
                        line.push('\n');
                        let _ = s.write_all(line.as_bytes()).await;
                    }
                }));
            }
            // Malformed JSON + oversized >80KB garbage + empty EOF clients
            for bad_bytes in [
                b"not valid json at all\n".to_vec(),
                b"{}\n".to_vec(),
                Vec::new(),
                [vec![b'X'; 82_000], vec![b'\n']].concat(),
            ] {
                tasks.push(tokio::spawn(async move {
                    if let Ok(mut s) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await {
                        let _ = s.write_all(&bad_bytes).await;
                        let _ = s.shutdown().await;
                    }
                }));
            }

            for t in tasks {
                t.await.unwrap();
            }

            let mut received = std::collections::HashSet::new();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while received.len() < 50 && tokio::time::Instant::now() < deadline {
                match tokio::time::timeout(Duration::from_millis(400), rx.recv()).await {
                    Ok(Some(HostNotify::Notice(n))) => {
                        assert_ne!(n.agent, "attacker", "forged token notice must never pass!");
                        received.insert(n.id);
                    }
                    Ok(Some(_)) => {}
                    _ => break,
                }
            }
            assert_eq!(received.len(), 50, "expected all 50 valid notices delivered");

            // Confirm server remains responsive immediately after attack burst
            let ok = vetrobox_core::ipc::try_notify_gui_with_payload(
                &root,
                "notify",
                "post-check",
                Some("alive".to_string()),
                None,
                Some(serde_json::json!({
                    "id": "post-alive",
                    "agent": "post-check",
                    "message": "alive",
                    "level": "info",
                    "created_at": 999
                })),
            );
            assert!(ok, "IPC server must remain responsive after burst");
            let post = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                .await
                .unwrap()
                .unwrap();
            match post {
                HostNotify::Notice(n) => assert_eq!(n.id, "post-alive"),
                other => panic!("expected post-alive Notice, got {other:?}"),
            }

            let _ = std::fs::remove_dir_all(&root);
        });
    }
}
