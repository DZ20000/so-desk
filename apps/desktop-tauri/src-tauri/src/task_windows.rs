use crate::{
    renderer_update::{RendererUpdateManager, RENDERER_PROTOCOL_SCHEME},
    runtime_endpoint_router::{RuntimeEndpointRouter, RuntimeHostEndpoint},
    task_window_policy::{self, ControlScope},
    window_chrome::{WindowChromeRequest, WindowChromeTheme},
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State,
    Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

struct Entry {
    task_id: String,
    label: String,
    operating: AtomicBool,
}
#[derive(Default)]
struct Inner {
    entries: Mutex<HashMap<String, Arc<Entry>>>,
    opening: Mutex<()>,
    attachment_senders: Mutex<HashMap<String, String>>,
}
#[derive(Clone, Default)]
pub struct TaskWindows(Arc<Inner>);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum TaskWindowRequest {
    ReadContext {},
    Open { #[serde(rename = "taskId")] task_id: String, beside: bool },
    ShowInWorkbench { #[serde(rename = "taskId")] task_id: String },
}

impl TaskWindows {
    fn bound(&self, window: &WebviewWindow) -> Result<Arc<Entry>, String> {
        let entry = self.0.entries.lock().map_err(|_| "Task window state is unavailable.")?
            .values().find(|entry| entry.label == window.label()).cloned()
            .ok_or("The Task window is not registered.")?;
        let url = window.url().map_err(|_| "The Task window URL is unavailable.")?;
        if !window.state::<RendererUpdateManager>().navigation_authorized(window.label(), &url) {
            return Err("The Task window renderer is not authorized.".into());
        }
        Ok(entry)
    }

    fn context(&self, window: &WebviewWindow) -> Result<Value, String> {
        if window.label() == "main" {
            let url = window.url().map_err(|_| "The workbench URL is unavailable.")?;
            if !window.state::<RendererUpdateManager>().navigation_authorized("main", &url) {
                return Err("The workbench renderer is not authorized.".into());
            }
            return Ok(json!({"kind":"main"}));
        }
        Ok(json!({"kind":"task","taskId":self.bound(window)?.task_id}))
    }

    fn assert_task(&self, window: &WebviewWindow, task_id: &str) -> Result<(), String> {
        task_window_policy::task_id(task_id)?;
        self.context(window)?;
        if window.label() != "main" && self.bound(window)?.task_id != task_id {
            return Err("This window is bound to a different Task.".into());
        }
        Ok(())
    }

    fn remove(&self, app: &AppHandle, entry: &Arc<Entry>) {
        let mut entries = self.0.entries.lock().unwrap_or_else(|error| error.into_inner());
        if entries.get(&entry.task_id).is_some_and(|current| Arc::ptr_eq(current, entry)) {
            entries.remove(&entry.task_id);
            drop(entries);
            app.state::<RendererUpdateManager>().unregister_task_window(&entry.label);
        }
    }

    fn open(&self, source: &WebviewWindow, task_id: String, beside: bool,
        router: &RuntimeEndpointRouter<RuntimeHostEndpoint>) -> Result<Value, String> {
        let _opening = self.0.opening.lock().map_err(|_| "Another Task window is opening.")?;
        self.assert_task(source, &task_id)?;
        let app = source.app_handle();
        let detail = router.call("tasks.get", json!({"taskId":task_id,"messageLimit":1}))?;
        if detail.get("task").and_then(|task| task.get("id")).and_then(Value::as_str) != Some(&task_id) {
            return Err("The Task identity changed.".into());
        }
        let existing = self.0.entries.lock().map_err(|_| "Task window state is unavailable.")?.get(&task_id).cloned();
        if let Some(entry) = existing {
            if let Some(window) = app.get_webview_window(&entry.label) {
                if beside && window.label() != source.label() { place(&window, source, true)?; }
                let _ = window.unminimize();
                window.show().map_err(|_| "The Task window could not be shown.")?;
                window.set_focus().map_err(|_| "The Task window could not be focused.")?;
                return Ok(json!({"taskId":task_id,"outcome":"focused"}));
            }
            self.remove(app, &entry);
        }
        if self.0.entries.lock().map_err(|_| "Task window state is unavailable.")?.len() >= 8 {
            return Err("Close a Task window before opening another one.".into());
        }
        let label = format!("task-{}", hex::encode(Sha256::digest(task_id.as_bytes())));
        let renderer = app.state::<RendererUpdateManager>();
        let url = renderer.register_task_window(&label)?;
        let webview_url = if url.scheme() == RENDERER_PROTOCOL_SCHEME {
            WebviewUrl::CustomProtocol(url)
        } else { WebviewUrl::App("index.html".into()) };
        let title: String = detail.get("task").and_then(|task| task.get("title")).and_then(Value::as_str)
            .unwrap_or("Task").chars().filter(|c| !c.is_control()).take(160).collect();
        let entry = Arc::new(Entry { task_id: task_id.clone(), label: label.clone(), operating: AtomicBool::new(false) });
        self.0.entries.lock().map_err(|_| "Task window state is unavailable.")?.insert(task_id.clone(), entry.clone());
        let window = match WebviewWindowBuilder::new(app, &label, webview_url)
            .title(format!("{title} — Sovereign")).inner_size(600.0, 760.0).min_inner_size(360.0, 560.0)
            .decorations(false).visible(false).focused(false).build() {
            Ok(window) => window,
            Err(_) => { self.remove(app, &entry); return Err("The Task window could not be created.".into()); }
        };
        let state = self.clone();
        let observed_app = app.clone();
        let observed_entry = entry.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) { state.remove(&observed_app, &observed_entry); }
        });
        if let Err(error) = place(&window, source, beside).and_then(|_| {
            window.show().map_err(|_| "The Task window could not be shown.".to_string())?;
            window.set_focus().map_err(|_| "The Task window could not be focused.".to_string())
        }) {
            let _ = window.destroy();
            self.remove(app, &entry);
            return Err(error);
        }
        Ok(json!({"taskId":task_id,"outcome":"opened"}))
    }
}

