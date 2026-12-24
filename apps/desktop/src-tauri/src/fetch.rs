//! Desktop-only URL clipping fetch.
//!
//! Validates http(s) URLs, blocks credentials and non-HTTP schemes, follows a
//! bounded number of redirects, enforces a connect/total timeout and caps the
//! response body size while streaming so a hostile page cannot exhaust memory.
//! The fetched body is returned as base64 so the web layer can extract the
//! article through the same sanitized HTML pipeline as file imports.

use std::sync::Once;
use std::time::Duration;

use base64::Engine;
use serde::Serialize;

pub const MAX_FETCH_BYTES: usize = 5 * 1024 * 1024;
pub const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
pub const MAX_REDIRECTS: usize = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FetchUrlResponse {
    pub final_url: String,
    pub content_type: String,
    pub body_base64: String,
}

#[allow(deprecated)]
// rustls 0.23.48 deprecated the ring provider helper in favor of a PQ-capable
// provider; the workspace's updater already compiles rustls with only `ring`,
// so URL clipping installs the same process default provider.
fn install_crypto_provider() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Validates that a user-entered clipping URL is an http(s) URL with a host
/// and no embedded credentials.
pub fn validate_fetch_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a page URL.".to_string());
    }
    if trimmed.len() > 4096 {
        return Err("That URL is too long to clip.".to_string());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|_| "Enter a valid URL.".to_string())?;
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http:// and https:// URLs can be clipped.".to_string()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with embedded usernames or passwords are not supported.".to_string());
    }
    if url.host_str().is_none() {
        return Err("The URL is missing a host.".to_string());
    }
    Ok(url)
}

