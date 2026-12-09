//! The dial a browser would make to the plane, made from here.

use anyhow::{Context, Result};
use punktfunk_core::provenance::CLIENT_ADDR_HEADER;
use punktfunk_core::tls::{pinned_builder, PinVerify};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use wtransport::endpoint::ConnectOptions;
use wtransport::{ClientConfig, Connection, Endpoint};

/// The plane to dial: the one the page fetched and verified, which the bridge dials as it is, or
/// the one a first proof reads back (`proof::bound`).
pub struct Target {
    /// As it goes in a URL: an IPv6 address in brackets, or a name.
    pub addr: String,
    pub port: u16,
    pub hash: [u8; 32],
    /// The browser's `Origin`, so the host's origin list applies as on a direct dial.
    pub origin: Option<String>,
    /// The visitor's address, or `unknown`, so the host classifies the knock by the real client.
    pub client: String,
}

/// `https://<addr>:<port><path>`, pinned to `hash`: `/pf2` for a session, `/mgmt` for the API. One
/// endpoint per dial: wtransport binds the certificate check to the endpoint, and each session
/// pins its own hash. The check is the native clients' pin, which takes the plane's P-384
/// certificate; wtransport's own takes P-256 alone.
pub async fn dial(t: &Target, path: &str) -> Result<Connection> {
    let to = tokio::net::lookup_host(format!("{}:{}", t.addr, t.port))
        .await?
        .next()
        .context("resolve the host")?;
    let any: IpAddr = match to {
        SocketAddr::V4(_) => Ipv4Addr::UNSPECIFIED.into(),
        SocketAddr::V6(_) => Ipv6Addr::UNSPECIFIED.into(),
    };
    let mut tls = pinned_builder(PinVerify::new(Some(t.hash)))?.with_no_client_auth();
    tls.alpn_protocols = vec![b"h3".to_vec()];
    let endpoint = Endpoint::client(
        ClientConfig::builder()
            .with_bind_address(SocketAddr::new(any, 0))
            .with_custom_tls(tls)
            .build(),
    )?;
    let mut opts = ConnectOptions::builder(format!("https://{to}{path}"))
        .add_header(CLIENT_ADDR_HEADER, &t.client);
    if let Some(origin) = &t.origin {
        opts = opts.add_header("origin", origin);
    }
    Ok(endpoint.connect(opts.build()).await?)
}