fn frame_extent(window: &WebviewWindow) -> Result<PhysicalSize<u32>, String> {
    let outer = window.outer_size().map_err(|_| "The window frame is unavailable.")?;
    let inner = window.inner_size().map_err(|_| "The window content size is unavailable.")?;
    Ok(PhysicalSize::new(outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height)))
}

fn fit_window(position: PhysicalPosition<i32>, desired: PhysicalSize<u32>, frame: PhysicalSize<u32>,
    origin: PhysicalPosition<i32>, available: PhysicalSize<u32>) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let size = PhysicalSize::new(desired.width.min(available.width.saturating_sub(frame.width)),
        desired.height.min(available.height.saturating_sub(frame.height)));
    let clamp = |value: i32, start: i32, extent: u32, length: u32| {
        i64::from(value).clamp(i64::from(start), i64::from(start) + i64::from(extent.saturating_sub(length))) as i32
    };
    (PhysicalPosition::new(clamp(position.x, origin.x, available.width, size.width + frame.width),
        clamp(position.y, origin.y, available.height, size.height + frame.height)), size)
}

fn beside_sizes(available: PhysicalSize<u32>, frames: [PhysicalSize<u32>; 2], source_minimum: f64,
    scale: f64) -> Result<([PhysicalSize<u32>; 2], u32), String> {
    let minimum = (source_minimum * scale).round() as u32 + frames[0].width;
    let second_minimum = (360.0 * scale).round() as u32 + frames[1].width;
    let gap = (12.0 * scale).round() as u32;
    if available.width < minimum + second_minimum + gap {
        return Err("This display is too narrow to place both windows side by side.".into());
    }
    let first = ((available.width - gap) / 2).clamp(minimum, available.width - gap - second_minimum);
    Ok(([PhysicalSize::new(first - frames[0].width, available.height.saturating_sub(frames[0].height)),
        PhysicalSize::new(available.width - first - gap - frames[1].width,
            available.height.saturating_sub(frames[1].height))], first + gap))
}

fn place(window: &WebviewWindow, source: &WebviewWindow, beside: bool) -> Result<(), String> {
    let monitor = source.current_monitor().ok().flatten().or_else(|| source.primary_monitor().ok().flatten())
        .ok_or("The display work area is unavailable.")?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let current = source.outer_position().map_err(|_| "The source window is unavailable.")?;
    // Measure the target frame on the destination monitor, in its physical pixels.
    window.set_position(area.position).map_err(|_| "The Task window could not be positioned.")?;
    let frame = frame_extent(window)?;
    let (position, size) = if beside {
        source.unmaximize().map_err(|_| "The source window could not be restored.")?;
        let minimum = if source.label() == "main" { crate::window_layout::minimum_width(source) } else { 360.0 };
        let (sizes, offset) = beside_sizes(area.size, [frame_extent(source)?, frame], minimum, scale)?;
        source.set_position(area.position).map_err(|_| "The source window could not be positioned.")?;
        source.set_size(sizes[0]).map_err(|_| "The source window could not be resized.")?;
        (PhysicalPosition::new(area.position.x.saturating_add(offset as i32), area.position.y), sizes[1])
    } else {
        fit_window(PhysicalPosition::new(current.x.saturating_add((48.0 * scale) as i32),
            current.y.saturating_add((40.0 * scale) as i32)),
            LogicalSize::new(600.0, 760.0).to_physical::<u32>(scale), frame, area.position, area.size)
    };
    window.set_size(size).map_err(|_| "The Task window could not be resized.")?;
    window.set_position(position).map_err(|_| "The Task window could not be positioned.")?;
    Ok(())
}