pub async fn fetch_url_with_options(
    raw: &str,
    timeout: Duration,
    max_bytes: usize,
    max_redirects: usize,
) -> Result<FetchUrlResponse, String> {
    let url = validate_fetch_url(raw)?;
    install_crypto_provider();
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(CONNECT_TIMEOUT.min(timeout))
        .redirect(reqwest::redirect::Policy::limited(max_redirects))
        .user_agent("Goosh/1.0 (desktop URL clipping)")
        .build()
        .map_err(|error| format!("Could not start the page fetch: {error}"))?;
    let mut response = client.get(url).send().await.map_err(|error| {
        if error.is_timeout() {
            "The page took too long to respond.".to_string()
        } else if error.is_redirect() {
            "The page redirected too many times.".to_string()
        } else {
            format!("Could not fetch the page: {error}")
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("The page returned HTTP {}.", status.as_u16()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .trim()
        .to_ascii_lowercase();
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            return Err("The page is too large to clip (limit 5 MB).".to_string());
        }
    }
    let final_url = response.url().to_string();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not read the page: {error}"))?
    {
        if body.len().saturating_add(chunk.len()) > max_bytes {
            return Err("The page is too large to clip (limit 5 MB).".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(FetchUrlResponse {
        final_url,
        content_type,
        body_base64: base64::engine::general_purpose::STANDARD.encode(body),
    })
}

pub async fn fetch_url(raw: String) -> Result<FetchUrlResponse, String> {
    fetch_url_with_options(&raw, FETCH_TIMEOUT, MAX_FETCH_BYTES, MAX_REDIRECTS).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use std::time::Instant;

    fn spawn_server<F>(connections: usize, handler: F) -> (String, thread::JoinHandle<()>)
    where
        F: Fn(usize, &mut std::net::TcpStream) + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind test server");
        let addr = listener.local_addr().expect("server address");
        listener
            .set_nonblocking(true)
            .expect("nonblocking test listener");
        let handle = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_millis(1500);
            let mut handled = 0usize;
            while handled < connections && Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).expect("blocking stream");
                        let mut buffer = [0u8; 2048];
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = stream.read(&mut buffer);
                        handler(handled, &mut stream);
                        let _ = stream.flush();
                        handled += 1;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        (format!("http://{addr}"), handle)
    }

    fn write_response(
        stream: &mut std::net::TcpStream,
        status: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) {
        let header_lines: Vec<String> = headers
            .iter()
            .map(|(name, value)| format!("{name}: {value}"))
            .collect();
        let head = format!(
            "HTTP/1.1 {status}\r\n{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            header_lines.join("\r\n"),
            body.len()
        );
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(body);
    }

    fn run(
        url: &str,
        timeout: Duration,
        max_bytes: usize,
        max_redirects: usize,
    ) -> Result<FetchUrlResponse, String> {
        tauri::async_runtime::block_on(fetch_url_with_options(
            url,
            timeout,
            max_bytes,
            max_redirects,
        ))
    }

    #[test]
    fn rejects_unsupported_and_unsafe_urls() {
        assert!(validate_fetch_url("file:///etc/passwd").is_err());
        assert!(validate_fetch_url("ftp://example.com/x").is_err());
        assert!(validate_fetch_url("javascript:alert(1)").is_err());
        assert!(validate_fetch_url("data:text/html,hi").is_err());
        assert!(validate_fetch_url("").is_err());
        assert!(validate_fetch_url("not a url").is_err());
        assert!(validate_fetch_url("https://user:pass@example.com/").is_err());
        assert!(validate_fetch_url("https://example.com/article").is_ok());
        assert!(validate_fetch_url("http://example.com").is_ok());
    }

    #[test]
    fn fetches_html_and_reports_final_url_and_type() {
        let (base, server) = spawn_server(1, |_index, stream| {
            write_response(
                stream,
                "200 OK",
                &[("Content-Type", "text/html; charset=utf-8")],
                b"<html><body><article><h1>Clipped</h1><p>Body</p></article></body></html>",
            );
        });
        let response = run(
            &format!("{base}/article"),
            Duration::from_secs(5),
            1024 * 1024,
            3,
        )
        .expect("fetch should succeed");
        assert_eq!(response.content_type, "text/html");
        assert_eq!(response.final_url, format!("{base}/article"));
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(response.body_base64)
            .expect("base64 body");
        assert!(String::from_utf8_lossy(&decoded).contains("Clipped"));
        server.join().unwrap();
    }

    #[test]
    fn follows_bounded_redirects() {
        let (base, server) = spawn_server(2, |index, stream| {
            if index == 0 {
                write_response(stream, "302 Found", &[("Location", "/final")], b"");
            } else {
                write_response(
                    stream,
                    "200 OK",
                    &[("Content-Type", "text/plain")],
                    b"final text",
                );
            }
        });
        let response = run(&format!("{base}/start"), Duration::from_secs(5), 1024, 3)
            .expect("redirected fetch should succeed");
        assert_eq!(response.final_url, format!("{base}/final"));
        assert_eq!(response.content_type, "text/plain");
        server.join().unwrap();
    }

    #[test]
    fn rejects_redirect_loops_past_the_limit() {
        let (base, server) = spawn_server(4, |_index, stream| {
            write_response(stream, "302 Found", &[("Location", "/again")], b"");
        });
        let error = run(&format!("{base}/loop"), Duration::from_secs(3), 1024, 2)
            .expect_err("redirect loop should fail");
        assert!(
            error.contains("redirect") || error.contains("fetch"),
            "unexpected error: {error}"
        );
        server.join().unwrap();
    }

    #[test]
    fn rejects_oversized_content_length() {
        let (base, server) = spawn_server(1, |_index, stream| {
            let body = vec![b'a'; 2048];
            write_response(stream, "200 OK", &[("Content-Type", "text/html")], &body);
        });
        let error = run(&format!("{base}/big"), Duration::from_secs(3), 256, 2)
            .expect_err("oversized response should fail");
        assert!(error.contains("too large"), "unexpected error: {error}");
        server.join().unwrap();
    }

    #[test]
    fn caps_streamed_body_without_content_length() {
        let (base, server) = spawn_server(1, |_index, stream| {
            let body = vec![b'b'; 4096];
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&body);
        });
        let error = run(&format!("{base}/stream"), Duration::from_secs(3), 512, 2)
            .expect_err("streamed response over cap should fail");
        assert!(error.contains("too large"), "unexpected error: {error}");
        server.join().unwrap();
    }

    #[test]
    fn times_out_slow_servers() {
        let (base, server) = spawn_server(1, |_index, stream| {
            thread::sleep(Duration::from_millis(600));
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\n\r\nlate");
        });
        let error = run(&format!("{base}/slow"), Duration::from_millis(120), 4096, 2)
            .expect_err("slow response should time out");
        assert!(
            error.contains("too long") || error.contains("timed out") || error.contains("timeout"),
            "unexpected error: {error}"
        );
        let _ = server.join();
    }

    #[test]
    fn rejects_error_status_pages() {
        let (base, server) = spawn_server(1, |_index, stream| {
            write_response(stream, "404 Not Found", &[], b"missing");
        });
        let error = run(&format!("{base}/missing"), Duration::from_secs(3), 1024, 2)
            .expect_err("404 should fail");
        assert!(error.contains("404"), "unexpected error: {error}");
        server.join().unwrap();
    }
}
