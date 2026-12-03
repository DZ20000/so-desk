//! Resource-safe retirement shared by rolling updates and a requested restart.
use serde_json::{json, Value};
use super::{bool_field, bounded_error, optional_gateway_generation, string_field, u64_field, verify_status, RuntimeCutoverProcess};

pub(super) struct PreparedRetirement {
    pub checkpoint_id: String,
    pub external_route_desired: bool,
}

pub(super) fn prepare_retirement<P: RuntimeCutoverProcess>(
    process: &P, status: &Value, fencing_token: &str, phases: &mut Vec<String>,
    control_generation: &mut Option<u64>, gateway_generation: &mut Option<u64>,
) -> Result<PreparedRetirement, String> {
    verify_status(process, status, "active", true)?;
    phases.push("quiesce-active".into());
    let quiesced = process.call("cutover.quiesce", json!({}))?;
    let control = u64_field(&quiesced, "controlGeneration", "Runtime quiesce status")?;
    let gateway = optional_gateway_generation(&quiesced, "Runtime quiesce status")?;
    *control_generation = Some(control);
    *gateway_generation = gateway;
    phases.push("drain-active".into());
    let drained = process.call("cutover.drain", json!({
        "controlGeneration": control, "gatewayGeneration": gateway, "timeoutMs": 30_000
    }))?;
    if !bool_field(&drained, "drained", "Runtime drain report")?
        || bool_field(&drained, "timedOut", "Runtime drain report")?
        || bool_field(&drained, "interrupted", "Runtime drain report")?
        || u64_field(&drained, "unknownOutcomeCount", "Runtime drain report")? != 0
        || u64_field(&drained, "activeControlRequestCount", "Runtime drain report")? != 0
        || u64_field(&drained, "activeGatewayRequestCount", "Runtime drain report")? != 0
    {
        return Err("Runtime Host did not reach a resource-safe idle point.".into());
    }
    // A previously detached owner retains its original checkpoint. The new
    // drain still rechecks live resources before retirement.
    let checkpoint_id = if bool_field(status, "trafficDetached", "Runtime status")? {
        string_field(status, "checkpointId", "Detached Runtime checkpoint")?
    } else {
        phases.push("checkpoint-active".into());
        let checkpoint = process.call("cutover.checkpoint", json!({
            "controlGeneration": control, "gatewayGeneration": gateway, "fencingToken": fencing_token
        }))?;
        string_field(&checkpoint, "checkpointId", "Runtime cutover checkpoint")?
    };
    let observed = process.call("cutover.status", json!({}))?;
    verify_status(process, &observed, "active", true)?;
    Ok(PreparedRetirement {
        checkpoint_id,
        external_route_desired: bool_field(&observed, "externalRouteDesired", "Runtime cutover status")?,
    })
}

pub(super) fn prepare_resource_owner_retirement<P: RuntimeCutoverProcess>(process: &P, fencing_token: &str) -> Result<(), String> {
    let status = process.call("cutover.status", json!({}))?;
    verify_status(process, &status, "active", true)?;
    let already_quiesced = bool_field(&status, "controlQuiesced", "Runtime status")?;
    let mut control = None;
    let mut gateway = None;
    let prepared = prepare_retirement(process, &status, fencing_token, &mut Vec::new(), &mut control, &mut gateway);
    if let Err(error) = prepared {
        // Never reopen an old owner detached by a successful candidate switch.
        // A fresh failed retirement restores service before reporting the block.
        if !already_quiesced {
            let restored = (|| -> Result<(), String> {
                let observed = process.call("cutover.status", json!({}))?;
                let control = control.unwrap_or(u64_field(&observed, "controlGeneration", "Runtime recovery status")?);
                let gateway = gateway.or(optional_gateway_generation(&observed, "Runtime recovery status")?);
                let resumed = process.call("cutover.resume", json!({ "controlGeneration": control, "gatewayGeneration": gateway }))?;
                verify_status(process, &resumed, "active", true)?;
                if bool_field(&resumed, "controlQuiesced", "Runtime resume status")? {
                    return Err("The owner still reports paused service.".into());
                }
                Ok(())
            })();
            if let Err(recovery) = restored {
                return Err(format!("{} Runtime retirement was blocked and service restoration is pending: {}; {}",
                    super::RECOVERY_PENDING_PREFIX, bounded_error(error), bounded_error(recovery)));
            }
        }
        return Err(error);
    }
    Ok(())
}

pub(super) fn retire_resource_owner<P: RuntimeCutoverProcess>(process: &P, fencing_token: &str) -> Result<(), String> {
    prepare_resource_owner_retirement(process, fencing_token)?;
    // A missing acknowledgement or slow OS exit is not permission to kill.
    process.retire()
}

