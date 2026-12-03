//! Explicit, disposable state for real WebView2 acceptance runs.
//! This is not an owner capability and is never inferred from CI/debug builds.

use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

pub(super) const ROOT_ENV: &str = "SCR_UI_ACCEPTANCE_ROOT";
const OWNER_FILE: &str = "ui-acceptance-owner.json";
const SCHEMA: &str = "scr.tauri-ui-acceptance/v1";
const PATHS: &[(&str, &str)] = &[
    ("SCR_USER_DATA_PATH", "runtime"),
    ("SCR_WORKSPACE_ROOT", "workspace"),
    ("SCR_RUNTIME_CANDIDATE_UPDATE_ROOT", "runtime-updates"),
    ("WEBVIEW2_USER_DATA_FOLDER", "webview"),
    ("APPDATA", "appdata"),
    ("LOCALAPPDATA", "localappdata"),
    ("TEMP", "temp"),
    ("TMP", "temp"),
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Owner {
    schema_version: String,
    run_id: String,
    debug_port: u16,
    #[serde(default)]
    task_database_sha256: Option<String>,
}

#[derive(Clone, Debug)]
pub(super) struct UiAcceptance {
    root: PathBuf,
    run_id: String,
    debug_port: u16,
}

fn linked(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn plain_path(path: &Path, directory: bool) -> Result<(), String> {
    if !path.is_absolute() || path.components().any(|part| part == std::path::Component::ParentDir) {
        return Err("Acceptance paths must be absolute and canonical.".into());
    }
    for ancestor in path.ancestors() {
        let metadata = fs::symlink_metadata(ancestor)
            .map_err(|_| "An acceptance path is missing or unreadable.")?;
        if linked(&metadata) {
            return Err("Acceptance paths must not contain links or reparse points.".into());
        }
    }
    let metadata = fs::metadata(path).map_err(|_| "An acceptance path is unreadable.")?;
    if (directory && !metadata.is_dir()) || (!directory && !metadata.is_file()) {
        return Err("An acceptance path has the wrong file type.".into());
    }
    Ok(())
}

fn valid_run_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
}

fn validate_task_fixture(path: &Path, expected: &str) -> Result<(), String> {
    plain_path(path, false)?;
    let size = fs::metadata(path).map_err(|_| "Acceptance Task fixture is unavailable.")?.len();
    if size < 16 || size > 8 * 1024 * 1024 {
        return Err("Acceptance Task fixture exceeds its bounded size.".into());
    }
    let bytes = fs::read(path).map_err(|_| "Acceptance Task fixture is unreadable.")?;
    if !bytes.starts_with(b"SQLite format 3\0") || hex::encode(Sha256::digest(&bytes)) != expected {
        return Err("Acceptance Task fixture does not match its sealed content.".into());
    }
    Ok(())
}

impl UiAcceptance {
    pub(super) fn from_environment() -> Result<Option<Self>, String> {
        let Some(root) = std::env::var_os(ROOT_ENV) else {
            return Ok(None);
        };
        Self::validate(PathBuf::from(root), std::env::vars_os()).map(Some)
    }

    fn validate(
        root: PathBuf,
        environment: impl Iterator<Item = (OsString, OsString)>,
    ) -> Result<Self, String> {
        plain_path(&root, true)?;
        let owner_path = root.join(OWNER_FILE);
        plain_path(&owner_path, false)?;
        if fs::metadata(&owner_path).map_err(|_| "Acceptance ownership is unavailable.")?.len() > 1024 {
            return Err("Acceptance ownership is invalid.".into());
        }
        let owner: Owner = serde_json::from_slice(
            &fs::read(&owner_path).map_err(|_| "Acceptance ownership is unreadable.")?,
        ).map_err(|_| "Acceptance ownership is invalid.")?;
        let expected_name = format!("tauri-ui-{}", owner.run_id);
        if owner.schema_version != SCHEMA || !valid_run_id(&owner.run_id)
            || root.file_name().and_then(|name| name.to_str()) != Some(expected_name.as_str())
            || owner.debug_port < 1024
        {
            return Err("Acceptance ownership does not match its directory.".into());
        }
        let mut values = BTreeMap::new();
        for (name, value) in environment {
            let name = name.to_string_lossy().to_ascii_uppercase();
            if values.insert(name.clone(), value).is_some() {
                return Err("Acceptance environment contains duplicate keys.".into());
            }
            if name.starts_with("SCR_") && name != ROOT_ENV
                && !PATHS.iter().any(|(key, _)| *key == name)
            {
                return Err("Acceptance cannot inherit another runtime or recovery mode.".into());
            }
            if name.starts_with("WEBVIEW2_")
                && name != "WEBVIEW2_USER_DATA_FOLDER"
                && name != "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"
            {
                return Err("Acceptance cannot inherit WebView2 overrides.".into());
            }
        }
        for (name, child) in PATHS {
            let expected = root.join(child);
            plain_path(&expected, true)?;
            let supplied = values.get(*name).ok_or("Acceptance isolation is incomplete.")?;
            let supplied = Path::new(supplied);
            plain_path(supplied, true)?;
            if fs::canonicalize(supplied).map_err(|_| "Acceptance storage is unavailable.")?
                != fs::canonicalize(&expected).map_err(|_| "Acceptance storage is unavailable.")? {
                return Err("Acceptance storage escapes its owned directory.".into());
            }
            let entries = fs::read_dir(&expected).map_err(|_| "Acceptance storage is unreadable.")?
                .collect::<Result<Vec<_>, _>>().map_err(|_| "Acceptance storage is unreadable.")?;
            if *child == "runtime" && owner.task_database_sha256.is_some() {
                if entries.len() != 1 || entries[0].file_name() != "tasks.sqlite" {
                    return Err("Acceptance permits only the sealed Task database as initial runtime state.".into());
                }
                validate_task_fixture(&expected.join("tasks.sqlite"), owner.task_database_sha256.as_deref().unwrap())?;
            } else if !entries.is_empty() {
                return Err("Acceptance requires fresh, empty storage directories.".into());
            }
        }
        let arguments = format!(
            "--remote-debugging-address=127.0.0.1 --remote-debugging-port={}", owner.debug_port
        );
        if values.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") != Some(&OsString::from(arguments)) {
            return Err("Acceptance debugging must use its own loopback port.".into());
        }
        Ok(Self { root, run_id: owner.run_id, debug_port: owner.debug_port })
    }

    pub(super) fn report_path(&self) -> PathBuf {
        self.root.join("ready.json")
    }

    pub(super) fn evidence(&self) -> Value {
        json!({
            "schemaVersion": SCHEMA,
            "runId": self.run_id,
            "processId": std::process::id(),
            "runtimeDataDirectory": self.root.join("runtime"),
            "webviewDataDirectory": self.root.join("webview"),
            "workspaceDirectory": self.root.join("workspace"),
            "runtimeUpdateDirectory": self.root.join("runtime-updates"),
            "debuggerAddress": format!("127.0.0.1:{}", self.debug_port),
            "singleInstanceEnabled": false,
            "registeredConnectionOwner": false,
            "systemAutostartAvailable": false
        })
    }

    pub(super) fn start_lifetime(&self, app: AppHandle) {
        let config = self.clone();
        thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(1800);
            loop {
                let stop = config.root.join("stop");
                let requested = fs::symlink_metadata(&stop).ok().is_some_and(|metadata| {
                    metadata.is_file() && !linked(&metadata) && metadata.len() == 36
                        && fs::read_to_string(&stop).ok().as_deref() == Some(config.run_id.as_str())
                });
                if requested || Instant::now() >= deadline {
                    app.exit(0);
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        });
    }
}

