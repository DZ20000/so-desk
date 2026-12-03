use super::*;

const V2_HTML: &[u8] = b"<!doctype html><html><head><meta property=\"csp-nonce\" nonce=\"__TAURI_STYLE_NONCE__\" /><title>Runtime</title></head><body><div id=\"app\"></div><script type=\"module\" src=\"./assets/main.js\"></script></body></html>";

fn write_v2_inbox(root: &Path, release_id: &str, pair: &Ed25519KeyPair, html: &[u8]) {
    let mut envelope = write_inbox(root, release_id, pair);
    envelope.manifest.components[0] = component("index.html", html);
    envelope.manifest.total_bytes = envelope
        .manifest
        .components
        .iter()
        .map(|item| item.bytes)
        .sum();
    let (_, signed) = signed_envelope(envelope.manifest, pair);
    let inbox = root.join("inbox").join(release_id);
    fs::write(inbox.join(RENDERER_ENVELOPE_FILE), signed).unwrap();
    fs::write(
        inbox.join(RENDERER_BUNDLE_DIRECTORY).join("index.html"),
        html,
    )
    .unwrap();
}

fn request(release_id: &str, method: Method, component: &str) -> Request<Vec<u8>> {
    Request::builder()
        .method(method)
        .uri(format!(
            "sovereign-ui://localhost/release/{release_id}/{component}"
        ))
        .body(Vec::new())
        .unwrap()
}

fn authorize(manager: &RendererUpdateManager, root: &Path, release_id: &str, preflight: &str) {
    let installed = manager.installed_release(release_id).unwrap();
    let mut state = manager.inner.state.lock().unwrap();
    state.persisted =
        persist_state_journal(root, &state.persisted, Some(installed.release), None, None).unwrap();
    state.preflight_waits.insert(
        preflight.into(),
        PreflightWait {
            expected_release_id: release_id.into(),
            result: None,
        },
    );
}

#[test]
fn active_slot_and_preflight_transform_only_verified_html_with_fresh_nonces() {
    let temporary = TempDir::new().unwrap();
    let pair = signing_key();
    let release_id = "renderer-nonce-0002";
    let preflight = "renderer-preflight-nonce";
    write_v2_inbox(temporary.path(), release_id, &pair, V2_HTML);
    let manager = manager(temporary.path(), &pair);
    manager.install(release_id).unwrap();
    assert_eq!(
        manager
            .protocol_response("main", request(release_id, Method::GET, "index.html"))
            .status(),
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        manager
            .protocol_response(preflight, request(release_id, Method::GET, "index.html"))
            .status(),
        StatusCode::FORBIDDEN,
    );
    authorize(&manager, temporary.path(), release_id, preflight);
    let main = manager.protocol_response("main", request(release_id, Method::GET, "index.html"));
    let preflight_response =
        manager.protocol_response(preflight, request(release_id, Method::GET, "index.html"));
    for response in [&main, &preflight_response] {
        assert_eq!(response.status(), StatusCode::OK);
        let html = std::str::from_utf8(response.body()).unwrap();
        let nonce = html
            .split("nonce=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        let csp = response.headers()["content-security-policy"]
            .to_str()
            .unwrap();
        assert!(csp.contains(&format!("'nonce-{nonce}'")));
        assert!(!csp.contains("unsafe-inline"));
        assert!(!html.contains("__TAURI_STYLE_NONCE__"));
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        assert_eq!(
            response.headers()["content-length"]
                .to_str()
                .unwrap()
                .parse::<usize>()
                .unwrap(),
            response.body().len(),
        );
    }
    assert_ne!(
        main.headers()["content-security-policy"],
        preflight_response.headers()["content-security-policy"]
    );
    let head = manager.protocol_response("main", request(release_id, Method::HEAD, "index.html"));
    assert_eq!(head.status(), StatusCode::OK);
    assert!(head.body().is_empty());
    assert_eq!(
        head.headers()["content-length"],
        main.headers()["content-length"]
    );
    assert_ne!(
        head.headers()["content-security-policy"],
        main.headers()["content-security-policy"]
    );
    let installed_path = temporary
        .path()
        .join("slots")
        .join(release_id)
        .join("index.html");
    assert_eq!(fs::read(&installed_path).unwrap(), V2_HTML);
    let script =
        manager.protocol_response("main", request(release_id, Method::GET, "assets/main.js"));
    assert_eq!(script.status(), StatusCode::OK);
    assert!(!script.headers().contains_key("content-security-policy"));
    assert_eq!(
        script.headers()["cache-control"],
        "public, max-age=31536000, immutable"
    );

    // A valid nonce marker does not excuse tampering with signed on-disk bytes.
    fs::write(&installed_path, [V2_HTML, b"\n<!-- tampered -->"].concat()).unwrap();
    for label in ["main", preflight] {
        let response =
            manager.protocol_response(label, request(release_id, Method::GET, "index.html"));
        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert!(!response.headers().contains_key("content-security-policy"));
    }
    assert!(manager
        .status()
        .last_failure
        .as_deref()
        .unwrap()
        .contains("Blocked renderer component"));
}

#[test]
fn signed_but_malformed_v2_nonce_metadata_is_not_served_as_legacy_html() {
    let temporary = TempDir::new().unwrap();
    let pair = signing_key();
    let release_id = "renderer-malformed-nonce-0002";
    let malformed = String::from_utf8(V2_HTML.to_vec())
        .unwrap()
        .replace("__TAURI_STYLE_NONCE__", "static-value");
    write_v2_inbox(temporary.path(), release_id, &pair, malformed.as_bytes());
    let manager = manager(temporary.path(), &pair);
    manager.install(release_id).unwrap();
    authorize(
        &manager,
        temporary.path(),
        release_id,
        "renderer-preflight-malformed",
    );
    let response =
        manager.protocol_response("main", request(release_id, Method::GET, "index.html"));
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert!(!response.headers().contains_key("content-security-policy"));
    assert!(!std::str::from_utf8(response.body())
        .unwrap()
        .contains("static-value"));
    assert!(manager
        .status()
        .last_failure
        .as_deref()
        .unwrap()
        .contains("nonce metadata"));
}
