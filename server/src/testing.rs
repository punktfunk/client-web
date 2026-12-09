//! A fake host for the tests: TLS on a loopback port, answering as a Punktfunk host would, or not,
//! and the browser plane it publishes.

use axum::extract::State;
use std::sync::{Arc, Mutex};
use wtransport::endpoint::endpoint_side::Server;
use wtransport::{Endpoint, Identity, ServerConfig};

/// What a fake host's `/api/v1/webtransport` answers.
#[derive(PartialEq)]
pub enum Plane {
    /// Nothing: an older host, or a test that never asks.
    Off,
    /// Its plane, signed by the identity that serves its TLS.
    Attested,
    /// A plane signed by some other identity.
    Borrowed,
    /// A plane and no signature: an RSA identity.
    Unattested,
    /// Not a host at all: `200` to anything.
    Decoy,
    /// A plane signed by the identity that serves its TLS, while the plane itself serves another
    /// identity's answer: a party on the path to a host.
    Hijacked,
}

/// A TLS server on a loopback port: its port, its certificate's pin, the plane it publishes, and
/// what it was asked.
pub struct Up {
    pub port: u16,
    pub fp: [u8; 32],
    pub plane: (u16, [u8; 32]),
    asked: Arc<Mutex<Vec<String>>>,
}

impl Up {
    pub fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

fn identity() -> (rcgen::Certificate, rcgen::KeyPair) {
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = rcgen::CertificateParams::new(vec!["localhost".into()])
        .unwrap()
        .self_signed(&key)
        .unwrap();
    (cert, key)
}

/// A plane on loopback, on an ECDSA P-384 certificate as a host's: its endpoint, port and
/// certificate hash.
pub fn plane() -> (Endpoint<Server>, u16, [u8; 32]) {
    use wtransport::tls::{Certificate, CertificateChain, PrivateKey};
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P384_SHA384).unwrap();
    let params = rcgen::CertificateParams::new(vec!["localhost".into()]).unwrap();
    let leaf = Certificate::from_der(params.self_signed(&key).unwrap().der().to_vec()).unwrap();
    let hash = *leaf.hash().as_ref();
    let key = PrivateKey::from_der_pkcs8(key.serialize_der());
    let identity = Identity::new(CertificateChain::single(leaf), key);
    let server = Endpoint::server(
        ServerConfig::builder()
            .with_bind_address("127.0.0.1:0".parse().unwrap())
            .with_identity(identity)
            .build(),
    )
    .unwrap();
    let port = server.local_addr().unwrap().port();
    (server, port, hash)
}

