use super::*;

impl RuntimeCandidateUpdateManager {
    pub(crate) fn tool_definitions_activation_receipt(&self, verified: &VerifiedRuntimeCandidate) -> RuntimeCandidateActivationReceipt {
        let activated_at_unix_ms = now_unix_ms();
        RuntimeCandidateActivationReceipt {
            schema_version: UPDATE_ACTIVATION_RECEIPT_SCHEMA_VERSION,
            receipt_id: sha256_bytes(format!("tool-definitions\n{}\n{}\n{activated_at_unix_ms}", verified.release_id(), verified.runtime_script_sha256()).as_bytes()),
            release_id: verified.release_id().into(), release_sequence: verified.release_sequence(),
            outcome: "activated", activated_at_unix_ms,
            activation_scope: Some("tool-definitions"), lifetime: Some("managed-reapply"), runtime_replaced: Some(false),
        }
    }
    fn verified_tool_definitions_release(
        &self, transition: &RuntimeCandidateTransitionGuard<'_>, release_id: &str,
    ) -> Result<VerifiedRuntimeCandidate, String> {
        self.assert_transition_guard(transition)?;
        if !self.is_enabled() { return Err("No trusted Runtime candidate signing keys are provisioned.".into()); }
        let snapshot = self.preflight_snapshot(release_id).map_err(managed_preflight_error)?;
        let verified = self.verified_from_snapshot(release_id, &snapshot).map_err(managed_preflight_error)?;
        if !verified.tool_definitions_only() { return Err("Signed candidate is not a tool-definition release.".into()); }
        Ok(verified)
    }

    /// Persist an intent, apply it using the current owner, and restore prior
    /// intent on rejection. This never changes whole-Runtime active authority.
    pub(crate) fn select_tool_definitions_and_apply<T>(
        &self, transition: &RuntimeCandidateTransitionGuard<'_>, verified: &VerifiedRuntimeCandidate,
        apply: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let observed = self.verified_tool_definitions_release(transition, verified.release_id())?;
        if observed.runtime_script_sha256 != verified.runtime_script_sha256 || observed.slot_root != verified.slot_root {
            return Err("Tool-definition candidate identity changed before selection.".into());
        }
        let previous = {
            let mut state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
            let previous = state.clone();
            if state.selected_tool_definitions_release_id.as_deref() != Some(verified.release_id()) {
                state.previous_tool_definitions_release_id = state.selected_tool_definitions_release_id.clone();
                state.selected_tool_definitions_release_id = Some(verified.release_id().into());
            }
            if let Err(error) = write_state(&self.inner.state_path, &state) { *state = previous; return Err(error); }
            previous
        };
        match apply() {
            Ok(value) => Ok(value),
            Err(error) => {
                let mut state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
                write_state(&self.inner.state_path, &previous).map_err(|restore| format!("{error}; tool-definition selection restore failed: {restore}"))?;
                *state = previous;
                Err(error)
            }
        }
    }

    /// Startup retries the selected signed subset, then its previous accepted
    /// subset, and finally retains the already running built-in/current Host.
    pub(crate) fn restore_tool_definitions(
        &self, transition: &RuntimeCandidateTransitionGuard<'_>,
        mut apply: impl FnMut(&VerifiedRuntimeCandidate) -> Result<(), String>,
    ) -> Result<(), String> {
        self.assert_transition_guard(transition)?;
        let original = self.inner.state.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let Some(selected) = original.selected_tool_definitions_release_id.as_ref() else { return Ok(()); };
        let result = self.verified_tool_definitions_release(transition, selected).and_then(|candidate| apply(&candidate));
        if result.is_ok() { return Ok(()); }
        let fallback = original.previous_tool_definitions_release_id.as_ref().filter(|previous| {
            self.verified_tool_definitions_release(transition, previous).and_then(|candidate| apply(&candidate)).is_ok()
        }).cloned();
        let mut recovered = original;
        recovered.selected_tool_definitions_release_id = fallback;
        recovered.previous_tool_definitions_release_id = None;
        recovered.last_failure = Some("RUNTIME_TOOL_DEFINITIONS_STARTUP_FALLBACK".into());
        write_state(&self.inner.state_path, &recovered)?;
        *self.inner.state.lock().unwrap_or_else(|p| p.into_inner()) = recovered;
        Ok(())
    }
}
