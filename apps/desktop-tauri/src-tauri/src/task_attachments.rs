use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[path = "task_attachments_save.rs"]
mod image_destination;
#[path = "task_attachments_windows.rs"]
mod windows_clipboard;

const MAX_FILES: usize = 8;
const MAX_PNG_BYTES: usize = 6 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16_777_216;

struct Request {
    task_id: String,
    title: String,
    project_root: PathBuf,
}
fn request(params: &Value) -> Result<Request, String> {
    let text = |key: &str, limit: usize| -> Result<String, String> {
        let value = params
            .get(key)
            .and_then(Value::as_str)
            .ok_or("附件请求无效。")?;
        if value.is_empty() || value.len() > limit || value.contains(['\0', '\r', '\n']) {
            return Err("附件请求缺少明确的任务或工作区。".into());
        }
        Ok(value.into())
    };
    let task_id = text("taskId", 128)?;
    let title = text("taskTitle", 2048)?;
    let project_root = PathBuf::from(text("projectRoot", 131072)?);
    if !project_root.is_absolute() {
        return Err("任务工作区路径无效。".into());
    }
    Ok(Request {
        task_id,
        title,
        project_root,
    })
}
fn contains(root: &Path, path: &Path) -> bool {
    let root_parts: Vec<_> = root.components().collect();
    let parts: Vec<_> = path.components().collect();
    parts.len() >= root_parts.len()
        && root_parts.iter().zip(parts.iter()).all(|(left, right)| {
            if cfg!(windows) {
                left.as_os_str()
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&right.as_os_str().to_string_lossy())
            } else {
                left == right
            }
        })
}
fn path_text(path: &Path) -> Result<String, String> {
    path.to_str()
        .filter(|text| !text.contains(['\0', '\r', '\n']))
        .map(str::to_string)
        .ok_or_else(|| "文件路径不能无损表示，未附加。".into())
}
fn authorize(app: &AppHandle, request: &Request, paths: &[String], image: bool) -> bool {
    let action = if image {
        "保存并附加"
    } else {
        "授权此任务只读"
    };
    let detail = if image {
        format!("剪贴板中是图片像素，没有原始文件路径。\n\n继续会保存为新的 PNG 文件，并附加至「{}」。移除附件不会删除已保存图片。", request.title)
    } else {
        format!("附加至「{}」：\n\n{}\n\n仅授权此任务读取上面明确列出的单个文件。不授权父文件夹或其他文件，不复制原文件内容。", request.title, paths.join("\n"))
    };
    let result = app
        .dialog()
        .message(detail)
        .title(action)
        .buttons(MessageDialogButtons::OkCancelCustom(
            action.into(),
            "取消".into(),
        ))
        .blocking_show_with_result();
    matches!(result, MessageDialogResult::Ok | MessageDialogResult::Yes)
        || matches!(result, MessageDialogResult::Custom(ref label) if label == action)
}
fn inspect_files(paths: &[PathBuf], project_root: &Path) -> Result<Vec<String>, String> {
    if paths.is_empty() || paths.len() > MAX_FILES {
        return Err("每次最多附加 8 个本地文件。".into());
    }
    let root =
        fs::canonicalize(project_root).map_err(|_| "任务工作区已失效，无法确认文件授权范围。")?;
    let mut external = Vec::new();
    for path in paths {
        if !path.is_absolute() {
            return Err("文件路径必须完整。".into());
        }
        let actual = fs::canonicalize(path).map_err(|_| "文件已移动、删除或不可读取，未附加。")?;
        if !fs::metadata(&actual)
            .map_err(|_| "文件不可读取。")?
            .is_file()
        {
            return Err("只能附加普通文件；文件夹不会获得授权。".into());
        }
        if !contains(&root, &actual) {
            external.push(path_text(&actual)?);
        }
    }
    Ok(external)
}
pub(crate) fn choose(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let request = request(params)?;
    let mut dialog = app
        .dialog()
        .file()
        .set_title(format!("为「{}」选择文件（授权本任务只读）", request.title))
        .set_directory(&request.project_root);
    if let Some(parent) = crate::task_windows::attachment_parent(app, &request.task_id) {
        dialog = dialog.set_parent(&parent);
    }
    let Some(selected) = dialog.blocking_pick_files() else {
        return Ok(json!({"kind":"empty"}));
    };
    let paths: Vec<_> = selected
        .into_iter()
        .map(|file| file.into_path().map_err(|_| "所选文件路径无效。"))
        .collect::<Result<_, _>>()?;
    if paths.is_empty() {
        return Ok(json!({"kind":"empty"}));
    }
    let external = inspect_files(&paths, &request.project_root)?;
    if !external.is_empty() && !authorize(app, &request, &external, false) {
        return Ok(json!({"kind":"empty"}));
    }
    Ok(
        json!({"kind":"files","paths":paths.iter().map(|path| path_text(path)).collect::<Result<Vec<_>,_>>()?}),
    )
}

