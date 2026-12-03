use std::sync::{Arc, Mutex};

use super::{
    commit_after_canary, execute_cutover, RuntimeCutoverProcess, RECOVERY_PENDING_PREFIX,
};
use serde_json::{json, Value};

#[derive(Clone)]
struct FakeProcess {
    instance_id: String,
    release_id: String,
    role: &'static str,
    promoted: Arc<Mutex<bool>>,
    calls: Arc<Mutex<Vec<String>>>,
    fail_at: Arc<Mutex<Option<String>>>,
    shutdowns: Arc<Mutex<u32>>,
    fail_shutdown: Arc<Mutex<bool>>,
    retirements: Arc<Mutex<u32>>,
    resource_drain: Arc<Mutex<bool>>,
    quiesced: Arc<Mutex<bool>>,
    worker_phase: Arc<Mutex<String>>,
    worker_start_failure: Arc<Mutex<Option<&'static str>>>,
}

impl FakeProcess {
    fn new(instance_id: &str, release_id: &str, role: &'static str) -> Self {
        Self {
            instance_id: instance_id.into(),
            release_id: release_id.into(),
            role,
            promoted: Arc::new(Mutex::new(role == "active")),
            calls: Arc::new(Mutex::new(Vec::new())),
            fail_at: Arc::new(Mutex::new(None)),
            shutdowns: Arc::new(Mutex::new(0)),
            fail_shutdown: Arc::new(Mutex::new(false)),
            retirements: Arc::new(Mutex::new(0)),
            resource_drain: Arc::new(Mutex::new(true)),
            quiesced: Arc::new(Mutex::new(false)),
            worker_phase: Arc::new(Mutex::new("prepared".into())),
            worker_start_failure: Arc::new(Mutex::new(None)),
        }
    }

    fn fail_at(&self, method: &str) {
        *self.fail_at.lock().unwrap() = Some(method.into());
    }

    fn fail_shutdown(&self) {
        *self.fail_shutdown.lock().unwrap() = true;
    }
}

impl RuntimeCutoverProcess for FakeProcess {
    fn instance_id(&self) -> String {
        self.instance_id.clone()
    }

    fn release_id(&self) -> String {
        self.release_id.clone()
    }

    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let call_name = if method == "maintenance.worker" { format!("{method}:{}", params["operation"].as_str().unwrap_or("invalid")) } else { method.into() };
        self.calls.lock().unwrap().push(call_name);
        if self.fail_at.lock().unwrap().as_deref() == Some(method) {
            return Err(format!("{method} failed"));
        }
        match method {
            "cutover.status" => Ok(json!({
                "instanceId": self.instance_id,
                "releaseId": self.release_id,
                "resourceDrain": if *self.resource_drain.lock().unwrap() { Some("scr.runtime-resource-drain/v1") } else { None },
                "role": if *self.promoted.lock().unwrap() { "active" } else { self.role },
                "promoted": *self.promoted.lock().unwrap(),
                "promotedCheckpointId": if *self.promoted.lock().unwrap() {
                    Value::String("checkpoint-1".into())
                } else {
                    Value::Null
                },
                "controlQuiesced": *self.quiesced.lock().unwrap(),
                "controlGeneration": 1,
                "gateway": {
                    "generation": 1,
                    "acceptingRequests": true
                },
                "externalRouteDesired": true,
                "trafficDetached": false
            })),
            "cutover.quiesce" => { *self.quiesced.lock().unwrap() = true; Ok(json!({
                "controlGeneration": 1,
                "gateway": { "generation": 1 }
            })) },
            "cutover.drain" => Ok(json!({
                "drained": true,
                "timedOut": false,
                "interrupted": false,
                "unknownOutcomeCount": 0,
                "activeControlRequestCount": 0,
                "activeGatewayRequestCount": 0
            })),
            "cutover.checkpoint" => Ok(json!({
                "checkpointId": "checkpoint-1"
            })),
            "cutover.detach" => Ok(json!({
                "trafficDetached": true
            })),
            "cutover.promote" => {
                *self.promoted.lock().unwrap() = true;
                Ok(json!({
                    "instanceId": self.instance_id,
                    "releaseId": self.release_id,
                    "resourceDrain": "scr.runtime-resource-drain/v1",
                    "role": "active",
                    "promoted": true,
                    "promotedCheckpointId": "checkpoint-1"
                }))
            }
            "cutover.canary" => Ok(json!({
                "instanceId": self.instance_id,
                "releaseId": self.release_id,
                "resourceDrain": if *self.resource_drain.lock().unwrap() { Some("scr.runtime-resource-drain/v1") } else { None },
                "promoted": true,
                "promotedCheckpointId": "checkpoint-1",
                "externalRouteDesired": true
            })),
            "cutover.resume" => { *self.quiesced.lock().unwrap() = false; Ok(json!({
                "instanceId": self.instance_id,
                "releaseId": self.release_id,
                "resourceDrain": if *self.resource_drain.lock().unwrap() { Some("scr.runtime-resource-drain/v1") } else { None },
                "role": "active",
                "promoted": true,
                "promotedCheckpointId": "checkpoint-1",
                "controlQuiesced": false,
                "controlGeneration": 2,
                "gateway": {
                    "generation": 2,
                    "acceptingRequests": true
                },
                "externalRouteDesired": true,
                "trafficDetached": false
            })) },
            "maintenance.worker" => {
                let operation = params["operation"].as_str().unwrap();
                let mut phase = self.worker_phase.lock().unwrap();
                match operation {
                    "check" if phase.as_str() == "prepared" => {},
                    "start" => {
                        if *self.worker_start_failure.lock().unwrap() == Some("before-commit") { return Err("start failed".into()); }
                        *phase = "stopping".into();
                        if *self.worker_start_failure.lock().unwrap() == Some("after-commit") { return Err("start reply lost".into()); }
                    },
                    "abort" if phase.as_str() != "stopping" => { *phase = "aborted".into(); },
                    "status" => {},
                    _ => return Err("worker operation refused".into()),
                }
                Ok(json!({ "protocol": "scr.native-maintenance-retirement/v1", "transactionId": params["transactionId"],
                    "generation": 7, "phase": *phase, "stopBoundaryCrossed": phase.as_str() == "stopping", "requestedAction": null }))
            },
            _ => Err(format!("unexpected method {method}: {params}")),
        }
    }

    fn shutdown(&self) -> Result<(), String> {
        *self.shutdowns.lock().unwrap() += 1;
        if *self.fail_shutdown.lock().unwrap() {
            Err("shutdown failed".into())
        } else {
            Ok(())
        }
    }

    fn retire(&self) -> Result<(), String> {
        *self.retirements.lock().unwrap() += 1;
        if *self.fail_shutdown.lock().unwrap() { Err("retirement pending".into()) } else { Ok(()) }
    }
}

