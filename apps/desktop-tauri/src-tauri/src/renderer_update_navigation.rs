use super::{parse_protocol_path, valid_activation_id, RENDERER_PROTOCOL_SCHEME, RENDERER_WINDOWS_PROTOCOL_HOST};
use tauri::Url;

fn renderer_navigation_query_allowed(webview_label: &str, url: &Url) -> bool {
    let pairs = url
        .query_pairs()
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect::<Vec<_>>();
    if pairs.is_empty() {
        return true;
    }
    if webview_label == "main" {
        return pairs.len() == 1
            && pairs[0].0 == "rendererActivation"
            && valid_activation_id(&pairs[0].1);
    }
    if webview_label.starts_with("renderer-preflight-") && webview_label.len() <= 128 {
        return pairs.len() == 2
            && pairs
                .iter()
                .any(|(name, value)| name == "rendererPreflight" && value == "1")
            && pairs
                .iter()
                .any(|(name, value)| name == "preflightLabel" && value == webview_label);
    }
    false
}

pub(super) fn is_builtin_renderer_navigation(webview_label: &str, url: &Url) -> bool {
    let production_local = (url.scheme() == "http" || url.scheme() == "https")
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none();
    let custom_protocol_local =
        url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none();
    let development_local = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(1430);
    (production_local || custom_protocol_local || development_local)
        && matches!(url.path(), "/" | "/index.html")
        && renderer_navigation_query_allowed(webview_label, url)
}

fn is_custom_renderer_navigation(webview_label: &str, url: &Url) -> bool {
    let native_protocol = url.scheme() == RENDERER_PROTOCOL_SCHEME
        && url.host_str() == Some("localhost")
        && url.port().is_none();
    let windows_protocol = url.scheme() == "http"
        && url.host_str() == Some(RENDERER_WINDOWS_PROTOCOL_HOST)
        && url.port().is_none();
    (native_protocol || windows_protocol)
        && parse_protocol_path(url.path()).is_ok_and(|(_, component)| component == "index.html")
        && renderer_navigation_query_allowed(webview_label, url)
}

pub fn navigation_allowed(webview_label: &str, url: &Url) -> bool {
    if webview_label.starts_with("task-") {
        return crate::task_window_policy::valid_label(webview_label) && url.query().is_none() && url.fragment().is_none()
            && (is_builtin_renderer_navigation(webview_label, url) || is_custom_renderer_navigation(webview_label, url));
    }
    if webview_label == "main" {
        return is_builtin_renderer_navigation(webview_label, url)
            || is_custom_renderer_navigation(webview_label, url);
    }
    if webview_label.starts_with("renderer-preflight-") && webview_label.len() <= 128 {
        return is_custom_renderer_navigation(webview_label, url);
    }
    true
}

pub(super) fn webview_navigation_url(url: Url) -> Result<Url, String> {
    #[cfg(windows)]
    if url.scheme() == RENDERER_PROTOCOL_SCHEME {
        if url.host_str() != Some("localhost") || url.port().is_some() {
            return Err("Renderer navigation URL is not canonical.".into());
        }
        let mut translated = Url::parse(&format!("http://{RENDERER_WINDOWS_PROTOCOL_HOST}/"))
            .map_err(|error| format!("Could not construct renderer WebView URL: {error}"))?;
        translated.set_path(url.path());
        translated.set_query(url.query());
        translated.set_fragment(url.fragment());
        return Ok(translated);
    }
    Ok(url)
}

pub(super) fn navigate_webview_window(window: &tauri::WebviewWindow, url: Url) -> Result<(), String> {
    window
        .navigate(webview_navigation_url(url)?)
        .map_err(|error| error.to_string())
}