pub(super) fn active() -> bool {
    std::env::var_os(ROOT_ENV).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN_ID: &str = "c174fa21-8d14-4d08-bf4a-4f5ca4a15a91";

    fn fixture() -> (tempfile::TempDir, PathBuf, BTreeMap<OsString, OsString>) {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().join(format!("tauri-ui-{RUN_ID}"));
        fs::create_dir(&root).unwrap();
        fs::write(root.join(OWNER_FILE), serde_json::to_vec(&json!({
            "schemaVersion": SCHEMA, "runId": RUN_ID, "debugPort": 43123
        })).unwrap()).unwrap();
        let mut environment = BTreeMap::new();
        environment.insert(ROOT_ENV.into(), root.clone().into_os_string());
        for (name, child) in PATHS {
            let path = root.join(child);
            fs::create_dir_all(&path).unwrap();
            environment.insert((*name).into(), path.into_os_string());
        }
        environment.insert("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS".into(),
            "--remote-debugging-address=127.0.0.1 --remote-debugging-port=43123".into());
        (temporary, root, environment)
    }

    #[test]
    fn acceptance_requires_explicit_owned_empty_storage_for_every_subsystem() {
        let (_temporary, root, environment) = fixture();
        let config = UiAcceptance::validate(root.clone(), environment.clone().into_iter()).unwrap();
        assert_eq!(config.report_path(), root.join("ready.json"));
        assert_eq!(config.evidence()["registeredConnectionOwner"], false);
        for (key, _) in PATHS {
            let mut missing = environment.clone();
            missing.remove(&OsString::from(*key));
            assert!(UiAcceptance::validate(root.clone(), missing.into_iter()).is_err(), "{key}");
        }
        fs::write(root.join("webview").join("existing-profile"), b"untouched").unwrap();
        assert!(UiAcceptance::validate(root.clone(), environment.into_iter()).is_err());
        assert_eq!(fs::read(root.join("webview").join("existing-profile")).unwrap(), b"untouched");
    }

    #[test]
    fn acceptance_rejects_recovery_owner_and_external_paths_without_mutation() {
        let (temporary, root, environment) = fixture();
        for key in ["SCR_SMOKE_REPORT_PATH", "SCR_RUNTIME_REGISTERED_CONNECTION_OWNER",
            "SCR_HOST_GUARDIAN_INTEGRATION_DIR", "SCR_UPDATE_PREFLIGHT", "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"] {
            let mut contaminated = environment.clone();
            contaminated.insert(key.into(), "untrusted".into());
            assert!(UiAcceptance::validate(root.clone(), contaminated.into_iter()).is_err(), "{key}");
        }
        let mut escaped = environment;
        escaped.insert("SCR_USER_DATA_PATH".into(), temporary.path().as_os_str().to_os_string());
        assert!(UiAcceptance::validate(root, escaped.into_iter()).is_err());
    }

    #[test]
    fn acceptance_rejects_foreign_ownership_and_wildcard_debugging() {
        let (_temporary, root, mut environment) = fixture();
        environment.insert("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS".into(),
            "--remote-debugging-address=0.0.0.0 --remote-debugging-port=43123".into());
        assert!(UiAcceptance::validate(root.clone(), environment.clone().into_iter()).is_err());
        fs::write(root.join(OWNER_FILE), b"{}").unwrap();
        assert!(UiAcceptance::validate(root, environment.into_iter()).is_err());
    }

    #[test]
    fn acceptance_allows_only_a_sealed_task_fixture_and_rejects_other_saved_configuration() {
        let (_temporary, root, environment) = fixture();
        let bytes = b"SQLite format 3\0fixture-only";
        fs::write(root.join("runtime/tasks.sqlite"), bytes).unwrap();
        assert!(UiAcceptance::validate(root.clone(), environment.clone().into_iter()).is_err());
        fs::write(root.join(OWNER_FILE), serde_json::to_vec(&json!({
            "schemaVersion": SCHEMA, "runId": RUN_ID, "debugPort": 43123,
            "taskDatabaseSha256": hex::encode(Sha256::digest(bytes))
        })).unwrap()).unwrap();
        assert!(UiAcceptance::validate(root.clone(), environment.clone().into_iter()).is_ok());
        fs::write(root.join("runtime/settings.json"), b"must-not-load").unwrap();
        assert!(UiAcceptance::validate(root.clone(), environment.clone().into_iter()).is_err());
        fs::remove_file(root.join("runtime/settings.json")).unwrap();
        fs::write(root.join("runtime/tasks.sqlite"), b"SQLite format 3\0changed").unwrap();
        assert!(UiAcceptance::validate(root, environment.into_iter()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn acceptance_rejects_a_directory_junction() {
        use std::os::windows::process::CommandExt;
        let (temporary, root, environment) = fixture();
        fs::remove_dir(root.join("webview")).unwrap();
        let target = temporary.path().join("foreign-profile");
        fs::create_dir(&target).unwrap();
        let status = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(root.join("webview")).arg(&target)
            .creation_flags(0x08000000).output().unwrap();
        assert!(status.status.success());
        assert!(UiAcceptance::validate(root.clone(), environment.into_iter()).is_err());
        fs::remove_dir(root.join("webview")).unwrap();
        assert!(target.is_dir());
    }
}
