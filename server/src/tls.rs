//! The page's own certificate: one minted here, the operator's files, or none behind a proxy.

use crate::config::{Config, Tls};
use anyhow::{Context, Result};
use axum_server::tls_rustls::RustlsConfig;
use sha2::{Digest as _, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration as Wait;
use time::{Duration, OffsetDateTime};

/// 397 days: the longest lifetime Apple platforms accept for a TLS server certificate.
const LIFETIME: Duration = Duration::days(397);

/// How often the certificate is read again. Renewal tools start a month ahead and `self_signed`
/// mints with a month left, so an hour never lags one.
const RELOAD_EVERY: Wait = Wait::from_secs(60 * 60);

/// Where the served certificate comes from.
#[derive(Clone)]
struct Source {
    tls: Tls,
    data: PathBuf,
    names: Vec<String>,
}

/// The certificate to serve, or `None` when this server does no TLS. A changed pair is read every
/// [`RELOAD_EVERY`] and goes to new connections; open ones keep theirs.
pub async fn config(cfg: &Config) -> Result<Option<RustlsConfig>> {
    let src = Source {
        tls: cfg.tls.clone(),
        data: cfg.data.clone(),
        names: cfg.tls_names.clone(),
    };
    let Some((cert, key)) = src.pems().await? else {
        return Ok(None);
    };
    let held = digest(&cert, &key);
    let config = RustlsConfig::from_pem(cert, key)
        .await
        .context("load the certificate")?;
    tokio::spawn(renew(config.clone(), src, held));
    Ok(Some(config))
}

impl Source {
    async fn pems(&self) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
        Ok(match &self.tls {
            Tls::Off => None,
            Tls::Files { cert, key } => {
                let read = |p: &Path| {
                    let p = p.to_owned();
                    async move {
                        tokio::fs::read(&p)
                            .await
                            .with_context(|| format!("read {}", p.display()))
                    }
                };
                Some((read(cert).await?, read(key).await?))
            }
            // Local files and at most one key generation: milliseconds on the runtime.
            Tls::SelfSigned => Some(self_signed(&self.data, &self.names)?),
        })
    }
}

fn digest(cert: &[u8], key: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(cert)
        .chain_update(key)
        .finalize()
        .into()
}

/// Serve a changed pair to new connections. A pair that does not load, such as a certificate
/// renewed before its key, leaves the served one and is tried again on the next tick.
async fn refresh(config: &RustlsConfig, src: &Source, held: &mut [u8; 32]) -> Result<bool> {
    let Some((cert, key)) = src.pems().await? else {
        return Ok(false);
    };
    let read = digest(&cert, &key);
    if read == *held {
        return Ok(false);
    }
    config
        .reload_from_pem(cert, key)
        .await
        .context("load the certificate")?;
    *held = read;
    Ok(true)
}

async fn renew(config: RustlsConfig, src: Source, mut held: [u8; 32]) {
    let mut tick = tokio::time::interval(RELOAD_EVERY);
    tick.tick().await;
    loop {
        tick.tick().await;
        match refresh(&config, &src, &mut held).await {
            Ok(true) => tracing::info!("certificate reloaded"),
            Ok(false) => {}
            Err(e) => {
                let cause = format!("{e:#}");
                tracing::warn!(
                    cause,
                    "certificate did not reload; the old one is still served"
                );
            }
        }
    }
}

/// Reused across restarts, so a browser's one exception keeps working; minted again when it is no
/// longer [`reusable`].
fn self_signed(data: &Path, extra: &[String]) -> Result<(Vec<u8>, Vec<u8>)> {
    let dir = data.join("tls");
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    let mut names = vec!["localhost".to_string()];
    names.extend(extra.iter().cloned());
    let stamp = format!(
        "{}\n{}",
        names.join(","),
        (OffsetDateTime::now_utc() + LIFETIME).unix_timestamp()
    );
    if let (Ok(cert), Ok(key), Ok(old)) = (
        std::fs::read(dir.join("cert.pem")),
        std::fs::read(dir.join("key.pem")),
        std::fs::read_to_string(dir.join("issued")),
    ) {
        if reusable(
            &old,
            &names.join(","),
            OffsetDateTime::now_utc().unix_timestamp(),
        ) {
            owner_only(&dir.join("key.pem"));
            return Ok((cert, key));
        }
    }
    let key = rcgen::KeyPair::generate().context("generate a key")?;
    let mut params = rcgen::CertificateParams::new(names.clone()).context("certificate names")?;
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, "punktfunk client-web");
    params.not_before = OffsetDateTime::now_utc() - Duration::days(1);
    params.not_after = OffsetDateTime::now_utc() + LIFETIME;
    let cert = params.self_signed(&key).context("sign the certificate")?;
    let (cert, key) = (cert.pem().into_bytes(), key.serialize_pem().into_bytes());
    std::fs::write(dir.join("cert.pem"), &cert)?;
    write_private(&dir.join("key.pem"), &key)?;
    std::fs::write(dir.join("issued"), stamp)?;
    tracing::info!(names = %names.join(", "), "issued a self-signed certificate");
    Ok((cert, key))
}

