use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::runtime_host::{generate_session_secret, RuntimeHost, RuntimeHostCandidate};

#[path = "runtime_host_retirement.rs"]
mod retirement;
use retirement::{prepare_retirement, retire_resource_owner, prepare_maintenance_retirement, recover_maintenance_retirement};

const CUTOVER_RECEIPT_SCHEMA_VERSION: &str = "scr.runtime-host-owner-cutover/v1";
const RECOVERY_PENDING_PREFIX: &str = "RUNTIME_HOST_RECOVERY_PENDING:";

pub(crate) fn cutover_recovery_pending(error: &str) -> bool {
    error.starts_with(RECOVERY_PENDING_PREFIX)
}
const IDENTIFIER_PATTERN: fn(u8, usize) -> bool = |byte, index| {
    (index == 0 && byte.is_ascii_alphanumeric())
        || (index > 0
            && (byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-')))
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeHostOwnerStatus {
    schema_version: &'static str,
    instance_id: String,
    release_id: String,
    process_id: Option<u32>,
    runtime_script_sha256: String,
    healthy: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeHostRollingEndpointIdentity {
    instance_id: String,
    release_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeHostRollingRouterSnapshot {
    generation: u64,
    active: RuntimeHostRollingEndpointIdentity,
    fencing_token_sha256: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeHostRollingStatus {
    schema_version: &'static str,
    enabled: bool,
    busy: bool,
    active: RuntimeHostRollingRouterSnapshot,
    disabled_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeHostOwnerCutoverReceipt {
    schema_version: &'static str,
    outcome: &'static str,
    previous_release_id: String,
    previous_instance_id: String,
    candidate_release_id: String,
    candidate_instance_id: Option<String>,
    checkpoint_id: Option<String>,
    external_route_desired: Option<bool>,
    previous_process_id: Option<u32>,
    candidate_process_id: Option<u32>,
    started_at_unix_ms: u64,
    completed_at_unix_ms: u64,
    phases: Vec<String>,
    failure_reason: Option<String>,
    cleanup_failures: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct RuntimeHostSupervisor {
    inner: Arc<RuntimeHostSupervisorInner>,
}

#[derive(Clone)]
struct PendingMaintenanceRetirement {
    params: Value,
    shutdown_requested: bool,
}

struct RuntimeHostSupervisorInner {
    app: AppHandle,
    active: Mutex<RuntimeHost>,
    transition: Mutex<()>,
    retained: Mutex<Vec<RuntimeHost>>,
    maintenance_pending: Mutex<Option<PendingMaintenanceRetirement>>,
    rolling_enabled: AtomicBool,
    generation: AtomicU64,
    fencing_token_sha256: Mutex<Option<String>>,
}

trait RuntimeCutoverProcess {
    fn instance_id(&self) -> String;
    fn release_id(&self) -> String;
    fn call(&self, method: &str, params: Value) -> Result<Value, String>;
    fn shutdown(&self) -> Result<(), String>;
    fn retire(&self) -> Result<(), String>;
}

impl RuntimeCutoverProcess for RuntimeHost {
    fn instance_id(&self) -> String {
        self.instance_id()
    }

    fn release_id(&self) -> String {
        self.release_id()
    }

    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.call(method, params)
    }

    fn shutdown(&self) -> Result<(), String> {
        self.shutdown()
    }

    fn retire(&self) -> Result<(), String> {
        self.retire_after_drain()
    }
}

#[derive(Debug)]
struct CutoverExecution {
    outcome: &'static str,
    checkpoint_id: Option<String>,
    external_route_desired: Option<bool>,
    phases: Vec<String>,
    failure_reason: Option<String>,
    cleanup_failures: Vec<String>,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

fn bounded_error(error: impl Into<String>) -> String {
    error
        .into()
        .replace(['\r', '\n', '\0'], " ")
        .chars()
        .take(1_024)
        .collect()
}

fn sha256_text(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn validate_identifier(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 256
        || !value
            .bytes()
            .enumerate()
            .all(|(index, byte)| IDENTIFIER_PATTERN(byte, index))
    {
        return Err(format!("{label} is invalid."));
    }
    Ok(())
}

fn object<'a>(value: &'a Value, label: &str) -> Result<&'a serde_json::Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{label} must be an object."))
}

fn string_field(value: &Value, key: &str, label: &str) -> Result<String, String> {
    let value = object(value, label)?
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{label} field {key} is invalid."))?;
    validate_identifier(value, &format!("{label} field {key}"))?;
    Ok(value.to_string())
}

fn bool_field(value: &Value, key: &str, label: &str) -> Result<bool, String> {
    object(value, label)?
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| format!("{label} field {key} is invalid."))
}

fn u64_field(value: &Value, key: &str, label: &str) -> Result<u64, String> {
    object(value, label)?
        .get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| format!("{label} field {key} is invalid."))
}

fn optional_gateway_generation(value: &Value, label: &str) -> Result<Option<u64>, String> {
    match object(value, label)?.get("gateway") {
        Some(Value::Null) | None => Ok(None),
        Some(gateway) => Ok(Some(u64_field(
            gateway,
            "generation",
            "Runtime Gateway status",
        )?)),
    }
}

fn verify_status<P: RuntimeCutoverProcess>(
    process: &P,
    status: &Value,
    expected_role: &str,
    expected_promoted: bool,
) -> Result<(), String> {
    let label = "Runtime cutover status";
    if status.get("resourceDrain").and_then(Value::as_str) != Some("scr.runtime-resource-drain/v1") {
        return Err("Runtime Host does not provide resource-safe drain; a verified legacy migration is required.".into());
    }
    if string_field(status, "instanceId", label)? != process.instance_id() {
        return Err("Runtime cutover status reported the wrong instance ID.".into());
    }
    if string_field(status, "releaseId", label)? != process.release_id() {
        return Err("Runtime cutover status reported the wrong release ID.".into());
    }
    if object(status, label)?.get("role").and_then(Value::as_str) != Some(expected_role) {
        return Err("Runtime cutover status reported the wrong authority role.".into());
    }
    if bool_field(status, "promoted", label)? != expected_promoted {
        return Err("Runtime cutover status reported the wrong promotion state.".into());
    }
    Ok(())
}

fn restore_previous_authority<P: RuntimeCutoverProcess>(
    active: &P,
    candidate: &P,
    candidate_authority_attempted: bool,
    quiesce_attempted: bool,
    mut control_generation: Option<u64>,
    mut gateway_generation: Option<u64>,
    external_route_desired: Option<bool>,
    phases: &mut Vec<String>,
    cleanup_failures: &mut Vec<String>,
) -> bool {
    let mut restored = true;
    phases.push("stop-candidate".into());
    let candidate_stop = if candidate_authority_attempted {
        generate_session_secret().and_then(|token| retire_resource_owner(candidate, &token))
    } else {
        candidate.shutdown()
    };
    let candidate_shutdown_confirmed = match candidate_stop {
        Ok(()) => true,
        Err(error) => {
            cleanup_failures.push(format!("stop-candidate: {}", bounded_error(error)));
            false
        }
    };
    if candidate_authority_attempted && !candidate_shutdown_confirmed {
        cleanup_failures.push(
            "resume-active skipped because promoted candidate shutdown was not confirmed.".into(),
        );
        return false;
    }
    if !quiesce_attempted {
        return restored;
    }

    phases.push("resume-active".into());
    if control_generation.is_none() {
        match active.call("cutover.status", json!({})) {
            Ok(status) => {
                control_generation =
                    u64_field(&status, "controlGeneration", "Runtime recovery status").ok();
                gateway_generation =
                    optional_gateway_generation(&status, "Runtime recovery status")
                        .ok()
                        .flatten();
            }
            Err(error) => {
                cleanup_failures.push(format!("resume-active-status: {}", bounded_error(error)))
            }
        }
    }
    let Some(control_generation) = control_generation else {
        cleanup_failures.push("resume-active: Runtime control generation is unavailable.".into());
        return false;
    };
    match active.call(
        "cutover.resume",
        json!({
            "controlGeneration": control_generation,
            "gatewayGeneration": gateway_generation
        }),
    ) {
        Ok(status) => {
            let resumed = verify_status(active, &status, "active", true).is_ok()
                && bool_field(&status, "controlQuiesced", "Runtime resume status") == Ok(false)
                && bool_field(&status, "trafficDetached", "Runtime resume status") == Ok(false)
                && external_route_desired.is_none_or(|expected| {
                    bool_field(&status, "externalRouteDesired", "Runtime resume status")
                        == Ok(expected)
                })
                && gateway_generation.is_none_or(|_| {
                    object(&status, "Runtime resume status")
                        .ok()
                        .and_then(|record| record.get("gateway"))
                        .and_then(Value::as_object)
                        .and_then(|gateway| gateway.get("acceptingRequests"))
                        .and_then(Value::as_bool)
                        == Some(true)
                });
            if !resumed {
                restored = false;
                cleanup_failures
                    .push("resume-active: Runtime Host authority was not fully restored.".into());
            }
        }
        Err(error) => {
            restored = false;
            cleanup_failures.push(format!("resume-active: {}", bounded_error(error)));
        }
    }
    restored
}

fn commit_after_canary<P, T, F>(
    active: &P,
    candidate: &P,
    mut execution: CutoverExecution,
    commit: F,
) -> Result<(CutoverExecution, T), String>
where
    P: RuntimeCutoverProcess,
    F: FnOnce() -> Result<T, String>,
{
    if execution.outcome != "committed" {
        let reason = execution
            .failure_reason
            .clone()
            .unwrap_or_else(|| "Runtime Host cutover did not commit.".into());
        if execution.outcome == "failed" {
            return Err(format!(
                "{RECOVERY_PENDING_PREFIX} Runtime Host cutover recovery was not confirmed; owners were kept alive: {reason}"
            ));
        }
        return Err(format!(
            "Runtime Host candidate cutover rolled back: {reason}"
        ));
    }

    match commit() {
        Ok(value) => Ok((execution, value)),
        Err(error) => {
            let error = bounded_error(error);
            let restored = restore_previous_authority(
                active,
                candidate,
                true,
                true,
                None,
                None,
                execution.external_route_desired,
                &mut execution.phases,
                &mut execution.cleanup_failures,
            );
            if restored {
                Err(format!(
                    "Runtime candidate durable activation commit failed after canary; previous Runtime Host authority was restored: {error}"
                ))
            } else {
                Err(format!(
                    "{RECOVERY_PENDING_PREFIX} Runtime candidate durable activation commit failed; owners were kept alive for recovery: {error}"
                ))
            }
        }
    }
}

fn execute_cutover<P: RuntimeCutoverProcess>(
    active: &P,
    candidate: &P,
    fencing_token: &str,
) -> CutoverExecution {
    let mut phases = Vec::new();
    let mut cleanup_failures = Vec::new();
    let mut control_generation = None;
    let mut gateway_generation = None;
    let mut checkpoint_id = None;
    let mut external_route_desired = None;
    let mut quiesce_attempted = false;
    let mut candidate_authority_attempted = false;

    let operation = (|| -> Result<(), String> {
        phases.push("verify-active".into());
        let active_status = active.call("cutover.status", json!({}))?;
        verify_status(active, &active_status, "active", true)?;

        phases.push("verify-candidate".into());
        let candidate_status = candidate.call("cutover.status", json!({}))?;
        verify_status(candidate, &candidate_status, "candidate", false)?;

        quiesce_attempted = true;
        let prepared = prepare_retirement(active, &active_status, fencing_token, &mut phases,
            &mut control_generation, &mut gateway_generation)?;
        let control = control_generation.ok_or("Runtime control generation is unavailable.")?;
        let gateway = gateway_generation;
        let checkpoint = prepared.checkpoint_id;
        let route_desired = prepared.external_route_desired;
        checkpoint_id = Some(checkpoint.clone());
        external_route_desired = Some(route_desired);

        phases.push("detach-active-route".into());
        let detached = active.call(
            "cutover.detach",
            json!({
                "controlGeneration": control,
                "gatewayGeneration": gateway,
                "checkpointId": checkpoint,
                "fencingToken": fencing_token
            }),
        )?;
        if !bool_field(&detached, "trafficDetached", "Runtime detach status")? {
            return Err("Runtime Host did not detach its external route.".into());
        }

        phases.push("promote-candidate".into());
        candidate_authority_attempted = true;
        let promoted = candidate.call(
            "cutover.promote",
            json!({
                "checkpointId": checkpoint_id,
                "fencingToken": fencing_token,
                "externalRouteDesired": route_desired
            }),
        )?;
        verify_status(candidate, &promoted, "active", true)?;
        if object(&promoted, "Runtime promotion status")?
            .get("promotedCheckpointId")
            .and_then(Value::as_str)
            != checkpoint_id.as_deref()
        {
            return Err("Runtime Host candidate promotion used the wrong checkpoint.".into());
        }

        phases.push("canary-candidate".into());
        let canary = candidate.call("cutover.canary", json!({}))?;
        if string_field(&canary, "instanceId", "Runtime canary")? != candidate.instance_id()
            || string_field(&canary, "releaseId", "Runtime canary")? != candidate.release_id()
            || !bool_field(&canary, "promoted", "Runtime canary")?
            || object(&canary, "Runtime canary")?
                .get("promotedCheckpointId")
                .and_then(Value::as_str)
                != checkpoint_id.as_deref()
            || bool_field(&canary, "externalRouteDesired", "Runtime canary")? != route_desired
        {
            return Err("Runtime Host candidate canary identity did not match the cutover.".into());
        }
        Ok(())
    })();

    match operation {
        Ok(()) => CutoverExecution {
            outcome: "committed",
            checkpoint_id,
            external_route_desired,
            phases,
            failure_reason: None,
            cleanup_failures,
        },
        Err(error) => {
            let failure_reason = bounded_error(error);
            let restored = restore_previous_authority(
                active,
                candidate,
                candidate_authority_attempted,
                quiesce_attempted,
                control_generation,
                gateway_generation,
                external_route_desired,
                &mut phases,
                &mut cleanup_failures,
            );
            CutoverExecution {
                outcome: if restored { "rolled-back" } else { "failed" },
                checkpoint_id,
                external_route_desired,
                phases,
                failure_reason: Some(failure_reason),
                cleanup_failures,
            }
        }
    }
}

impl RuntimeHostSupervisor {
    pub(crate) fn start(app: AppHandle) -> Result<Self, String> {
        let active = RuntimeHost::start(app.clone())?;
        Ok(Self {
            inner: Arc::new(RuntimeHostSupervisorInner {
                app,
                active: Mutex::new(active),
                transition: Mutex::new(()),
                retained: Mutex::new(Vec::new()),
                maintenance_pending: Mutex::new(None),
                rolling_enabled: AtomicBool::new(false),
                generation: AtomicU64::new(1),
                fencing_token_sha256: Mutex::new(None),
            }),
        })
    }

    pub(crate) fn active(&self) -> RuntimeHost {
        self.inner
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub(crate) fn status(&self) -> RuntimeHostOwnerStatus {
        let active = self.active();
        RuntimeHostOwnerStatus {
            schema_version: "scr.runtime-host-owner-status/v1",
            instance_id: active.instance_id(),
            release_id: active.release_id(),
            process_id: active.process_id(),
            runtime_script_sha256: active.runtime_script_sha256(),
            healthy: active.is_healthy(),
        }
    }

    pub(crate) fn set_rolling_enabled(&self, enabled: bool) {
        self.inner.rolling_enabled.store(enabled, Ordering::SeqCst);
    }

    pub(crate) fn rolling_status(&self) -> RuntimeHostRollingStatus {
        let active = self.active();
        let enabled = self.inner.rolling_enabled.load(Ordering::SeqCst);
        let busy = self.inner.transition.try_lock().is_err() || self.require_settled_retirements().is_err();
        let fencing_token_sha256 = self
            .inner
            .fencing_token_sha256
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        RuntimeHostRollingStatus {
            schema_version: "scr.runtime-rolling-service-status/v1",
            enabled,
            busy,
            active: RuntimeHostRollingRouterSnapshot {
                generation: self.inner.generation.load(Ordering::SeqCst),
                active: RuntimeHostRollingEndpointIdentity {
                    instance_id: active.instance_id(),
                    release_id: active.release_id(),
                },
                fencing_token_sha256,
            },
            disabled_reason: (!enabled)
                .then(|| "No trusted signed Runtime candidate launcher is configured.".into()),
        }
    }

    pub(crate) fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        if method == "maintenance.retire" { return self.retire_for_maintenance(params); }
        if method == "maintenance.worker" || method == "tool-definitions.update" || method == "shutdown"
            || (method.starts_with("cutover.") && method != "cutover.status") {
            return Err("Runtime lifecycle mutation requires its native owner transition.".into());
        }
        self.active().call(method, params)
    }

    fn retain_on_error<T>(&self, host: &RuntimeHost, result: Result<T, String>) -> Result<T, String> {
        if result.is_err() && !host.has_exited().unwrap_or(false) {
            let mut retained = self.inner.retained.lock().unwrap_or_else(|p| p.into_inner());
            if !retained.iter().any(|item| item.instance_id() == host.instance_id()) {
                retained.push(host.clone());
            }
        }
        result
    }

    fn require_settled_retirements(&self) -> Result<(), String> {
        if self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()).is_some() {
            return Err("A native maintenance retirement is still pending.".into());
        }
        let mut retained = self.inner.retained.lock().unwrap_or_else(|p| p.into_inner());
        retained.retain(|host| !host.has_exited().unwrap_or(false));
        if retained.is_empty() { Ok(()) }
        else { Err("A previous Runtime owner is still retained; resolve its retirement before another update.".into()) }
    }

    pub(crate) fn recovery_pending(&self) -> bool {
        self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()).is_some()
            || self.require_settled_retirements().is_err()
    }

    fn retire_for_maintenance(&self, params: Value) -> Result<Value, String> {
        let _transition = self.inner.transition.try_lock()
            .map_err(|_| "Another Runtime Host transition is already active.".to_string())?;
        let active = self.active();
        let pending = self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(previous) = pending {
            if previous.params != params { return Err("Another maintenance retirement remains pending.".into()); }
            if active.has_exited()? {
                return Ok(json!({ "retired": true, "transactionId": params.get("transactionId"), "processId": active.process_id() }));
            }
            if previous.shutdown_requested {
                return Err("The original Runtime owner has not exited; it was kept alive.".into());
            }
            if !recover_maintenance_retirement(&active, &params, &generate_session_secret()?)? {
                *self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()) = None;
                return Ok(json!({ "retired": false, "cancelled": true, "transactionId": params.get("transactionId") }));
            }
        } else {
            self.require_settled_retirements()?;
            if let Err(error) = prepare_maintenance_retirement(&active, &params, &generate_session_secret()?) {
                if cutover_recovery_pending(&error) {
                    *self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()) = Some(PendingMaintenanceRetirement { params, shutdown_requested: false });
                }
                return Err(error);
            }
        }
        *self.inner.maintenance_pending.lock().unwrap_or_else(|p| p.into_inner()) = Some(PendingMaintenanceRetirement { params: params.clone(), shutdown_requested: true });
        active.retire_after_drain()?;
        Ok(json!({ "retired": true, "transactionId": params.get("transactionId"), "processId": active.process_id() }))
    }

    pub(crate) fn retire_for_restart(&self) -> Result<(), String> {
        let _transition = self.inner.transition.try_lock()
            .map_err(|_| "Another Runtime Host transition is already active.".to_string())?;
        let retained = self.inner.retained.lock().unwrap_or_else(|p| p.into_inner()).clone();
        for host in retained {
            if !host.has_exited()? { retire_resource_owner(&host, &generate_session_secret()?)?; }
        }
        self.require_settled_retirements()?;
        let active = self.active();
        if active.has_exited()? { return Ok(()); }
        retire_resource_owner(&active, &generate_session_secret()?)
    }

    pub(crate) fn update_verified_tool_definitions(
        &self, release_id: &str, slot_root: PathBuf, sha256: &str,
    ) -> Result<Value, String> {
        let _transition = self.inner.transition.try_lock()
            .map_err(|_| "Another Runtime Host transition is already active.".to_string())?;
        self.require_settled_retirements()?;
        // Reuse the native direct-slot/digest checks, without starting the candidate.
        let verified = RuntimeHostCandidate::from_verified_slot(release_id, slot_root, sha256)?;
        let active = self.active();
        let result = active.call("tool-definitions.update", json!({
            "slotRoot": verified.slot_root, "sha256": verified.runtime_script_sha256,
        }))?;
        if result.get("scope").and_then(Value::as_str) != Some("tool-definitions")
            || result.get("lifetime").and_then(Value::as_str) != Some("current-owner")
            || result.get("runtimeReplaced").and_then(Value::as_bool) != Some(false)
            || result.get("processId").and_then(Value::as_u64) != active.process_id().map(u64::from)
        {
            return Err("Tool-definition activation returned an inconsistent owner identity.".into());
        }
        Ok(json!({
            "schemaVersion": "scr.runtime-tool-definitions-activation/v1",
            "scope": "tool-definitions", "lifetime": "current-owner", "runtimeReplaced": false,
            "releaseId": release_id, "runtimeScriptSha256": sha256,
            "ownerInstanceId": active.instance_id(), "processId": active.process_id(),
        }))
    }

    pub(crate) fn approval_current(&self) -> Result<Option<Value>, String> {
        self.active().approval_current()
    }

    pub(crate) fn approval_resolve(&self, request_id: &str, decision: &str) -> Result<(), String> {
        self.active().approval_resolve(request_id, decision)
    }

    pub(crate) fn shutdown(&self) -> Result<(), String> {
        let _transition = self
            .inner
            .transition
            .lock()
            .map_err(|_| "Runtime Host transition lock is poisoned.".to_string())?;
        self.active().shutdown()
    }

    pub(crate) fn cutover_verified_slot<T, F>(
        &self,
        release_id: impl Into<String>,
        slot_root: PathBuf,
        runtime_script_sha256: impl Into<String>,
        commit: F,
    ) -> Result<T, String>
    where
        F: FnOnce(&RuntimeHostOwnerCutoverReceipt) -> Result<T, String>,
    {
        if !self.inner.rolling_enabled.load(Ordering::SeqCst) {
            return Err("Signed Runtime candidate cutover is not enabled.".into());
        }
        let _transition = self
            .inner
            .transition
            .try_lock()
            .map_err(|_| "Another Runtime Host cutover is already active.".to_string())?;
        self.require_settled_retirements()?;
        let started_at_unix_ms = now_unix_ms();
        let active = self.active();
        let candidate_spec =
            RuntimeHostCandidate::from_verified_slot(release_id, slot_root, runtime_script_sha256)?;
        let previous_release_id = active.release_id();
        let previous_instance_id = active.instance_id();
        let previous_process_id = active.process_id();
        let candidate_release_id = candidate_spec.release_id.clone();
        let candidate_instance_id = candidate_spec.instance_id.clone();
        let fencing_token = candidate_spec.promotion_fencing_token.clone();
        let candidate = RuntimeHost::start_candidate(
            self.inner.app.clone(),
            &candidate_spec,
            &active.gateway_bearer_token(),
        )
        .map_err(|error| {
            format!(
                "Could not start verified Runtime Host candidate: {}",
                bounded_error(error)
            )
        })?;
        let candidate_process_id = candidate.process_id();
        let execution = execute_cutover(&active, &candidate, &fencing_token);
        if execution.outcome != "committed" {
            return self.retain_on_error(&candidate, commit_after_canary(&active, &candidate, execution, || Ok::<(), String>(())))
                .map(|_| unreachable!());
        }

        {
            let active_guard = self
                .inner
                .active
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if active_guard.instance_id() != previous_instance_id {
                drop(active_guard);
                return self.retain_on_error(&candidate, commit_after_canary(&active, &candidate, execution, || {
                    Err::<(), String>(
                        "Active Runtime Host changed before durable ownership publication.".into(),
                    )
                }))
                .map(|_| unreachable!());
            }
        }

        let current_generation = self.inner.generation.load(Ordering::SeqCst);
        let Some(next_generation) = current_generation.checked_add(1) else {
            return self.retain_on_error(&candidate, commit_after_canary(&active, &candidate, execution, || {
                Err::<(), String>(
                    "Runtime Host rolling generation reached its maximum value.".into(),
                )
            }))
            .map(|_| unreachable!());
        };

        let receipt = RuntimeHostOwnerCutoverReceipt {
            schema_version: CUTOVER_RECEIPT_SCHEMA_VERSION,
            outcome: "committed",
            previous_release_id,
            previous_instance_id: previous_instance_id.clone(),
            candidate_release_id,
            candidate_instance_id: Some(candidate_instance_id),
            checkpoint_id: execution.checkpoint_id.clone(),
            external_route_desired: execution.external_route_desired,
            previous_process_id,
            candidate_process_id,
            started_at_unix_ms,
            completed_at_unix_ms: now_unix_ms(),
            phases: execution.phases.clone(),
            failure_reason: None,
            cleanup_failures: execution.cleanup_failures.clone(),
        };
        let (_execution, committed_value) =
            self.retain_on_error(&candidate, commit_after_canary(&active, &candidate, execution, || commit(&receipt)))?;

        let mut active_guard = self
            .inner
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        debug_assert_eq!(active_guard.instance_id(), previous_instance_id);
        candidate.enable_state_events();
        *active_guard = candidate.clone();
        self.inner
            .generation
            .store(next_generation, Ordering::SeqCst);
        *self
            .inner
            .fencing_token_sha256
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(sha256_text(&fencing_token));
        drop(active_guard);
        if let Err(error) = self.retain_on_error(&active, retire_resource_owner(&active, &fencing_token)) {
            eprintln!(
                "Previous Runtime Host cleanup failed after durable candidate publication: {}",
                bounded_error(error)
            );
        }
        Ok(committed_value)
    }
}

#[cfg(test)]
#[path = "runtime_host_supervisor_tests.rs"]
mod tests;