#[tauri::command]
pub async fn task_window_request(window: WebviewWindow, state: State<'_, TaskWindows>,
    router: State<'_, RuntimeEndpointRouter<RuntimeHostEndpoint>>, request: TaskWindowRequest) -> Result<Value, String> {
    state.context(&window)?;
    let state = state.inner().clone();
    let router = router.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match request {
        TaskWindowRequest::ReadContext {} => state.context(&window),
        TaskWindowRequest::Open { task_id, beside } => state.open(&window, task_id, beside, &router),
        TaskWindowRequest::ShowInWorkbench { task_id } => {
            state.assert_task(&window, &task_id)?;
            router.call("tasks.get", json!({"taskId":task_id,"messageLimit":1}))?;
            let main = window.app_handle().get_webview_window("main").ok_or("The workbench is unavailable.")?;
            let _ = main.unminimize();
            main.show().map_err(|_| "The workbench could not be shown.")?;
            main.emit("task-window-workbench", &task_id).map_err(|_| "The Task navigation could not be delivered.")?;
            main.set_focus().map_err(|_| "The workbench could not be focused.")?;
            Ok(Value::Null)
        }
    }).await.map_err(|_| "The Task window operation failed.".to_string())?
}

struct OperationGuard(Arc<Entry>);
impl Drop for OperationGuard { fn drop(&mut self) { self.0.operating.store(false, Ordering::Release); } }

#[tauri::command]
pub async fn task_window_chrome(window: WebviewWindow, state: State<'_, TaskWindows>,
    request: WindowChromeRequest) -> Result<Option<Value>, String> {
    let entry = state.bound(&window)?;
    entry.operating.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "Another window operation is in progress.")?;
    let _guard = OperationGuard(entry);
    let failed = |_| "The Task window operation could not be completed.".to_string();
    match request {
        WindowChromeRequest::ReadState {} => return Ok(Some(json!({"maximized":window.is_maximized().map_err(failed)?,"material":"solid"}))),
        WindowChromeRequest::Minimize {} => window.minimize().map_err(failed)?,
        WindowChromeRequest::ToggleMaximize {} => if window.is_maximized().map_err(failed)? { window.unmaximize().map_err(failed)?; } else { window.maximize().map_err(failed)?; },
        WindowChromeRequest::Close {} => window.close().map_err(failed)?,
        WindowChromeRequest::StartDragging {} => window.start_dragging().map_err(failed)?,
        WindowChromeRequest::SetTheme { theme } => window.set_theme(match theme {
            WindowChromeTheme::Light => Some(Theme::Light), WindowChromeTheme::Dark => Some(Theme::Dark), WindowChromeTheme::System => None,
        }).map_err(failed)?,
        WindowChromeRequest::SetLayoutMode { .. } => return Err("Task window layout is independent of the workbench.".into()),
    }
    Ok(None)
}

struct AttachmentGuard { state: TaskWindows, task_id: String, label: String }
impl Drop for AttachmentGuard {
    fn drop(&mut self) {
        let mut senders = self.state.0.attachment_senders.lock().unwrap_or_else(|error| error.into_inner());
        if senders.get(&self.task_id) == Some(&self.label) { senders.remove(&self.task_id); }
    }
}

pub fn attachment_parent(app: &AppHandle, task_id: &str) -> Option<WebviewWindow> {
    let label = app.state::<TaskWindows>().0.attachment_senders.lock().ok()?.get(task_id).cloned();
    label.and_then(|label| app.get_webview_window(&label)).or_else(|| app.get_webview_window("main"))
}

pub fn call_with_sender(window: &WebviewWindow, router: &RuntimeEndpointRouter<RuntimeHostEndpoint>,
    method: &str, params: Value) -> Result<Value, String> {
    let state = window.state::<TaskWindows>().inner().clone();
    let _guard = if matches!(method, "tasks.attachments.choose" | "tasks.attachments.paste") {
        let task_id = params.get("taskId").and_then(Value::as_str).ok_or("A Task identity is required.")?.to_string();
        state.assert_task(window, &task_id)?;
        let mut senders = state.0.attachment_senders.lock().map_err(|_| "Attachment dialog state is unavailable.")?;
        if senders.contains_key(&task_id) { return Err("Another attachment dialog for this Task is already open.".into()); }
        senders.insert(task_id.clone(), window.label().to_string());
        Some(AttachmentGuard { state: state.clone(), task_id, label: window.label().to_string() })
    } else { None };
    if method == "maintenance.retire" && window.label() != "main" {
        return Err("Maintenance retirement requires the workbench.".into());
    }
    let result = router.call(method, params)?;
    if method == "maintenance.retire" && result.get("retired").and_then(Value::as_bool) == Some(true) {
        window.state::<crate::ApplicationLifecycle>().begin_intentional_exit();
        window.app_handle().exit(0);
    }
    Ok(result)
}