fn maintenance_operation(params: &Value, name: &str) -> Result<Value, String> {
    let values = params.as_object().ok_or("A fixed maintenance transaction is required.")?;
    if values.len() != 3 || !["transactionId", "configSha256", "workerPlanSha256"].iter().all(|key| values.contains_key(*key)) {
        return Err("Only the prepared transaction identity and file digests are accepted.".into());
    }
    string_field(params, "transactionId", "Maintenance transaction")?;
    let mut input = values.clone();
    input.insert("operation".into(), Value::String(name.into()));
    Ok(Value::Object(input))
}

fn maintenance_scope_matches(reply: &Value, params: &Value, phase: &str, generation: Option<u64>) -> bool {
    reply.get("protocol").and_then(Value::as_str) == Some("scr.native-maintenance-retirement/v1")
        && reply.get("transactionId") == params.get("transactionId")
        && reply.get("phase").and_then(Value::as_str) == Some(phase)
        && reply.get("generation").and_then(Value::as_u64).is_some_and(|value| value > 0 && generation.is_none_or(|expected| expected == value))
}

fn resume_after_maintenance_abort<P: RuntimeCutoverProcess>(process: &P, params: &Value, generation: Option<u64>) -> Result<(), String> {
    let aborted = process.call("maintenance.worker", maintenance_operation(params, "abort")?)?;
    if !maintenance_scope_matches(&aborted, params, "aborted", generation) {
        return Err("The worker cancellation was not acknowledged.".into());
    }
    let observed = process.call("cutover.status", json!({}))?;
    let resumed = process.call("cutover.resume", json!({
        "controlGeneration": u64_field(&observed, "controlGeneration", "Runtime resume status")?,
        "gatewayGeneration": optional_gateway_generation(&observed, "Runtime resume status")?,
    }))?;
    verify_status(process, &resumed, "active", true)?;
    if bool_field(&resumed, "controlQuiesced", "Runtime resume status")?
        || bool_field(&resumed, "trafficDetached", "Runtime resume status")? {
        return Err("The previous owner has not resumed ordinary service.".into());
    }
    Ok(())
}

pub(super) fn prepare_maintenance_retirement<P: RuntimeCutoverProcess>(
    process: &P, params: &Value, fencing_token: &str,
) -> Result<Value, String> {
    let checked_input = maintenance_operation(params, "check")?;
    let status = process.call("cutover.status", json!({}))?;
    verify_status(process, &status, "active", true)?;
    if bool_field(&status, "controlQuiesced", "Runtime status")? || bool_field(&status, "trafficDetached", "Runtime status")? {
        return Err("The current owner already has a pending retirement.".into());
    }
    let checked = process.call("maintenance.worker", checked_input)?;
    if !maintenance_scope_matches(&checked, params, "prepared", None) { return Err("The prepared worker scope was not verified.".into()); }
    let generation = checked.get("generation").and_then(Value::as_u64);
    // No worker has been activated, so a busy resource leaves the ordinary
    // owner running and the fixed transaction available for a later attempt.
    prepare_resource_owner_retirement(process, fencing_token)?;
    let started = process.call("maintenance.worker", maintenance_operation(params, "start")?);
    if let Ok(ref reply) = started {
        if maintenance_scope_matches(reply, params, "stopping", generation) { return Ok(reply.clone()); }
    }
    let reason = started.err().unwrap_or_else(|| "The worker did not confirm its native retirement phase.".into());
    match resume_after_maintenance_abort(process, params, generation) {
        Ok(()) => Err(format!("Maintenance was cancelled; the current owner resumed: {}", bounded_error(reason))),
        Err(recovery) => Err(format!("{} Maintenance retirement outcome is pending; the current owner was retained: {}; {}",
            super::RECOVERY_PENDING_PREFIX, bounded_error(reason), bounded_error(recovery))),
    }
}

// A retry observes the same fixed transaction. It never treats a transaction
// phase as proof that the live owner is safe to close.
pub(super) fn recover_maintenance_retirement<P: RuntimeCutoverProcess>(
    process: &P, params: &Value, fencing_token: &str,
) -> Result<bool, String> {
    let recover = || -> Result<bool, String> {
        let state = process.call("maintenance.worker", maintenance_operation(params, "status")?)?;
        let phase = string_field(&state, "phase", "Maintenance recovery status")?;
        if !maintenance_scope_matches(&state, params, &phase, None) { return Err("The maintenance recovery scope changed.".into()); }
        let generation = state.get("generation").and_then(Value::as_u64);
        if phase == "stopping" && state.get("stopBoundaryCrossed").and_then(Value::as_bool) == Some(true)
            && state.get("requestedAction") == Some(&Value::Null) {
            prepare_resource_owner_retirement(process, fencing_token)?;
            return Ok(true);
        }
        resume_after_maintenance_abort(process, params, generation)?;
        Ok(false)
    };
    recover().map_err(|error| format!("{} Maintenance recovery remains pending; the owner was retained: {}",
        super::RECOVERY_PENDING_PREFIX, bounded_error(error)))
}