/// The plane's `/mgmt`, in the tunnel's framing: `GET /api/v1/webtransport` answered with `copy`,
/// anything else with a `404`.
async fn serve_mgmt(server: Endpoint<Server>, copy: Option<serde_json::Value>) {
    loop {
        let Ok(req) = server.accept().await.await else {
            continue;
        };
        let mgmt = req.path() == "/mgmt";
        let Ok(conn) = req.accept().await else {
            continue;
        };
        let copy = copy.clone().filter(|_| mgmt);
        tokio::spawn(async move {
            while let Ok((mut tx, mut rx)) = conn.accept_bi().await {
                let mut asked = Vec::new();
                let mut buf = [0; 4096];
                while let Ok(Some(n)) = rx.read(&mut buf).await {
                    asked.extend_from_slice(&buf[..n]);
                }
                let len = asked
                    .get(..4)
                    .map_or(0, |l| u32::from_be_bytes(l.try_into().unwrap()));
                let head = asked.get(4..4 + len as usize).unwrap_or_default();
                let head: serde_json::Value = serde_json::from_slice(head).unwrap_or_default();
                let wanted = head["m"] == "GET" && head["p"] == "/api/v1/webtransport";
                let (status, body) = match &copy {
                    Some(copy) if wanted => (200, copy.to_string()),
                    _ => (404, r#"{"error":"not found"}"#.to_owned()),
                };
                let reply =
                    serde_json::json!({ "s": status, "h": [["content-type", "application/json"]] });
                let reply = reply.to_string();
                let out = [
                    &(reply.len() as u32).to_be_bytes()[..],
                    reply.as_bytes(),
                    body.as_bytes(),
                ];
                let _ = tx.write_all(&out.concat()).await;
                let _ = tx.finish().await;
            }
        });
    }
}

/// The host's `/api/v1/webtransport` answer for `plane`, signed by `key`, whose certificate is
/// `cert`.
fn published(
    cert: &rcgen::Certificate,
    key: &rcgen::KeyPair,
    plane: (u16, [u8; 32]),
) -> serde_json::Value {
    use base64::Engine as _;
    use rcgen::SigningKey as _;
    let hash = crate::hosts::hex(&plane.1);
    let msg = format!("{}{hash}", punktfunk_core::tls::PLANE_ATTESTATION_CONTEXT);
    let sig = key.sign(msg.as_bytes()).unwrap();
    serde_json::json!({
        "port": plane.0,
        "cert_hash_sha256": hash,
        "expires_at": 4_000_000_000u64,
        "allow_pooling": false,
        "cert_hash_sig": crate::hosts::hex(&sig),
        "host_cert_der": base64::engine::general_purpose::STANDARD.encode(cert.der()),
    })
}

/// A fake host on a loopback port, and the plane it publishes, up: that plane's `/mgmt` serves
/// the plane's own copy of the answer.
pub async fn upstream(plane: Plane) -> Up {
    let (server, port, hash) = self::plane();
    let (up, copy) = host(plane, (port, hash)).await;
    tokio::spawn(serve_mgmt(server, copy));
    up
}

/// A fake host on a loopback port publishing `publish`, which it does not serve.
pub async fn upstream_publishing(plane: Plane, publish: (u16, [u8; 32])) -> Up {
    host(plane, publish).await.0
}

/// A fake host on a loopback port, and the answer its plane serves as its own. `/api/v1/host`
/// takes the token `Bearer good` and no other.
async fn host(plane: Plane, publish: (u16, [u8; 32])) -> (Up, Option<serde_json::Value>) {
    let (cert, key) = identity();
    let fp = punktfunk_core::tls::cert_fingerprint(cert.der());
    let answer = match plane {
        Plane::Attested | Plane::Hijacked => Some(published(&cert, &key, publish)),
        Plane::Borrowed => {
            let (other, other_key) = identity();
            Some(published(&other, &other_key, publish))
        }
        Plane::Unattested => {
            let mut plane = published(&cert, &key, publish);
            let fields = plane.as_object_mut().unwrap();
            fields.remove("cert_hash_sig");
            fields.remove("host_cert_der");
            Some(plane)
        }
        Plane::Off | Plane::Decoy => None,
    };
    let copy = match plane {
        Plane::Hijacked => {
            let (other, other_key) = identity();
            Some(published(&other, &other_key, publish))
        }
        _ => answer.clone(),
    };
    let asked: Arc<Mutex<Vec<String>>> = Arc::default();
    let mut app = axum::Router::new()
        .route("/api/v1/health", axum::routing::get(|| async { "ok" }))
        .route(
            "/api/v1/host",
            axum::routing::get(|h: axum::http::HeaderMap| async move {
                match h.get("authorization").and_then(|v| v.to_str().ok()) {
                    Some("Bearer good") => (axum::http::StatusCode::OK, "{}"),
                    _ => (axum::http::StatusCode::UNAUTHORIZED, "{}"),
                }
            }),
        )
        .route(
            "/api/v1/compositors",
            axum::routing::get(|| async { axum::response::Redirect::to("/secret") }),
        )
        .route("/secret", axum::routing::get(|| async { "secret" }))
        // A watch that never hears a change: the head, then a body that never ends.
        .route(
            "/api/v1/library/changes",
            axum::routing::get(|| async {
                let silent =
                    futures_util::stream::pending::<Result<axum::body::Bytes, std::io::Error>>();
                axum::body::Body::from_stream(silent)
            }),
        )
        .route(
            "/api/v1/status",
            axum::routing::get(|h: axum::http::HeaderMap| async move {
                let seen: Vec<_> = h
                    .iter()
                    .map(|(k, v)| format!("{k}={}", v.to_str().unwrap_or("?")))
                    .collect();
                let reply = [
                    ("content-type", "text/plain"),
                    ("etag", "\"v1\""),
                    ("clear-site-data", "\"storage\""),
                    ("www-authenticate", "Basic realm=\"desk\""),
                    ("alt-svc", "h3=\":443\""),
                    ("location", "https://elsewhere.example/"),
                    ("set-cookie", "a=b"),
                    ("access-control-allow-origin", "*"),
                ];
                (reply, seen.join("\n"))
            }),
        );
    if let Some(answer) = answer {
        let answer = axum::Json(answer);
        app = app.route(
            "/api/v1/webtransport",
            axum::routing::get(move || async move { answer }),
        );
    }
    if plane == Plane::Decoy {
        app = axum::Router::new().fallback(|| async { "hello" });
    }
    let app = app.layer(axum::middleware::from_fn_with_state(
        asked.clone(),
        |State(asked): State<Arc<Mutex<Vec<String>>>>,
         req: axum::extract::Request,
         next: axum::middleware::Next| async move {
            let line = format!("{} {}", req.method(), req.uri().path());
            asked.lock().unwrap().push(line);
            next.run(req).await
        },
    ));
    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(
        cert.pem().into(),
        key.serialize_pem().into(),
    )
    .await
    .unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = axum_server::from_tcp_rustls(listener, tls).unwrap();
    tokio::spawn(server.serve(app.into_make_service()));
    let up = Up {
        port,
        fp,
        plane: publish,
        asked,
    };
    (up, copy)
}
