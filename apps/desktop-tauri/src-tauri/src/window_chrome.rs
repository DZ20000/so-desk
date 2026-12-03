use crate::window_layout::{self, WindowLayoutMode};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    window::{Color, Effect, EffectsBuilder},
    Manager, Theme, WebviewWindow, WindowEvent,
};

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum WindowChromeRequest {
    ReadState { },
    Minimize { },
    ToggleMaximize { },
    Close { },
    StartDragging { },
    SetTheme { theme: WindowChromeTheme },
    SetLayoutMode { mode: WindowLayoutMode },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowChromeTheme {
    Light,
    Dark,
    System,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeState {
    maximized: bool,
    material: &'static str,
}

struct WindowChromeRuntime {
    operating: AtomicBool,
    mica_requested: AtomicBool,
}

struct OperationGuard<'a>(&'a AtomicBool);
impl Drop for OperationGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn begin_operation(operating: &AtomicBool) -> Result<OperationGuard<'_>, String> {
    operating
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "Another window operation is in progress.".to_string())?;
    Ok(OperationGuard(operating))
}

fn assert_main(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Window controls require the main application window.".into())
    }
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        .ok()?;
    key.get_value::<String, _>("CurrentBuildNumber")
        .ok()?
        .parse()
        .ok()
}

fn apply_backdrop(window: &WebviewWindow) -> bool {
    let dark = window.theme().ok() == Some(Theme::Dark);
    let solid = if dark {
        Color(24, 24, 24, 255)
    } else {
        Color(248, 248, 248, 255)
    };
    #[cfg(windows)]
    if windows_build().is_some_and(|build| build >= 22000) {
        let effect = if dark {
            Effect::MicaDark
        } else {
            Effect::MicaLight
        };
        if window
            .set_effects(EffectsBuilder::new().effect(effect).build())
            .is_ok()
        {
            let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
            // Tauri confirms dispatch, not composition. OS accessibility settings may
            // substitute an opaque backdrop; this value describes the requested mode.
            return true;
        }
    }
    // Unsupported systems or rejected effects retain an opaque, readable fallback.
    let _ = window.set_background_color(Some(solid));
    false
}

pub fn configure_main_chrome(window: &WebviewWindow) {
    if assert_main(window.label()).is_ok() {
        window_layout::install(window);
        window.app_handle().manage(WindowChromeRuntime {
            operating: AtomicBool::new(false),
            mica_requested: AtomicBool::new(apply_backdrop(window)),
        });
        let observed = window.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::ThemeChanged(_)) {
                let mica = apply_backdrop(&observed);
                observed
                    .state::<WindowChromeRuntime>()
                    .mica_requested
                    .store(mica, Ordering::Release);
            }
        });
    }
}

#[tauri::command]
pub async fn window_chrome(
    window: WebviewWindow,
    request: WindowChromeRequest,
) -> Result<Option<WindowChromeState>, String> {
    assert_main(window.label())?;
    let failed = |_| "The window operation could not be completed.".to_string();
    let state = window.state::<WindowChromeRuntime>();
    if matches!(request, WindowChromeRequest::ReadState { }) {
        return Ok(Some(WindowChromeState {
            maximized: window.is_maximized().map_err(failed)?,
            material: if state.mica_requested.load(Ordering::Acquire) {
                "mica"
            } else {
                "solid"
            },
        }));
    }
    let _guard = begin_operation(&state.operating)?;
    match request {
        WindowChromeRequest::ReadState { } => unreachable!(),
        WindowChromeRequest::Minimize { } => window.minimize().map_err(failed)?,
        WindowChromeRequest::ToggleMaximize { } => {
            if window.is_maximized().map_err(failed)? {
                window.unmaximize().map_err(failed)?;
            } else {
                window.maximize().map_err(failed)?;
            }
        }
        // close() emits CloseRequested; never bypass the existing tray/exit policy.
        WindowChromeRequest::Close { } => window.close().map_err(failed)?,
        WindowChromeRequest::StartDragging { } => window.start_dragging().map_err(failed)?,
        WindowChromeRequest::SetLayoutMode { mode } => window_layout::set_layout(&window, mode)?,
        WindowChromeRequest::SetTheme { theme } => {
            let theme = match theme {
                WindowChromeTheme::Light => Some(Theme::Light),
                WindowChromeTheme::Dark => Some(Theme::Dark),
                WindowChromeTheme::System => None,
            };
            window.set_theme(theme).map_err(failed)?;
            state
                .mica_requested
                .store(apply_backdrop(&window), Ordering::Release);
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_mutations_cannot_overlap_and_errors_release_the_gate() {
        let operating = AtomicBool::new(false);
        let guard = begin_operation(&operating).unwrap();
        assert!(begin_operation(&operating).is_err());
        drop(guard);
        assert!(begin_operation(&operating).is_ok());
    }

    #[test]
    fn rejects_other_windows_before_any_operation() {
        assert!(assert_main("main").is_ok());
        for label in ["approval", "renderer-preflight-candidate", "", "MAIN"] {
            assert!(assert_main(label).is_err());
        }
    }

    #[test]
    fn accepts_only_fixed_actions_without_target_labels_or_paths() {
        for action in [
            "readState",
            "minimize",
            "toggleMaximize",
            "close",
            "startDragging",
        ] {
            let value = serde_json::json!({ "action": action });
            assert!(serde_json::from_value::<WindowChromeRequest>(value).is_ok());
        }
        for value in [
            serde_json::json!({ "action": "close", "label": "approval" }),
            serde_json::json!({ "action": "close", "path": "other-window" }),
            serde_json::json!({ "action": "destroy" }),
            serde_json::json!({ "action": "approvalResolve" }),
            serde_json::json!({ "action": "setTheme", "theme": "arbitrary" }),
            serde_json::json!({ "action": "setLayoutMode", "mode": "simple", "width": 400 }),
            serde_json::json!({ "action": "setLayoutMode", "mode": "arbitrary" }),
        ] {
            assert!(serde_json::from_value::<WindowChromeRequest>(value).is_err());
        }
        for value in [
            serde_json::json!({ "action": "setTheme", "theme": "dark" }),
            serde_json::json!({ "action": "setLayoutMode", "mode": "simple" }),
        ] {
            assert!(serde_json::from_value::<WindowChromeRequest>(value).is_ok());
        }
    }
}