struct PngBuffer(Vec<u8>);
impl Write for PngBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_PNG_BYTES.saturating_sub(self.0.len()) {
            return Err(io::Error::other("PNG exceeds 6 MiB"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if width == 0
        || height == 0
        || width > MAX_SIDE
        || height > MAX_SIDE
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("剪贴板图片超过限制：宽高各不超过 8192，像素总数不超过 16,777,216。".into());
    }
    if u64::from(width) * u64::from(height) * 4 != rgba.len() as u64 {
        return Err("剪贴板图片像素数据不完整。".into());
    }
    let mut output = PngBuffer(Vec::new());
    {
        let mut encoder = png::Encoder::new(&mut output, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|_| "无法编码 PNG 图片。")?;
        writer
            .write_image_data(rgba)
            .map_err(|_| "PNG 图片无法编码或超过 6 MiB；不会静默压缩或截断。")?;
        writer
            .finish()
            .map_err(|_| "PNG 图片无法完整编码或超过 6 MiB。")?;
    }
    Ok(output.0)
}
pub(crate) fn paste(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let request = request(params)?;
    match windows_clipboard::read()? {
        windows_clipboard::Payload::Files(paths) => {
            let external = inspect_files(&paths, &request.project_root)?;
            let mut displayed = paths
                .iter()
                .map(|path| path_text(path))
                .collect::<Result<Vec<_>, _>>()?;
            for path in external {
                if !displayed.contains(&path) {
                    displayed.push(path);
                }
            }
            if !authorize(app, &request, &displayed, false) {
                return Ok(json!({"kind":"empty"}));
            }
            return Ok(
                json!({"kind":"files","paths":paths.iter().map(|path| path_text(path)).collect::<Result<Vec<_>,_>>()?}),
            );
        }
        windows_clipboard::Payload::Empty => return Ok(json!({"kind":"empty"})),
        windows_clipboard::Payload::Image => {}
    }
    let image = app
        .clipboard()
        .read_image()
        .map_err(|_| "无法读取剪贴板图片，请重新复制后重试。")?;
    let png = encode_png(image.width(), image.height(), image.rgba())?;
    if !authorize(app, &request, &[], true) {
        return Ok(json!({"kind":"empty"}));
    }
    let timestamp = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|_| "无法生成图片文件名。")?
        .replace(':', "-");
    let mut dialog = app
        .dialog()
        .file()
        .set_title(format!("保存并附加至「{}」", request.title))
        .set_directory(&request.project_root)
        .set_file_name(format!("Screenshot-{timestamp}.png"))
        .add_filter("PNG 图片", &["png"]);
    if let Some(parent) = crate::task_windows::attachment_parent(app, &request.task_id) {
        dialog = dialog.set_parent(&parent);
    }
    let Some(selected) = dialog.blocking_save_file() else {
        return Ok(json!({"kind":"empty"}));
    };
    let path = selected.into_path().map_err(|_| "图片保存路径无效。")?;
    let target = image_destination::capture(&path)?;
    let root = fs::canonicalize(&request.project_root).map_err(|_| "任务工作区已失效。")?;
    let parent = fs::canonicalize(path.parent().ok_or("图片保存路径无效。")?)
        .map_err(|_| "目标文件夹不可用。")?;
    if !contains(&root, &parent) && !authorize(app, &request, &[path_text(&path)?], false) {
        return Ok(json!({"kind":"empty"}));
    }
    image_destination::save(&target, &png)?;
    Ok(json!({"kind":"clipboard-image","path":path_text(&path)?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn png_encoding_is_bounded_and_requires_complete_pixels() {
        assert!(encode_png(1, 1, &[1, 2, 3]).is_err());
        assert!(encode_png(8193, 1, &[]).is_err());
        assert!(encode_png(4097, 4096, &[]).is_err());
        let png = encode_png(1, 1, &[10, 20, 30, 255]).unwrap();
        assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
        let mut bounded = PngBuffer(vec![0; MAX_PNG_BYTES]);
        assert!(bounded.write(&[1]).is_err());
    }
    #[test]
    #[cfg(windows)]
    fn saved_clipboard_image_never_overwrites_existing_file() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("saved.png");
        let first = encode_png(1, 1, &[10, 20, 30, 255]).unwrap();
        let target = image_destination::capture(&path).unwrap();
        image_destination::save(&target, &first).unwrap();
        assert!(
            image_destination::save(&target, &encode_png(1, 1, &[30, 20, 10, 255]).unwrap())
                .is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), first);
        assert!(image_destination::capture(&root.path().join("wrong.txt")).is_err());
    }
    #[test]
    fn external_scope_is_per_file_and_does_not_match_similar_directory_prefix() {
        let root = tempfile::tempdir().unwrap();
        let workspace = root.path().join("workspace");
        fs::create_dir(&workspace).unwrap();
        let inside = workspace.join("inside.txt");
        let outside = root.path().join("outside.txt");
        fs::write(&inside, b"in").unwrap();
        fs::write(&outside, b"out").unwrap();
        assert_eq!(inspect_files(&[inside], &workspace).unwrap().len(), 0);
        assert_eq!(inspect_files(&[outside], &workspace).unwrap().len(), 1);
        assert!(inspect_files(&[workspace.clone()], &workspace).is_err());
        assert!(!contains(
            &workspace,
            &root.path().join("workspace-other/file")
        ));
    }
}