/// Write the private key, readable by its owner only. A key file left by an earlier version is
/// tightened before the new bytes go in.
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write as _;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut file = opts
        .open(path)
        .with_context(|| format!("write {}", path.display()))?;
    owner_only(path);
    file.write_all(bytes)
        .with_context(|| format!("write {}", path.display()))
}

/// Mode 0600 on an existing key. A key another user owns refuses the change and is served as it is.
#[cfg(unix)]
fn owner_only(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
        let cause = e.to_string();
        tracing::warn!(path = %path.display(), cause, "key file is not private to its owner");
    }
}

#[cfg(not(unix))]
fn owner_only(_: &Path) {}

/// Whether a certificate issued as `issued` (`names`, newline, expiry) still serves `names` at
/// `now` (Unix seconds): the same names, and more than a month left.
fn reusable(issued: &str, names: &str, now: i64) -> bool {
    let (old, expires) = issued.split_once('\n').unwrap_or_default();
    old == names
        && expires
            .parse::<i64>()
            .is_ok_and(|t| t - now > Duration::days(30).whole_seconds())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn reusable_follows_names_and_a_month_of_life() {
        let at =
            |days: i64, names: &str| format!("{names}\n{}", Duration::days(days).whole_seconds());
        assert!(reusable(&at(31, "localhost"), "localhost", 0));
        assert!(!reusable(&at(29, "localhost"), "localhost", 0));
        assert!(!reusable(&at(31, "localhost"), "localhost,desk", 0));
        assert!(!reusable("garbage", "localhost", 0));
    }

    fn pair() -> (String, String) {
        let key = rcgen::KeyPair::generate().unwrap();
        let cert = rcgen::CertificateParams::new(vec!["localhost".into()])
            .unwrap()
            .self_signed(&key)
            .unwrap();
        (cert.pem(), key.serialize_pem())
    }

    #[cfg(unix)]
    #[test]
    fn the_key_is_for_its_owner_only() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = std::env::temp_dir().join(format!("pf-tls-mode-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let key = dir.join("tls/key.pem");
        let mode = || std::fs::metadata(&key).unwrap().permissions().mode() & 0o777;
        let loosen = || std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o644));
        self_signed(&dir, &[]).unwrap();
        assert_eq!(mode(), 0o600, "minted");
        loosen().unwrap();
        self_signed(&dir, &[]).unwrap();
        assert_eq!(mode(), 0o600, "reused");
        loosen().unwrap();
        self_signed(&dir, &["desk".into()]).unwrap();
        assert_eq!(mode(), 0o600, "minted over an existing file");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_changed_pair_is_served_and_a_bad_one_is_not() {
        punktfunk_core::tls::install_default_provider();
        let dir = std::env::temp_dir().join(format!("pf-tls-reload-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (cert, key) = (dir.join("cert.pem"), dir.join("key.pem"));
        let put = |c: &str, k: &str| {
            std::fs::write(&cert, c).unwrap();
            std::fs::write(&key, k).unwrap();
        };
        let (a, b) = (pair(), pair());
        put(&a.0, &a.1);
        let src = Source {
            tls: Tls::Files {
                cert: cert.clone(),
                key: key.clone(),
            },
            data: dir.clone(),
            names: Vec::new(),
        };
        let (c, k) = src.pems().await.unwrap().unwrap();
        let mut held = digest(&c, &k);
        let live = RustlsConfig::from_pem(c, k).await.unwrap();
        let first = live.get_inner();

        assert!(!refresh(&live, &src, &mut held).await.unwrap());
        assert!(Arc::ptr_eq(&first, &live.get_inner()));

        put(&b.0, &b.1);
        assert!(refresh(&live, &src, &mut held).await.unwrap());
        let second = live.get_inner();
        assert!(!Arc::ptr_eq(&first, &second));

        let kept = held;
        for (c, k) in [
            ("not a certificate", b.1.as_str()),
            (a.0.as_str(), b.1.as_str()),
        ] {
            put(c, k);
            assert!(refresh(&live, &src, &mut held).await.is_err());
            assert!(Arc::ptr_eq(&second, &live.get_inner()));
            assert_eq!(held, kept);
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