#[test]
fn commits_only_after_checkpoint_detach_promotion_and_canary() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    assert_eq!(execution.outcome, "committed");
    assert_eq!(execution.checkpoint_id.as_deref(), Some("checkpoint-1"));
    assert_eq!(
        active.calls.lock().unwrap().as_slice(),
        [
            "cutover.status",
            "cutover.quiesce",
            "cutover.drain",
            "cutover.checkpoint",
            "cutover.status",
            "cutover.detach"
        ]
    );
    assert_eq!(
        candidate.calls.lock().unwrap().as_slice(),
        ["cutover.status", "cutover.promote", "cutover.canary"]
    );
}

#[test]
fn candidate_canary_failure_stops_candidate_and_resumes_active() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    candidate.fail_at("cutover.canary");
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    assert_eq!(execution.outcome, "rolled-back");
    assert!(execution
        .failure_reason
        .as_deref()
        .is_some_and(|value| value.contains("cutover.canary failed")));
    assert_eq!(*candidate.shutdowns.lock().unwrap(), 0);
    assert_eq!(*candidate.retirements.lock().unwrap(), 1);
    assert_eq!(
        active.calls.lock().unwrap().last().map(String::as_str),
        Some("cutover.resume")
    );
}

#[test]
fn quiesce_uncertain_failure_reloads_generation_and_resumes_active() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    active.fail_at("cutover.quiesce");
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    assert_eq!(execution.outcome, "rolled-back");
    assert_eq!(
        active.calls.lock().unwrap().as_slice(),
        [
            "cutover.status",
            "cutover.quiesce",
            "cutover.status",
            "cutover.resume"
        ]
    );
}

#[test]
fn promoted_candidate_shutdown_failure_is_fail_closed() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    candidate.fail_at("cutover.canary");
    candidate.fail_shutdown();
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    assert_eq!(execution.outcome, "failed");
    assert!(execution
        .cleanup_failures
        .iter()
        .any(|value| value.contains("stop-candidate")));
    assert_ne!(
        active.calls.lock().unwrap().last().map(String::as_str),
        Some("cutover.resume")
    );
    assert!(execution
        .cleanup_failures
        .iter()
        .any(|value| { value.contains("promoted candidate shutdown was not confirmed") }));
}

#[test]
fn durable_commit_failure_stops_candidate_and_resumes_previous_authority() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    let error = commit_after_canary(&active, &candidate, execution, || {
        Err::<(), String>("state publish failed".into())
    })
    .unwrap_err();

    assert!(error.contains("previous Runtime Host authority was restored"));
    assert_eq!(*candidate.shutdowns.lock().unwrap(), 0);
    assert_eq!(*candidate.retirements.lock().unwrap(), 1);
    assert_eq!(
        active.calls.lock().unwrap().last().map(String::as_str),
        Some("cutover.resume")
    );
}

#[test]
fn uncertain_durable_commit_rollback_keeps_both_owners_alive() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    candidate.fail_shutdown();
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    let error = commit_after_canary(&active, &candidate, execution, || {
        Err::<(), String>("state publish failed".into())
    })
    .unwrap_err();

    assert!(error.starts_with(RECOVERY_PENDING_PREFIX));
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
    assert_ne!(
        active.calls.lock().unwrap().last().map(String::as_str),
        Some("cutover.resume")
    );
}

