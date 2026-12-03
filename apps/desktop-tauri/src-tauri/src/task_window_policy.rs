use serde_json::Value;

pub fn task_id(value: &str) -> Result<(), String> {
    if value.is_empty() || value.chars().count() > 128 ||
        value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("A valid Task identity is required.".into());
    }
    Ok(())
}

pub fn valid_label(value: &str) -> bool {
    value.strip_prefix("task-").is_some_and(|hash|
        hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
}

#[derive(Debug, PartialEq, Eq)]
pub enum ControlScope { General, Task, RunList, Run }

pub fn control_scope(method: &str, params: &Value, bound_task: &str) -> Result<ControlScope, String> {
    let object = params.as_object().ok_or("Task window parameters must be an object.")?;
    match method {
        "state.get" | "tasks.attachments.capabilities" if object.is_empty() => Ok(ControlScope::General),
        "elevation.cancel" | "tasks.get" | "tasks.coordination.operator-inbox" | "tasks.message.user" |
        "tasks.attachments.choose" | "tasks.attachments.paste" | "tasks.attachments.inspect" | "tasks.attachments.preview-image" |
        "tasks.message.user.with-attachments" | "tasks.continuation.read" | "tasks.continuation.targets" |
        "tasks.continuation.bind" | "tasks.continuation.unbind" | "tasks.continuation.retry" => {
            if object.get("taskId").and_then(Value::as_str) != Some(bound_task) {
                return Err("This window is bound to a different Task.".into());
            }
            Ok(ControlScope::Task)
        }
        "runs.list" => Ok(ControlScope::RunList),
        "runs.get" | "runs.cancel" => {
            let id = object.get("runId").and_then(Value::as_str).ok_or("A run identity is required.")?;
            task_id(id)?;
            Ok(ControlScope::Run)
        }
        _ => Err("This operation is unavailable in a Task conversation window.".into()),
    }
}

fn explicit_id(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|value| !value.is_empty() && value.trim() == *value)
}

pub fn run_belongs_to_task(run: &Value, task: &str) -> bool {
    let direct = explicit_id(run.get("taskId"));
    let metadata = explicit_id(run.get("metadata").and_then(|value| value.get("taskId")));
    !(direct.is_some() && metadata.is_some() && direct != metadata) &&
        direct.or(metadata) == Some(task)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn task_commands_require_the_bound_identity_and_reject_host_authority() {
        for method in ["elevation.cancel", "tasks.get", "tasks.message.user", "tasks.message.user.with-attachments",
            "tasks.attachments.choose", "tasks.continuation.read", "tasks.continuation.targets",
            "tasks.continuation.bind", "tasks.continuation.unbind", "tasks.continuation.retry"] {
            assert_eq!(control_scope(method, &json!({"taskId":"a"}), "a").unwrap(), ControlScope::Task);
            assert!(control_scope(method, &json!({"taskId":"b"}), "a").is_err());
            assert!(control_scope(method, &json!({}), "a").is_err());
        }
        for method in ["model.list", "model.text", "runtime.stop", "runtime.start", "tool.invoke", "workspace.choose",
            "approval.resolve", "tasks.snapshot", "tasks.organize", "renderer_update_activate", "host_startup_set"] {
            assert!(control_scope(method, &json!({"taskId":"a"}), "a").is_err());
        }
        assert!(control_scope("state.get", &json!({}), "a").is_ok());
        assert!(control_scope("state.get", &json!({"taskId":"a"}), "a").is_err());
    }

    #[test]
    fn run_scope_requires_consistent_producer_identity() {
        assert!(run_belongs_to_task(&json!({"metadata":{"taskId":"a"}}), "a"));
        assert!(run_belongs_to_task(&json!({"taskId":"a","metadata":{"taskId":"a"}}), "a"));
        for run in [json!({}), json!({"metadata":{"taskId":"b"}}),
            json!({"taskId":"a","metadata":{"taskId":"b"}}), json!({"metadata":{"taskId":" a "}})] {
            assert!(!run_belongs_to_task(&run, "a"));
        }
    }

    #[test]
    fn window_labels_and_task_ids_are_bounded() {
        assert!(valid_label(&format!("task-{}", "a".repeat(64))));
        for label in ["main", "approval", "renderer-preflight-a", "task-a", "task-../main"] {
            assert!(!valid_label(label));
        }
        assert!(task_id("task-a").is_ok());
        for id in ["", "a b", "a\nb", "a\0b"] { assert!(task_id(id).is_err()); }
        assert!(task_id(&"a".repeat(129)).is_err());
    }
}
