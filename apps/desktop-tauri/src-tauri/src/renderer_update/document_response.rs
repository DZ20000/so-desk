//! Per-document CSP for verified renderer-slot and preflight assets.
//!
//! This transformation runs after signed component verification. It never writes to the installed
//! bundle, so the on-disk manifest digest remains valid. Older signed renderers keep their existing
//! policy; V2 documents opt in through the build-time nonce meta and fail closed if it is malformed.

use base64::{engine::general_purpose::STANDARD, Engine as _};

const STYLE_TOKEN: &str = "__TAURI_STYLE_NONCE__";
const NONCE_ATTRIBUTE: &str = "nonce=\"__TAURI_STYLE_NONCE__\"";
const META_PROPERTY: &str = "property=\"csp-nonce\"";
const META_NAME: &str = "name=\"csp-nonce\"";
const LEGACY_STYLE_SOURCE: &str = "style-src 'self' 'unsafe-inline'";

pub(super) struct PreparedAsset {
    pub bytes: Vec<u8>,
    pub csp: Option<String>,
}

pub(super) fn prepare_asset(path: &str, bytes: Vec<u8>) -> Result<PreparedAsset, String> {
    prepare_asset_with_entropy(path, bytes, |random| {
        getrandom::fill(random)
            .map_err(|_| "Could not generate a renderer document nonce.".to_string())
    })
}

/// Build headers from the transformed body; a HEAD response reports the same representation
/// length without returning a body. Both main-slot and preflight callers use this path.
pub(super) fn response(
    path: &str,
    bytes: Vec<u8>,
    head: bool,
) -> Result<tauri::http::Response<Vec<u8>>, String> {
    use tauri::http::{header, Response, StatusCode};
    let prepared = prepare_asset(path, bytes)?;
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, super::content_type(path))
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer")
        .header("cross-origin-resource-policy", "same-origin")
        .header(header::CONTENT_LENGTH, prepared.bytes.len().to_string());
    if let Some(csp) = prepared.csp {
        builder = builder
            .header(header::CACHE_CONTROL, "no-store")
            .header("content-security-policy", csp);
    } else {
        builder = builder.header(header::CACHE_CONTROL, "public, max-age=31536000, immutable");
    }
    builder
        .body(if head { Vec::new() } else { prepared.bytes })
        .map_err(|_| "Could not build renderer response.".to_string())
}

fn prepare_asset_with_entropy(
    path: &str,
    bytes: Vec<u8>,
    entropy: impl FnOnce(&mut [u8]) -> Result<(), String>,
) -> Result<PreparedAsset, String> {
    if !path.ends_with(".html") {
        return Ok(PreparedAsset { bytes, csp: None });
    }
    let html = std::str::from_utf8(&bytes)
        .map_err(|_| "Renderer HTML must contain valid UTF-8.".to_string())?;
    if !html.contains("csp-nonce") && !html.contains(STYLE_TOKEN) {
        return Ok(PreparedAsset {
            bytes,
            csp: Some(super::CSP_HEADER_VALUE.to_string()),
        });
    }
    validate_nonce_meta(html)?;
    let mut random = [0_u8; 32];
    entropy(&mut random)?;
    let nonce = STANDARD.encode(random);
    let strict_style = format!("style-src 'self' 'nonce-{nonce}'");
    if super::CSP_HEADER_VALUE.matches(LEGACY_STYLE_SOURCE).count() != 1 {
        return Err("Renderer CSP base policy is not supported.".to_string());
    }
    let csp = super::CSP_HEADER_VALUE.replace(LEGACY_STYLE_SOURCE, &strict_style);
    let transformed = html.replace(STYLE_TOKEN, &nonce);
    if transformed.contains("__TAURI_STYLE_NONCE__")
        || transformed.contains("__TAURI_SCRIPT_NONCE__")
    {
        return Err("Renderer HTML contains an unresolved nonce placeholder.".to_string());
    }
    Ok(PreparedAsset {
        bytes: transformed.into_bytes(),
        csp: Some(csp),
    })
}

/// Accept the controlled build's one real nonce meta before its title/scripts. This is a narrow
/// build-format check, not an HTML sanitizer. Inert template/style text and attribute substrings
/// must never be mistaken for the DOM metadata read by React Aria and CodeMirror.
fn validate_nonce_meta(html: &str) -> Result<(), String> {
    let invalid = || "Renderer HTML has invalid V2 nonce metadata.".to_string();
    if html.matches("csp-nonce").count() != 1
        || html.matches(STYLE_TOKEN).count() != 1
        || html.matches(NONCE_ATTRIBUTE).count() != 1
    {
        return Err(invalid());
    }
    let marker = html
        .find(META_PROPERTY)
        .or_else(|| html.find(META_NAME))
        .ok_or_else(invalid)?;
    let start = html[..marker].rfind("<meta").ok_or_else(invalid)?;
    let end = start + html[start..].find('>').ok_or_else(invalid)? + 1;
    let actual = &html[start..end];
    let canonical = [META_PROPERTY, META_NAME].into_iter().any(|property| {
        actual == format!("<meta {property} {NONCE_ATTRIBUTE} />")
            || actual == format!("<meta {property} {NONCE_ATTRIBUTE}>")
            || actual == format!("<meta {property} {NONCE_ATTRIBUTE} >")
    });
    if !canonical || !html[end..].contains("</head>") {
        return Err(invalid());
    }
    validate_document_prefix(&html[..start]).map_err(|_| invalid())
}

