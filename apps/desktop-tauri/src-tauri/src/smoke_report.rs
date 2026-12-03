use std::{path::PathBuf, thread, time::Duration};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::{
    availability::HostAvailability, host_guardian::HostGuardian, runtime_host::{self, RuntimeHost},
    shell_services, ui_acceptance::UiAcceptance, UiReadiness, UpdatePreflightMetadata,
    UPDATE_PREFLIGHT_SCHEMA_VERSION,
};

pub(super) fn start_smoke_report(
    app: AppHandle,
    runtime: RuntimeHost,
    readiness: UiReadiness,
    availability: HostAvailability,
    guardian: HostGuardian,
    path: PathBuf,
    update_preflight: Result<Option<UpdatePreflightMetadata>, String>,
    ui_acceptance: Option<UiAcceptance>,
) {
    thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        let mut state_result = runtime.call("state.get", json!({}));
        while state_result
            .as_ref()
            .ok()
            .and_then(|state| state.get("phase"))
            .and_then(Value::as_str)
            .is_some_and(|phase| phase == "starting")
            && std::time::Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(150));
            state_result = runtime.call("state.get", json!({}));
        }
        if state_result
            .as_ref()
            .ok()
            .and_then(|state| state.get("phase"))
            .and_then(Value::as_str)
            == Some("stopped")
        {
            state_result = runtime.call("runtime.start", json!({}));
        }

        let mut ui_payload = readiness.snapshot();
        while ui_payload.is_none() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(100));
            ui_payload = readiness.snapshot();
        }
        let ui_ready = ui_payload.as_ref().is_some_and(|payload| {
            let href = payload
                .get("href")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let title = payload
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let ready_state = payload
                .get("readyState")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let app_child_count = payload
                .get("appChildCount")
                .and_then(Value::as_u64)
                .unwrap_or_default();
            let local_asset = href.starts_with("http://tauri.localhost/")
                || href.starts_with("https://tauri.localhost/")
                || href.starts_with("tauri://localhost/");
            local_asset
                && title == "Sovereign Code Runtime"
                && matches!(ready_state, "interactive" | "complete")
                && app_child_count > 0
        });

        let manifest_result = runtime.call("manifest.get", json!({}));
        let task_snapshot_result = runtime.call(
            "tasks.snapshot",
            json!({
                "offset": 0,
                "limit": 1
            }),
        );
        let resource_result = shell_services::resource_snapshot(&runtime, guardian.process_id());
        let availability_state = availability.state();
        let availability_ready = availability_state.get("available").and_then(Value::as_bool)
            == Some(true)
            && availability_state
                .get("sampledAt")
                .is_some_and(|value| !value.is_null());
        let (update_preflight_evidence, update_preflight_error) = match update_preflight {
            Ok(Some(metadata)) => match std::env::current_exe() {
                Ok(executable_path) => (
                    Some(json!({
                        "schemaVersion": UPDATE_PREFLIGHT_SCHEMA_VERSION,
                        "releaseId": metadata.release_id,
                        "releaseSequence": metadata.release_sequence,
                        "manifestSha256": metadata.manifest_sha256,
                        "executablePath": executable_path.to_string_lossy(),
                        "runtimeHostProtocolVersion": runtime_host::protocol_version()
                    })),
                    None,
                ),
                Err(error) => (
                    None,
                    Some(format!(
                        "Candidate preflight executable identity is unavailable: {error}"
                    )),
                ),
            },
            Ok(None) => (None, None),
            Err(error) => (None, Some(error)),
        };
        let ok = update_preflight_error.is_none()
            && state_result
                .as_ref()
                .ok()
                .and_then(|state| state.get("phase"))
                .and_then(Value::as_str)
                == Some("running")
            && manifest_result
                .as_ref()
                .ok()
                .is_some_and(|manifest| !manifest.is_null())
            && task_snapshot_result
                .as_ref()
                .ok()
                .and_then(|snapshot| snapshot.get("schemaVersion"))
                .and_then(Value::as_str)
                == Some("scr.task-workspace/v1")
            && resource_result.is_ok()
            && availability_ready
            && ui_ready;
        let report = json!({
            "schemaVersion": "scr.tauri-smoke/v1",
            "ok": ok,
            "uiReady": ui_ready,
            "ui": ui_payload,
            "state": state_result.as_ref().ok(),
            "stateError": state_result.as_ref().err(),
            "manifest": manifest_result.as_ref().ok(),
            "manifestError": manifest_result.as_ref().err(),
            "tasks": task_snapshot_result.as_ref().ok(),
            "tasksError": task_snapshot_result.as_ref().err(),
            "resources": resource_result.as_ref().ok(),
            "resourceError": resource_result.as_ref().err(),
            "availability": availability_state,
            "updatePreflight": update_preflight_evidence,
            "updatePreflightError": update_preflight_error,
            "uiAcceptance": ui_acceptance.as_ref().map(|config| {
                let mut evidence = config.evidence();
                evidence["guardianEnabled"] = json!(guardian.is_enabled());
                evidence
            })
        });
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let write_result = serde_json::to_vec_pretty(&report)
            .map_err(|error| error.to_string())
            .and_then(|bytes| std::fs::write(&path, bytes).map_err(|error| error.to_string()));
        if write_result.is_err() {
            app.exit(2);
        } else if !ok || ui_acceptance.is_none() {
            app.exit(if ok { 0 } else { 1 });
        }
    });
}