#[tauri::command]
pub async fn task_window_control_call(window: WebviewWindow, state: State<'_, TaskWindows>,
    router: State<'_, RuntimeEndpointRouter<RuntimeHostEndpoint>>, method: String, params: Value) -> Result<Value, String> {
    let entry = state.bound(&window)?;
    let scope = task_window_policy::control_scope(&method, &params, &entry.task_id)?;
    let router = router.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if scope == ControlScope::Run {
            let run = router.call("runs.get", params.clone())?;
            if !task_window_policy::run_belongs_to_task(&run, &entry.task_id) {
                return Err("The run does not belong to this Task.".into());
            }
            if method == "runs.get" { return Ok(run); }
        }
        let mut result = call_with_sender(&window, &router, &method, params)?;
        if scope == ControlScope::RunList {
            let rows = result.as_array_mut().ok_or("The run list is invalid.")?;
            rows.retain(|run| task_window_policy::run_belongs_to_task(run, &entry.task_id));
        }
        Ok(result)
    }).await.map_err(|_| "The Task window request failed.".to_string())?
}

#[tauri::command]
pub async fn task_window_set_ui_scale(window: WebviewWindow, state: State<'_, TaskWindows>, scale: f64) -> Result<(), String> {
    state.bound(&window)?;
    if ![1.0, 1.1, 1.25, 1.5].contains(&scale) { return Err("UI scale is invalid.".into()); }
    window.set_zoom(scale).map_err(|_| "The Task window scale could not be changed.".into())
}

#[tauri::command]
pub async fn control_call(window: WebviewWindow,
    router: State<'_, RuntimeEndpointRouter<RuntimeHostEndpoint>>, method: String, params: Value) -> Result<Value, String> {
    if window.label() != "main" { return Err("Runtime control requires the workbench.".into()); }
    window.state::<TaskWindows>().context(&window)?;
    let router = router.inner().clone();
    tauri::async_runtime::spawn_blocking(move || call_with_sender(&window, &router, &method, params))
        .await.map_err(|_| "Runtime Host request failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beside_uses_two_outer_frames_and_the_logical_gap_at_125_percent() {
        let (sizes, offset) = beside_sizes(PhysicalSize::new(2560, 1600),
            [PhysicalSize::new(18, 10); 2], 360.0, 1.25).unwrap();
        assert_eq!(sizes, [PhysicalSize::new(1254, 1590), PhysicalSize::new(1255, 1590)]);
        assert_eq!(offset, 1287);
        assert_eq!(offset - (sizes[0].width + 18), 15);
        assert_eq!(offset + sizes[1].width + 18, 2560);
    }

    #[test]
    fn beside_respects_different_frames_and_both_client_minimums() {
        let frames = [PhysicalSize::new(24, 14), PhysicalSize::new(20, 12)];
        let (sizes, offset) = beside_sizes(PhysicalSize::new(3000, 1800), frames, 1040.0, 1.5).unwrap();
        assert_eq!(sizes, [PhysicalSize::new(1560, 1786), PhysicalSize::new(1378, 1788)]);
        assert_eq!(offset, 1602);
        // Client minimums alone fit, but the two actual frames do not.
        assert!(beside_sizes(PhysicalSize::new(1800, 1600), frames, 1040.0, 1.25).is_err());
        let (tight, offset) = beside_sizes(PhysicalSize::new(953, 1600),
            [PhysicalSize::new(18, 10), PhysicalSize::new(20, 10)], 360.0, 1.25).unwrap();
        assert_eq!(tight, [PhysicalSize::new(450, 1590); 2]);
        assert_eq!(offset, 483);
    }

    #[test]
    fn ordinary_open_keeps_design_content_and_clamps_the_outer_frame_on_negative_monitors() {
        let desired = LogicalSize::new(600.0, 760.0).to_physical::<u32>(1.25);
        let frame = PhysicalSize::new(18, 10);
        let (position, size) = fit_window(PhysicalPosition::new(-20, 1590), desired, frame,
            PhysicalPosition::new(-2560, 0), PhysicalSize::new(2560, 1600));
        assert_eq!(size, PhysicalSize::new(750, 950));
        assert_eq!(position, PhysicalPosition::new(-768, 640));
        let (position, size) = fit_window(PhysicalPosition::new(-20, 0), desired, frame,
            PhysicalPosition::new(-600, -800), PhysicalSize::new(600, 800));
        assert_eq!(size, PhysicalSize::new(582, 790));
        assert_eq!(position, PhysicalPosition::new(-600, -800));
    }
}