/// Only document/head metadata may precede the nonce meta emitted immediately before <title>.
/// Quoted '>' characters and complete comments are handled without reserializing signed HTML.
fn validate_document_prefix(prefix: &str) -> Result<(), ()> {
    let mut remaining = prefix;
    let mut in_head = false;
    loop {
        remaining = remaining.trim_start_matches(char::is_whitespace);
        if remaining.is_empty() {
            return if in_head { Ok(()) } else { Err(()) };
        }
        if let Some(comment) = remaining.strip_prefix("<!--") {
            let end = comment.find("-->").ok_or(())?;
            remaining = &comment[end + 3..];
            continue;
        }
        if !remaining.starts_with('<') {
            return Err(());
        }
        let mut quote: Option<u8> = None;
        let mut end = None;
        for (index, byte) in remaining.bytes().enumerate().skip(1) {
            match (quote, byte) {
                (None, 0x27) | (None, b'"') => quote = Some(byte),
                (Some(open), close) if open == close => quote = None,
                (None, b'>') => {
                    end = Some(index + 1);
                    break;
                }
                _ => {}
            }
        }
        let end = end.ok_or(())?;
        let tag = &remaining[1..end - 1];
        let name = tag
            .split(|character: char| character.is_ascii_whitespace() || character == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        match name.as_str() {
            "!doctype" | "html" if !in_head => {}
            "head" if !in_head => in_head = true,
            "meta" | "link" if in_head => {}
            _ => return Err(()),
        }
        remaining = &remaining[end..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HTML: &str = "<!doctype html><html><head><meta property=\"csp-nonce\" nonce=\"__TAURI_STYLE_NONCE__\" /><title>Runtime</title></head><body><div id=\"app\"></div></body></html>";

    #[test]
    fn v2_gets_a_fresh_matching_nonce_and_a_strict_policy() {
        let original = HTML.as_bytes().to_vec();
        let first = prepare_asset("index.html", original.clone()).unwrap();
        let second = prepare_asset("index.html", original.clone()).unwrap();
        assert_ne!(first.bytes, second.bytes);
        assert_eq!(original, HTML.as_bytes());
        let html = String::from_utf8(first.bytes).unwrap();
        let nonce = html
            .split("nonce=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        assert_eq!(STANDARD.decode(nonce).unwrap().len(), 32);
        let csp = first.csp.unwrap();
        assert!(csp.contains(&format!("style-src 'self' 'nonce-{nonce}'")));
        assert!(!csp.contains("unsafe-inline"));
        assert!(!csp.contains("unsafe-eval"));
        assert!(csp.contains("script-src 'self'"));
        assert!(csp.contains("connect-src ipc: http://ipc.localhost"));
        assert!(csp.contains("frame-ancestors 'none'"));
        assert!(!html.contains(STYLE_TOKEN));
    }

    #[test]
    fn non_html_assets_are_unchanged_and_do_not_need_entropy() {
        let original = b"const marker = '__TAURI_STYLE_NONCE__';".to_vec();
        let asset = prepare_asset_with_entropy("assets/main.js", original.clone(), |_| {
            panic!("A non-document asset must not request a nonce.")
        })
        .unwrap();
        assert_eq!(asset.bytes, original);
        assert!(asset.csp.is_none());
    }

    #[test]
    fn existing_signed_legacy_html_keeps_its_original_bytes_and_policy() {
        let original = b"<html><head><title>Legacy</title></head><body></body></html>".to_vec();
        let asset = prepare_asset_with_entropy("index.html", original.clone(), |_| {
            panic!("Legacy HTML must not invent V2 nonce metadata.")
        })
        .unwrap();
        assert_eq!(asset.bytes, original);
        assert_eq!(asset.csp.as_deref(), Some(super::super::CSP_HEADER_VALUE));
    }

    #[test]
    fn entropy_failure_is_reported_without_serving_the_placeholder() {
        let result = prepare_asset_with_entropy("index.html", HTML.as_bytes().to_vec(), |_| {
            Err("The entropy source is unavailable.".to_string())
        });
        assert!(matches!(result, Err(error) if error.contains("entropy")));
    }

    #[test]
    fn malformed_or_ambiguous_v2_nonce_metadata_fails_closed() {
        let malformed = [
            HTML.replace(STYLE_TOKEN, "fixed-value"),
            HTML.replace(NONCE_ATTRIBUTE, ""),
            HTML.replace("property=", "data-property="),
            HTML.replace("nonce=", "data-nonce="),
            HTML.replace("<meta", "<style><meta")
                .replace(" /><title>", " /></style><title>"),
            HTML.replace("<meta", "<template><meta")
                .replace(" /><title>", " /></template><title>"),
            HTML.replace("<meta", "<title><meta")
                .replace(" /><title>", " /></title><title>"),
            HTML.replace("<meta", "<template><template></template><meta")
                .replace(" /><title>", " /></template><title>"),
            HTML.replace("<meta", "<div"),
            HTML.replace("</head><body>", "<body>"),
            HTML.replace("property=\"csp-nonce\"", "property=\"other\""),
            HTML.replace(
                "<title>",
                "<meta property=\"csp-nonce\" nonce=\"__TAURI_STYLE_NONCE__\"><title>",
            ),
            HTML.replace("<meta", "<!-- <meta")
                .replace(" /><title>", " /> --><title>"),
            HTML.replace("<meta", "<script>const fake = '<meta")
                .replace(" /><title>", " />';</script><title>"),
            HTML.replace("</head><body>", "</head><body>__TAURI_SCRIPT_NONCE__"),
        ];
        // A meta moved after the closing head is also invalid.
        let outside_head = HTML.replace("<head>", "<head></head>");
        for html in malformed.into_iter().chain([outside_head]) {
            assert!(prepare_asset("index.html", html.into_bytes()).is_err());
        }
    }

    #[test]
    fn invalid_utf8_html_is_not_served_with_a_reusable_fallback_nonce() {
        assert!(prepare_asset("index.html", vec![0xff, 0xfe]).is_err());
    }
}
