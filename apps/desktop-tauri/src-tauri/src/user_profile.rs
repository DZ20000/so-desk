//! The runtime, native instance and WebView share one resolved user profile.
use std::{env, fs, path::{Path, PathBuf}};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

#[derive(Clone)]
pub(crate) struct UserProfile {
    pub path: PathBuf,
    pub explicit: bool,
    pub custom: bool,
}

// One native path representation is shared with Node and WebView2.
pub(crate) fn platform_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

fn canonical_location(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() { return Err("The user data directory must be absolute.".into()); }
    if path.exists() {
        return fs::canonicalize(path).map(platform_path).map_err(|error| format!("Could not resolve the user data directory: {error}"));
    }
    let parent = path.parent().ok_or("The user data directory has no existing ancestor.")?;
    let name = path.file_name().ok_or("The user data directory is invalid.")?;
    Ok(canonical_location(parent)?.join(name))
}

fn identity(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    if cfg!(windows) { text.to_lowercase() } else { path.to_string_lossy().into_owned() }
}

impl UserProfile {
    pub(crate) fn from_environment(identifier: &str) -> Result<Self, String> {
        let default = dirs::data_dir().ok_or("Could not resolve the default user data directory.")?.join(identifier);
        let explicit = env::var_os("SCR_USER_DATA_PATH").or_else(|| env::var_os("SCR_RESOURCE_BENCHMARK_USER_DATA")).map(PathBuf::from);
        Self::from_paths(default, explicit)
    }

    fn from_paths(default: PathBuf, explicit: Option<PathBuf>) -> Result<Self, String> {
        let Some(path) = explicit else { return Ok(Self { path: default, explicit: false, custom: false }); };
        if !path.is_absolute() { return Err("The user data directory must be absolute.".into()); }
        fs::create_dir_all(&path).map_err(|error| format!("Could not create the explicit user data directory: {error}"))?;
        let path = canonical_location(&path)?;
        let custom = identity(&path) != identity(&canonical_location(&default)?);
        Ok(Self { path, explicit: true, custom })
    }

    pub(crate) fn configure(&self, config: &mut tauri::Config, validated_ui_acceptance: bool) {
        if !self.custom { return; }
        // The ordinary profile retains its original native instance identity.
        let digest = format!("{:x}", Sha256::digest(identity(&self.path).as_bytes()));
        config.identifier = format!("{}.profile.{digest}", config.identifier);
        if !validated_ui_acceptance {
            // WebView2's supported process-local override also covers task and
            // approval windows created after the initial window. No user or
            // machine environment/registry value is changed.
            env::set_var("WEBVIEW2_USER_DATA_FOLDER", self.path.join("webview"));
        }
    }
}

pub(crate) fn path(app: &AppHandle) -> PathBuf {
    app.state::<UserProfile>().path.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_explicit_canonical_default_keeps_the_registered_instance() {
        let root = tempfile::tempdir().unwrap();
        let default = root.path().join("default");
        fs::create_dir(&default).unwrap();
        let profile = UserProfile::from_paths(default.clone(), Some(default.join("."))).unwrap();
        assert!(profile.explicit);
        assert!(!profile.custom);
        assert_eq!(profile.path, canonical_location(&default).unwrap());
        #[cfg(windows)]
        assert!(!profile.path.to_string_lossy().starts_with(r"\\?\"));
    }
    #[test]
    fn custom_profiles_have_distinct_stable_identities_and_paths() {
        let root = tempfile::tempdir().unwrap();
        let default = root.path().join("default");
        let one = UserProfile::from_paths(default.clone(), Some(root.path().join("one"))).unwrap();
        let same = UserProfile::from_paths(default.clone(), Some(root.path().join("one").join("."))).unwrap();
        let two = UserProfile::from_paths(default, Some(root.path().join("two"))).unwrap();
        assert!(one.custom && two.custom);
        assert_eq!(identity(&one.path), identity(&same.path));
        assert_ne!(identity(&one.path), identity(&two.path));
        assert!(UserProfile::from_paths(root.path().join("default"), Some(PathBuf::from("relative"))).is_err());
    }
}
