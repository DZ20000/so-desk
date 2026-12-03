import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..", "..");

function source(...segments: string[]): string {
  return readFileSync(resolve(root, ...segments), "utf8");
}

describe("Runtime rolling status shell integration", () => {
  it("installs one router-backed service in the Tauri shell and exposes status only", () => {
    const rust = source("apps", "desktop-tauri", "src-tauri", "src", "lib.rs");

    expect(rust).toContain(
      "let runtime_rolling = RuntimeRollingService::new(runtime_router.clone());",
    );
    expect(rust).toContain("app.manage(runtime_router);");
    expect(rust).toContain("app.manage(runtime_rolling);");
    expect(rust).toContain("fn runtime_rolling_status(");
    expect(rust).toContain(
      "State<'_, RuntimeRollingService<RuntimeHostEndpoint>>",
    );
    expect(rust).toContain("runtime_rolling_status,");
    expect(rust).not.toContain("fn runtime_rolling_execute(");

    const supervisor = source(
      "apps",
      "desktop-tauri",
      "src-tauri",
      "src",
      "runtime_host_supervisor.rs",
    );
    expect(supervisor).toContain("rolling_enabled: AtomicBool");
    expect(supervisor).toContain("set_rolling_enabled(");
    expect(supervisor).toContain(
      "let enabled = self.inner.rolling_enabled.load(Ordering::SeqCst);",
    );
    expect(supervisor).toContain(
      "Signed Runtime candidate cutover is not enabled.",
    );
  });

  it("keeps workbench, Task-window and preflight calls on the same endpoint router", () => {
    const shell = source("apps", "desktop-tauri", "src-tauri", "src", "lib.rs");
    const taskWindows = source("apps", "desktop-tauri", "src-tauri", "src", "task_windows.rs");
    const registered = shell.match(/\.invoke_handler\(tauri::generate_handler!\[(?<body>[\s\S]*?)\]\)/u)?.groups?.body;
    for (const command of ["task_windows::control_call", "task_windows::task_window_control_call", "renderer_preflight_control_call"]) {
      expect(registered).toContain(command + ",");
    }
    const functionSource = (module: string, name: string): string => {
      const match = new RegExp(`^(?:pub\\s+)?(?:async\\s+)?fn ${name}\\([\\s\\S]*?^\\}`, "mu").exec(module);
      expect(match, name).not.toBeNull();
      return match![0];
    };
    const control = functionSource(taskWindows, "control_call");
    const taskControl = functionSource(taskWindows, "task_window_control_call");
    const preflight = functionSource(shell, "renderer_preflight_control_call");
    for (const [body, state, cloned] of [
      [control, "router", "router"], [taskControl, "router", "router"],
      [preflight, "runtime_router", "supervisor"],
    ] as const) {
      expect(body).toContain(state + ": State<'_, RuntimeEndpointRouter<RuntimeHostEndpoint>>");
      expect(body).toContain(`let ${cloned} = ${state}.inner().clone();`);
      expect(body).not.toContain("State<'_, RuntimeHost>");
    }
    expect(control).toContain('if window.label() != "main" { return Err(');
    expect(control).toContain("window.state::<TaskWindows>().context(&window)?;");
    expect(control).toContain("move || call_with_sender(&window, &router, &method, params)");
    expect(taskControl).toContain("let entry = state.bound(&window)?;");
    expect(taskControl).toContain("task_window_policy::control_scope(&method, &params, &entry.task_id)?");
    expect(taskControl).toContain("call_with_sender(&window, &router, &method, params)?");
    const sender = functionSource(taskWindows, "call_with_sender");
    expect(sender).toContain("router: &RuntimeEndpointRouter<RuntimeHostEndpoint>");
    expect(sender).toContain("router.call(method, params)");
    expect(preflight).toContain("renderer_updates.assert_active_preflight_window(window.label())?;");
    expect(preflight).toContain("!renderer_preflight_control_allowed(&method, &params)");
    expect(preflight).toContain("move || supervisor.call(&method, params)");
  });

  it("exposes a read-only renderer bridge and disabled Electron fallback", () => {
    const contract = source(
      "packages",
      "control-plane-contract",
      "src",
      "api.ts",
    );
    const tauriBridge = source("apps", "desktop-tauri", "src", "bridge.ts");
    const electronPreload = source("apps", "desktop", "src", "preload.ts");

    expect(contract).toContain(
      "getRuntimeRollingStatus: () => Promise<DesktopRuntimeRollingStatus>",
    );
    expect(tauriBridge).toContain(
      'invoke<DesktopRuntimeRollingStatus>("runtime_rolling_status")',
    );
    expect(electronPreload).toContain(
      "getRuntimeRollingStatus: () => Promise.resolve(disabledRuntimeRollingStatus)",
    );
    expect(electronPreload).toContain(
      "Runtime Host rolling updates are available in the Tauri shell only.",
    );
    const rollingContract = source(
      "packages",
      "control-plane-contract",
      "src",
      "runtime-rolling.ts",
    );
    expect(rollingContract).toContain("fencingTokenSha256");
    expect(rollingContract).not.toContain("readonly fencingToken:");
  });

  // Actual diagnostic rendering and explicit refresh are covered by the V2 RuntimeUpdates component test.
});
