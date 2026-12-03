use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WindowLayoutMode {
    Full,
    Simple,
}

#[derive(Clone, Copy)]
struct Placement {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
}
struct LayoutMemory {
    mode: WindowLayoutMode,
    full: Option<Placement>,
}
pub struct WindowLayout {
    memory: Mutex<LayoutMemory>,
    switching: AtomicBool,
}

fn placement(window: &WebviewWindow) -> tauri::Result<Placement> {
    Ok(Placement {
        position: window.outer_position()?,
        size: window.inner_size()?,
        maximized: window.is_maximized()?,
    })
}

pub fn install(window: &WebviewWindow) {
    let initial = placement(window).ok();
    window.app_handle().manage(WindowLayout {
        memory: Mutex::new(LayoutMemory {
            mode: WindowLayoutMode::Full,
            full: initial,
        }),
        switching: AtomicBool::new(false),
    });
    let observed = window.clone();
    window.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            return;
        }
        let state = observed.state::<WindowLayout>();
        if state.switching.load(Ordering::Acquire) || observed.is_minimized().unwrap_or(true) {
            return;
        }
        let Ok(current) = placement(&observed) else {
            return;
        };
        if current.maximized {
            return;
        }
        if let Ok(mut memory) = state.memory.try_lock() {
            if memory.mode == WindowLayoutMode::Full {
                memory.full = Some(current);
            }
        };
    });
}

struct SwitchGuard<'a>(&'a AtomicBool);
impl Drop for SwitchGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn compact_placement(
    previous: Placement,
    origin: PhysicalPosition<i32>,
    available: PhysicalSize<u32>,
    scale: f64,
) -> (Placement, PhysicalSize<u32>) {
    let desired = LogicalSize::new(480.0, 720.0).to_physical::<u32>(scale);
    let minimum = LogicalSize::new(360.0, 560.0).to_physical::<u32>(scale);
    let size = PhysicalSize::new(
        desired.width.min(available.width),
        desired.height.min(available.height),
    );
    let clamp = |value: i32, start: i32, extent: u32, length: u32| {
        let end = i64::from(start) + i64::from(extent.saturating_sub(length));
        i64::from(value).clamp(i64::from(start), end) as i32
    };
    (
        Placement {
            position: PhysicalPosition::new(
                clamp(previous.position.x, origin.x, available.width, size.width),
                clamp(previous.position.y, origin.y, available.height, size.height),
            ),
            size,
            maximized: false,
        },
        PhysicalSize::new(
            minimum.width.min(available.width),
            minimum.height.min(available.height),
        ),
    )
}

pub fn minimum_width(window: &WebviewWindow) -> f64 {
    let state = window.state::<WindowLayout>();
    let mode = state.memory.lock().map(|memory| memory.mode).unwrap_or(WindowLayoutMode::Full);
    match mode { WindowLayoutMode::Full => 1040.0, WindowLayoutMode::Simple => 360.0 }
}

pub fn set_layout(window: &WebviewWindow, next: WindowLayoutMode) -> Result<(), String> {
    let state = window.state::<WindowLayout>();
    state
        .switching
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "Another window layout operation is in progress.".to_string())?;
    let _guard = SwitchGuard(&state.switching);
    let (previous_mode, saved_full) = {
        let memory = state
            .memory
            .lock()
            .map_err(|_| "Window layout state is unavailable.".to_string())?;
        (memory.mode, memory.full)
    };
    if next == previous_mode {
        return Ok(());
    }
    let previous = placement(window).map_err(|_| "Window placement is unavailable.".to_string())?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "The window work area is unavailable.".to_string())?;
    let area = monitor.work_area();
    if area.size.width == 0 || area.size.height == 0 {
        return Err("The window work area is unavailable.".into());
    }
    let (compact, compact_minimum) =
        compact_placement(previous, area.position, area.size, monitor.scale_factor());
    let mut full = saved_full.unwrap_or(previous);
    if next == WindowLayoutMode::Simple {
        if !previous.maximized {
            full = previous;
        }
        full.maximized = previous.maximized;
    }
    // Do not hold the memory lock across UI-thread calls or their resize callbacks.
    let result = (|| -> tauri::Result<()> {
        if previous.maximized {
            window.unmaximize()?;
        }
        match next {
            WindowLayoutMode::Simple => {
                window.set_min_size(Some(compact_minimum))?;
                window.set_size(compact.size)?;
                window.set_position(compact.position)?;
            }
            WindowLayoutMode::Full => {
                window.set_min_size(Some(LogicalSize::new(1040.0, 680.0)))?;
                window.set_size(full.size)?;
                window.set_position(full.position)?;
                if full.maximized {
                    window.maximize()?;
                }
            }
        }
        Ok(())
    })();
    if result.is_err() {
        if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }
        if previous_mode == WindowLayoutMode::Simple {
            let _ = window.set_min_size(Some(compact_minimum));
        } else {
            let _ = window.set_min_size(Some(LogicalSize::new(1040.0, 680.0)));
        }
        let _ = window.set_size(previous.size);
        let _ = window.set_position(previous.position);
        if previous.maximized {
            let _ = window.maximize();
        }
        return Err("The window layout could not be changed.".into());
    }
    let mut memory = state
        .memory
        .lock()
        .map_err(|_| "Window layout state is unavailable.".to_string())?;
    memory.mode = next;
    memory.full = Some(full);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_size_uses_logical_design_dimensions_and_monitor_work_area() {
        let previous = Placement {
            position: PhysicalPosition::new(1800, 1000),
            size: PhysicalSize::new(1360, 860),
            maximized: false,
        };
        let (normal, minimum) = compact_placement(
            previous,
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(1920, 1080),
            1.0,
        );
        assert_eq!(normal.size, PhysicalSize::new(480, 720));
        assert_eq!(normal.position, PhysicalPosition::new(1440, 360));
        assert_eq!(minimum, PhysicalSize::new(360, 560));
        let (small, minimum) = compact_placement(
            previous,
            PhysicalPosition::new(-400, 0),
            PhysicalSize::new(400, 500),
            1.5,
        );
        assert_eq!(small.size, PhysicalSize::new(400, 500));
        assert_eq!(small.position, PhysicalPosition::new(-400, 0));
        assert_eq!(minimum, PhysicalSize::new(400, 500));
    }
}
