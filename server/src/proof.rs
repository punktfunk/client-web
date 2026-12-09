//! A host the operator did not list is reached only once this server has proven it is one.
//!
//! The proof is one fixed request, `GET /api/v1/webtransport`, carrying nothing of a visitor's. A
//! Punktfunk host answers with its plane's certificate hash, signed by the identity that served
//! the request. A current host signs it with its browser key and ML-DSA-87 identity too, and that
//! identity names both. Unpinned, the same request goes once more over the plane that answer
//! names, pinned to its hash. Anything else has received the one request, and receives nothing more.

use crate::hosts::Hosts;
use crate::lanes::Pass;
use crate::visitor::Visitor;
use axum::body::Bytes;
use axum::http::{header, Extensions, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use punktfunk_core::provenance::CLIENT_ADDR_UNKNOWN;
use punktfunk_core::tls::{cert_fingerprint, verify_plane_attestation, verify_plane_rollover};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// How long an address that is not a host, or has its plane off, is left alone.
const REFUSED_FOR: Duration = Duration::from_secs(60);
/// Proven hosts, kept clients and unlisted pins at once; the least recently used goes first.
pub const KEPT: usize = 64;
/// The answer is about 21 KB, most of it the ML-DSA-87 certificate and signature. A server that
/// sends more than this is not a host.
const MAX_BODY: usize = 64 << 10;
const TIMEOUT: Duration = Duration::from_secs(5);
/// The longest a browser pins a plane certificate by hash. The attestation does not sign
/// `expires_at`, so a later one is not believed.
const PLANE_LIFE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

const NOT_A_HOST: &str =
    "Nothing at this address answered as a Punktfunk host. Check the address and that the host is \
     running.";
const UNATTESTED: &str = "This host's identity is too old to reach by its address. List it on \
                          this page's server instead.";
const NO_PLANE: &str = "Browser streaming is off on this host. Turn it on in the host's console, \
                        under Host → Settings, then restart the host.";

/// What one address turned out to be.
#[derive(Clone)]
pub enum Outcome {
    /// A Punktfunk host: its identity's fingerprint, and the plane it published, until `expires`
    /// (Unix seconds). `body` is its answer, verified.
    Host {
        fp: [u8; 32],
        plane_port: u16,
        plane_hash: [u8; 32],
        expires: u64,
        body: Bytes,
    },
    /// A host with its browser plane off: its own `404`.
    NoPlane(Bytes),
    /// Not a host this server relays to. The sentence is the page's.
    Refused(&'static str),
    /// A pinned address that presented another certificate.
    PinChanged,
    /// Nothing answered. Not remembered: a host that is asleep is woken and asked again.
    Unreachable,
}

impl Outcome {
    /// The page's answer when this is not a host it may reach.
    pub fn refusal(&self) -> Option<Response> {
        let say = match self {
            Outcome::Host { .. } => return None,
            Outcome::NoPlane(_) => NO_PLANE,
            Outcome::Refused(say) => say,
            Outcome::PinChanged => crate::proxy::PIN_CHANGED,
            Outcome::Unreachable => {
                let nothing = (StatusCode::GATEWAY_TIMEOUT, "Couldn't reach this host.");
                return Some(nothing.into_response());
            }
        };
        Some((StatusCode::BAD_GATEWAY, say).into_response())
    }
}

struct Entry {
    outcome: Outcome,
    until: Instant,
    used: Instant,
}

impl Entry {
    /// Whether this answers a proof of the address under `pin` now. A proven host is passed over
    /// when the caller asks `fresh`, and when `pin` names another identity than the one proven:
    /// the host at that address has changed.
    fn answers(&self, fresh: bool, pin: Option<[u8; 32]>) -> bool {
        let moved = match &self.outcome {
            Outcome::Host { fp, .. } => fresh || pin.is_some_and(|p| p != *fp),
            _ => false,
        };
        self.until > Instant::now() && !moved
    }
}

/// What each address turned out to be, while it holds.
#[derive(Default)]
pub struct Proofs(Mutex<HashMap<String, Entry>>);

impl Proofs {
    /// Whether proving `key` under `pin` now would send the address its request.
    pub fn would_ask(&self, key: &str, fresh: bool, pin: Option<[u8; 32]>) -> bool {
        let all = self.0.lock().unwrap();
        !all.get(key).is_some_and(|e| e.answers(fresh, pin))
    }

    fn recall(&self, key: &str, fresh: bool, pin: Option<[u8; 32]>) -> Option<Outcome> {
        let mut all = self.0.lock().unwrap();
        let entry = all.get_mut(key).filter(|e| e.answers(fresh, pin))?;
        entry.used = Instant::now();
        Some(entry.outcome.clone())
    }

    fn remember(&self, key: &str, outcome: &Outcome) {
        let now = Instant::now();
        let until = match outcome {
            Outcome::Host { expires, .. } => now + secs_until(*expires).min(PLANE_LIFE),
            Outcome::NoPlane(_) | Outcome::Refused(_) => now + REFUSED_FOR,
            Outcome::PinChanged | Outcome::Unreachable => return,
        };
        let mut all = self.0.lock().unwrap();
        all.retain(|_, e| e.until > now);
        let entry = Entry {
            outcome: outcome.clone(),
            until,
            used: now,
        };
        all.insert(key.to_owned(), entry);
        let host = |e: &Entry| matches!(e.outcome, Outcome::Host { .. });
        while all.values().filter(|e| host(e)).count() > KEPT {
            let oldest = all
                .iter()
                .filter(|(_, e)| host(e))
                .min_by_key(|(_, e)| e.used);
            let Some(oldest) = oldest.map(|(k, _)| k.clone()) else {
                break;
            };
            all.remove(&oldest);
        }
    }
}

/// A stranger pays the proof meter for each request proving an address they typed would send,
/// under the `pin` that proof would use. The `429` when they are over it.
pub fn over_meter(
    hosts: &Hosts,
    ext: &Extensions,
    key: &str,
    fresh: bool,
    pin: Option<[u8; 32]>,
) -> Option<Response> {
    let stranger = ext.get::<Pass>().is_none_or(Pass::stranger);
    if !stranger || !hosts.proofs.would_ask(key, fresh, pin) {
        return None;
    }
    let who = ext.get::<Visitor>().and_then(|v| v.addr);
    hosts
        .lanes
        .proofs
        .take(who)
        .err()
        .map(crate::origin::too_many)
}

/// The proof for `addr:port`: remembered, or fetched now under `pin`. A remembered host proven
/// under another identity than `pin` is fetched again. `fresh` passes over a remembered host, for
/// the page's own plane request: a host that restarted has a new plane. A fetch made under no
/// pin is [`bound`] before its identity is kept.
pub async fn prove(
    hosts: &Hosts,
    addr: &str,
    port: u16,
    pin: Option<[u8; 32]>,
    fresh: bool,
) -> Outcome {
    let key = format!("{addr}:{port}");
    if let Some(known) = hosts.proofs.recall(&key, fresh, pin) {
        return known;
    }
    let mut outcome = fetch(addr, port, pin).await;
    if pin.is_none() {
        outcome = bound(addr, outcome).await;
    }
    match &outcome {
        Outcome::Host {
            fp,
            plane_port,
            plane_hash,
            ..
        } => {
            let plane_hash = crate::hosts::hex(plane_hash);
            tracing::info!(
                host = key,
                plane_port,
                plane_hash,
                "proven a punktfunk host"
            );
            hosts.keep(&key, *fp);
        }
        Outcome::Refused(_) | Outcome::NoPlane(_) => {
            tracing::info!(
                host = key,
                "refused an address that is not a host to relay to"
            );
        }
        Outcome::PinChanged | Outcome::Unreachable => {}
    }
    hosts.proofs.remember(&key, &outcome);
    outcome
}

/// One `GET /api/v1/webtransport` under `pin`, with nothing of a visitor's in it.
struct Answer {
    status: StatusCode,
    json: bool,
    body: Bytes,
    /// The TLS leaf the address presented.
    presented: Option<[u8; 32]>,
}

async fn ask(addr: &str, port: u16, pin: Option<[u8; 32]>) -> Result<Answer, Outcome> {
    let seen: Arc<Mutex<Option<[u8; 32]>>> = Arc::default();
    let client = crate::proxy::client(pin, seen.clone()).map_err(|e| {
        tracing::warn!(host = %addr, cause = %format!("{e:#}"), "proof client did not build");
        Outcome::Unreachable
    })?;
    let url = format!("https://{addr}:{port}/api/v1/webtransport");
    let sent = client.get(url).timeout(TIMEOUT).send().await;
    let presented = *seen.lock().unwrap();
    let mut res = match sent {
        Ok(res) => res,
        Err(_) if pin.is_some() && presented.is_some() && presented != pin => {
            return Err(Outcome::PinChanged)
        }
        Err(e) => {
            let cause = format!("{:#}", anyhow::Error::new(e));
            tracing::warn!(host = %addr, cause, "host did not answer the proof");
            return Err(Outcome::Unreachable);
        }
    };
    let json = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.starts_with("application/json"));
    let status = res.status();
    let mut body = Vec::new();
    loop {
        match res.chunk().await {
            Ok(Some(c)) if body.len() + c.len() <= MAX_BODY => body.extend_from_slice(&c),
            Ok(None) => break,
            _ => return Err(Outcome::Refused(NOT_A_HOST)),
        }
    }
    Ok(Answer {
        status,
        json,
        body: body.into(),
        presented,
    })
}

async fn fetch(addr: &str, port: u16, pin: Option<[u8; 32]>) -> Outcome {
    let a = match ask(addr, port, pin).await {
        Ok(a) => a,
        Err(outcome) => return outcome,
    };
    match a.status {
        StatusCode::OK if a.json => attested(a.body, a.presented),
        StatusCode::NOT_FOUND if a.json && host_error(&a.body) => Outcome::NoPlane(a.body),
        _ => Outcome::Refused(NOT_A_HOST),
    }
}

/// A first proof asks the plane it found, too. The TLS leaf proves only that the identity names
/// the plane; the holder of the plane's certificate must serve that identity as well, or the
/// answer came from someone on the path. A plane that doesn't answer leaves the address unproven.
async fn bound(addr: &str, outcome: Outcome) -> Outcome {
    let (fp, plane_port, plane_hash) = match &outcome {
        Outcome::Host {
            fp,
            plane_port,
            plane_hash,
            ..
        } => (*fp, *plane_port, *plane_hash),
        _ => return outcome,
    };
    match plane_serves(addr, plane_port, plane_hash, fp).await {
        None => Outcome::Unreachable,
        Some(true) => outcome,
        Some(false) => {
            tracing::warn!(host = %addr, "the plane serves another identity than the proof's");
            Outcome::Refused(NOT_A_HOST)
        }
    }
}

/// Whether the plane at `addr:port`, pinned to `hash`, serves an answer naming `hash` signed by
/// the identity `fp`. `None` when it doesn't answer in time.
pub async fn plane_serves(addr: &str, port: u16, hash: [u8; 32], fp: [u8; 32]) -> Option<bool> {
    let copy = over_plane(addr, port, hash).await?;
    Some(matches!(attested(copy, Some(fp)), Outcome::Host { plane_hash: h, .. } if h == hash))
}

/// `GET /api/v1/webtransport` over `/mgmt` on the plane at `addr:port`, pinned to `hash`, as a
/// page sends it through its tunnel (`packages/stream/src/tunnel.ts`): four bytes of big-endian
/// length, a JSON head, a body to FIN, both ways. The body of a `200` that came whole in time;
/// the connection closes when it goes out of scope.
async fn over_plane(addr: &str, port: u16, hash: [u8; 32]) -> Option<Bytes> {
    let target = crate::bridge::plane::Target {
        addr: addr.to_owned(),
        port,
        hash,
        origin: None,
        client: CLIENT_ADDR_UNKNOWN.to_owned(),
    };
    let read = async {
        let conn = crate::bridge::plane::dial(&target, "/mgmt").await.ok()?;
        let (mut tx, mut rx) = conn.open_bi().await.ok()?.await.ok()?;
        let head = br#"{"m":"GET","p":"/api/v1/webtransport","h":[]}"#;
        let len = (head.len() as u32).to_be_bytes();
        tx.write_all(&[&len[..], &head[..]].concat()).await.ok()?;
        tx.finish().await.ok()?;
        let mut reply = Vec::new();
        let mut buf = [0; 16 * 1024];
        while let Some(n) = rx.read(&mut buf).await.ok()? {
            if reply.len() + n > MAX_BODY {
                return None;
            }
            reply.extend_from_slice(&buf[..n]);
        }
        tunnel_ok(&reply)
    };
    tokio::time::timeout(TIMEOUT, read).await.ok().flatten()
}

/// The body of a tunnel reply whose head says `200`.
fn tunnel_ok(reply: &[u8]) -> Option<Bytes> {
    #[derive(serde::Deserialize)]
    struct Head {
        s: u16,
    }
    let (len, rest) = reply.split_first_chunk::<4>()?;
    let (head, body) = rest.split_at_checked(u32::from_be_bytes(*len) as usize)?;
    let head: Head = serde_json::from_slice(head).ok()?;
    (head.s == 200).then(|| Bytes::copy_from_slice(body))
}

/// The plane a listed host publishes, as it says: the operator's list vouches for the host, so
/// no signature is asked for.
pub async fn published(addr: &str, port: u16, pin: Option<[u8; 32]>) -> Option<(u16, [u8; 32])> {
    let a = ask(addr, port, pin).await.ok()?;
    let p = (a.status == StatusCode::OK && a.json)
        .then(|| serde_json::from_slice::<Published>(&a.body).ok())??;
    Some((p.port, crate::config::parse_fp(&p.cert_hash_sha256).ok()?))
}

/// The host's error shape: `{"error": "…"}`.
fn host_error(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .is_ok_and(|v| v.get("error").is_some_and(|e| e.is_string()))
}

#[derive(serde::Deserialize)]
struct Published {
    port: u16,
    cert_hash_sha256: String,
    expires_at: u64,
    cert_hash_sig: Option<String>,
    host_cert_der: Option<String>,
    browser_sig: Option<String>,
    browser_cert_der: Option<String>,
    mldsa_sig: Option<String>,
    mldsa_cert_der: Option<String>,
    rollover_sig: Option<String>,
}

impl Published {
    /// The browser key's and the ML-DSA-87 identity's signatures over the plane, and the
    /// statement in which the P-256 identity in `host_der` names both keys. Each must verify. A
    /// host that sends none of them predates them.
    fn later_keys_hold(&self, host_der: &[u8]) -> bool {
        let fields = [
            &self.browser_sig,
            &self.browser_cert_der,
            &self.mldsa_sig,
            &self.mldsa_cert_der,
            &self.rollover_sig,
        ];
        if fields.iter().all(|f| f.is_none()) {
            return true;
        }
        let b64 = |s: &Option<String>| {
            let s = s.as_deref()?;
            base64::engine::general_purpose::STANDARD.decode(s).ok()
        };
        let sig = |s: &Option<String>| unhex(s.as_deref()?);
        let checked = || {
            let (browser, mldsa) = (b64(&self.browser_cert_der)?, b64(&self.mldsa_cert_der)?);
            let hash = &self.cert_hash_sha256;
            verify_plane_attestation(hash, &sig(&self.browser_sig)?, &browser).ok()?;
            verify_plane_attestation(hash, &sig(&self.mldsa_sig)?, &mldsa).ok()?;
            let (browser, mldsa) = (cert_fingerprint(&browser), cert_fingerprint(&mldsa));
            verify_plane_rollover(&sig(&self.rollover_sig)?, host_der, &browser, &mldsa).ok()
        };
        checked().is_some()
    }
}

/// A host's plane, signed by the identity that `presented` the TLS leaf, and by the later keys it
/// names: anything less is not a host. One without a signature has an RSA identity, which only an
/// operator's list reaches.
fn attested(body: Bytes, presented: Option<[u8; 32]>) -> Outcome {
    let Ok(p) = serde_json::from_slice::<Published>(&body) else {
        return Outcome::Refused(NOT_A_HOST);
    };
    let (Some(sig), Some(der)) = (&p.cert_hash_sig, &p.host_cert_der) else {
        return Outcome::Refused(UNATTESTED);
    };
    let checked = || {
        let hash = crate::config::parse_fp(&p.cert_hash_sha256).ok()?;
        let sig = unhex(sig)?;
        let der = base64::engine::general_purpose::STANDARD.decode(der).ok()?;
        let fp = verify_plane_attestation(&p.cert_hash_sha256, &sig, &der).ok()?;
        let held = Some(fp) == presented && p.later_keys_hold(&der);
        held.then_some((fp, hash))
    };
    match checked() {
        Some((fp, plane_hash)) => Outcome::Host {
            fp,
            plane_port: p.port,
            plane_hash,
            expires: p.expires_at,
            body,
        },
        None => Outcome::Refused(NOT_A_HOST),
    }
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

fn secs_until(unix: u64) -> Duration {
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    Duration::from_secs(unix).saturating_sub(now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_attested_expiry_is_believed_for_fourteen_days_at_most() {
        let proofs = Proofs::default();
        let host = Outcome::Host {
            fp: [1; 32],
            plane_port: 9778,
            plane_hash: [2; 32],
            expires: u64::MAX,
            body: Bytes::new(),
        };
        proofs.remember("10.0.0.2:47990", &host);
        let until = proofs.0.lock().unwrap()["10.0.0.2:47990"].until;
        assert!(until <= Instant::now() + PLANE_LIFE);
        assert!(proofs.recall("10.0.0.2:47990", false, None).is_some());
    }

    #[test]
    fn a_remembered_host_is_stale_under_another_pin() {
        let proofs = Proofs::default();
        let host = Outcome::Host {
            fp: [1; 32],
            plane_port: 9778,
            plane_hash: [2; 32],
            expires: u64::MAX,
            body: Bytes::new(),
        };
        proofs.remember("10.0.0.2:47990", &host);
        proofs.remember("10.0.0.3:47990", &Outcome::Refused(NOT_A_HOST));
        // `recall` and `would_ask` agree: the meter counts what `prove` would send.
        let answers = |key, pin| {
            let known = proofs.recall(key, false, pin).is_some();
            assert_eq!(known, !proofs.would_ask(key, false, pin), "{key} {pin:?}");
            known
        };
        assert!(answers("10.0.0.2:47990", Some([1; 32])));
        assert!(answers("10.0.0.2:47990", None));
        assert!(!answers("10.0.0.2:47990", Some([9; 32])));
        assert!(
            answers("10.0.0.3:47990", Some([9; 32])),
            "a refusal has no identity"
        );
    }

    /// A host's answer, made by the host: every key signs the plane, and the P-256 identity
    /// names the other two. Any one that fails is not a host; a host that sends none is older.
    #[test]
    fn a_host_s_later_keys_must_hold_when_it_sends_them() {
        let vector = include_str!("../../packages/stream/src/plane-attestation-vectors.json");
        let mut v: serde_json::Value = serde_json::from_str(vector).unwrap();
        v["port"] = 9778.into();
        v["expires_at"] = 4_000_000_000u64.into();
        let der = v["host_cert_der"].as_str().unwrap();
        let fp = cert_fingerprint(
            &base64::engine::general_purpose::STANDARD
                .decode(der)
                .unwrap(),
        );
        let body = |v: &serde_json::Value| Bytes::from(v.to_string());
        let host = |o: Outcome| matches!(o, Outcome::Host { fp: f, .. } if f == fp);

        assert!(host(attested(body(&v), Some(fp))));
        assert!(!host(attested(body(&v), Some([0; 32]))), "another leaf");
        // Swapped signatures: each key's signature is checked by its own certificate.
        for (a, b) in [
            ("browser_sig", "mldsa_sig"),
            ("rollover_sig", "cert_hash_sig"),
        ] {
            let mut swapped = v.clone();
            swapped[a] = v[b].clone();
            swapped[b] = v[a].clone();
            assert!(!host(attested(body(&swapped), Some(fp))), "{a}");
        }
        // A rollover that names another browser key does not hold.
        let mut other = v.clone();
        other["browser_cert_der"] = v["host_cert_der"].clone();
        other["browser_sig"] = v["cert_hash_sig"].clone();
        assert!(!host(attested(body(&other), Some(fp))));
        let mut part = v.clone();
        part.as_object_mut().unwrap().remove("rollover_sig");
        assert!(!host(attested(body(&part), Some(fp))), "some, not all");

        let mut older = v.clone();
        for f in [
            "browser_sig",
            "browser_cert_der",
            "mldsa_sig",
            "mldsa_cert_der",
            "rollover_sig",
        ] {
            older.as_object_mut().unwrap().remove(f);
        }
        assert!(host(attested(body(&older), Some(fp))));
        assert!(body(&v).len() < MAX_BODY);
    }
}