#[test]
fn resume_failure_is_reported_as_fail_closed() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    candidate.fail_at("cutover.canary");
    active.fail_at("cutover.resume");
    let execution = execute_cutover(
        &active,
        &candidate,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );

    assert_eq!(execution.outcome, "failed");
    assert!(execution
        .cleanup_failures
        .iter()
        .any(|value| value.contains("resume-active")));
}
#[test]
fn retirement_refuses_legacy_or_busy_owners_without_shutdown() {
    for legacy in [true, false] {
        let active = FakeProcess::new("active-1", "release-1", "active");
        if legacy { *active.resource_drain.lock().unwrap() = false; }
        else { active.fail_at("cutover.drain"); }
        let result = super::retire_resource_owner(&active, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
        assert!(result.is_err());
        assert_eq!(*active.shutdowns.lock().unwrap(), 0);
        assert_eq!(*active.retirements.lock().unwrap(), 0);
        if !legacy { assert_eq!(active.calls.lock().unwrap().last().map(String::as_str), Some("cutover.resume")); }
    }
}

#[test]
fn a_promoted_candidate_with_live_work_is_not_force_stopped_for_rollback() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    let candidate = FakeProcess::new("candidate-2", "release-2", "candidate");
    let execution = execute_cutover(&active, &candidate, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    candidate.fail_at("cutover.quiesce");
    let result = commit_after_canary(&active, &candidate, execution, || Err::<(), String>("commit refused".into()));
    assert!(result.unwrap_err().starts_with(RECOVERY_PENDING_PREFIX));
    assert_eq!(*candidate.shutdowns.lock().unwrap(), 0);
    assert_eq!(*candidate.retirements.lock().unwrap(), 0);
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
    assert_ne!(active.calls.lock().unwrap().last().map(String::as_str), Some("cutover.resume"));
}

fn maintenance_params() -> Value {
    json!({ "transactionId": "df4f2327-1878-41d4-9ef5-d63769fdb8be", "configSha256": "a".repeat(64), "workerPlanSha256": "b".repeat(64) })
}

#[test]
fn busy_owner_never_activates_the_maintenance_worker() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    active.fail_at("cutover.drain");
    let error = super::retirement::prepare_maintenance_retirement(&active, &maintenance_params(), "fence").unwrap_err();
    assert!(!super::cutover_recovery_pending(&error));
    assert!(!*active.quiesced.lock().unwrap());
    assert!(!active.calls.lock().unwrap().iter().any(|value| value == "maintenance.worker:start"));
    assert_eq!(*active.worker_phase.lock().unwrap(), "prepared");
    assert_eq!(*active.retirements.lock().unwrap(), 0);
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
}

#[test]
fn cancelled_worker_resumes_the_current_owner_without_shutdown() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    *active.worker_start_failure.lock().unwrap() = Some("before-commit");
    let error = super::retirement::prepare_maintenance_retirement(&active, &maintenance_params(), "fence").unwrap_err();
    assert!(!super::cutover_recovery_pending(&error));
    assert_eq!(*active.worker_phase.lock().unwrap(), "aborted");
    assert!(!*active.quiesced.lock().unwrap());
    assert_eq!(*active.retirements.lock().unwrap(), 0);
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
}

#[test]
fn lost_commit_reply_requires_a_fresh_resource_drain_before_retirement() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    *active.worker_start_failure.lock().unwrap() = Some("after-commit");
    let params = maintenance_params();
    let error = super::retirement::prepare_maintenance_retirement(&active, &params, "fence").unwrap_err();
    assert!(super::cutover_recovery_pending(&error));
    assert!(*active.quiesced.lock().unwrap());
    active.fail_at("cutover.drain");
    assert!(super::retirement::recover_maintenance_retirement(&active, &params, "fence").is_err());
    assert_eq!(*active.retirements.lock().unwrap(), 0);
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
    *active.fail_at.lock().unwrap() = None;
    assert!(super::retirement::recover_maintenance_retirement(&active, &params, "fence").unwrap());
}

#[test]
fn failed_resume_retains_recovery_until_the_same_owner_is_serving() {
    let active = FakeProcess::new("active-1", "release-1", "active");
    *active.worker_start_failure.lock().unwrap() = Some("before-commit");
    active.fail_at("cutover.resume");
    let params = maintenance_params();
    let error = super::retirement::prepare_maintenance_retirement(&active, &params, "fence").unwrap_err();
    assert!(super::cutover_recovery_pending(&error));
    assert!(*active.quiesced.lock().unwrap());
    *active.fail_at.lock().unwrap() = None;
    assert!(!super::retirement::recover_maintenance_retirement(&active, &params, "fence").unwrap());
    assert!(!*active.quiesced.lock().unwrap());
    assert_eq!(*active.shutdowns.lock().unwrap(), 0);
}

