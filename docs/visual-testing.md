# Desktop interaction and visual acceptance

The shared React renderer is checked with component/domain tests and with an isolated Windows Tauri/WebView2 application. Native acceptance drives the real built renderer through pointer, keyboard and wheel input. It uses a separate RuntimeHost, database, workspace and WebView profile; it never adopts a running installation or its saved connections.

A screenshot, a geometry report and a component test are different evidence. Record which checks actually ran, inspect the captured pages against the editable Figma catalog, and retain explicit limitations.

## Run the suite

From the repository root, first check the isolation boundaries and component behavior:

```powershell
pnpm --filter @sovereign/desktop-tauri run test:ui-isolation
pnpm exec vitest run apps/desktop/test/v2 --reporter=dot
```

Build the checkout's native executable without installing or starting it:

```powershell
pnpm --filter @sovereign/desktop-tauri run build:debug
```

Supply the resulting executable and an Edge WebDriver that matches the WebView2 runtime actually used by the isolated application. Use paths that identify this checkout's build and your verified driver:

```powershell
pnpm test:visual --executable apps/desktop-tauri/src-tauri/target/debug/sovereign-desktop-tauri.exe --driver path/to/msedgedriver.exe
```

The suite always runs two isolated scenarios: the complete core interaction flow, followed by an independent startup-failure flow. Each scenario owns its processes and temporary data. A failure produces a nonzero result; missing prerequisites are not a skipped pass.

For the full `pnpm test` chain, the same two explicit inputs can be supplied through `SCR_UI_TEST_EXECUTABLE` and `SCR_UI_TEST_DRIVER`. The suite does not search for an installed application, reuse a live profile or accept an arbitrary scenario, destination or hold option.

The lower-level runner remains available for a focused diagnostic with an explicit source scenario:

```powershell
node apps/desktop-tauri/scripts/run-ui-acceptance.mjs --executable path/to/checkout.exe --driver path/to/msedgedriver.exe --scenario apps/desktop-tauri/scripts/ui-acceptance-core.mjs
```

A focused run is not a complete suite result. CI source checks and `verify:push` do not imply that native UI acceptance ran.

## Interaction requirements

The core scenario follows actual controls and verifies their consequences:

- An Overview task row opens the exact task through pointer input and keyboard activation. Task filters, selection and draft state remain usable across navigation.
- A user message is persisted through the real desktop API, appears in the MCP operator inbox, and changes to acknowledged only after an explicit agent acknowledgement. A deterministic fixture then writes an agent message through MCP. The report identifies this as transport verification, not a natural-language model reply.
- A lost response after a real committed send leaves the draft and uncertain state intact. Normal Send cannot silently duplicate that message. Refresh and navigation do not replay the operation. Preserve the complete, untruncated synthetic history before sending, including the task-creation system message, and verify that it contains no user message or target content. Subsequent observations must retain that baseline's message identities, sequences, roles, content and creation information, with exactly one added target user record after commit. Delivery/read observations may advance; the committed identity and content remain unchanged, send calls and commits both stay at one, and explicit checking leaves its acknowledgement null. Save the complete baseline and final message evidence inside the owned run.
- Gemini configuration uses the actual drawer, protected-value keep/replace/forget actions, import review, Save, Cancel and Escape. Save is verified separately from starting a listener. Secrets are not written into public reports.
- Settings groups, approvals/audit and all five developer pages mount meaningful content. Relevant consequential operations are covered by their feature tests; opening or translating a page does not execute work.
- Window controls use the existing native transport. The test records native bounds for maximize/restore and attempts a real pointer drag; an unverified drag remains explicitly unverified.
- A final, harmless approval fixture inspects the real pending window and its default focus. It never grants permission. Only the fixture's own runtime is stopped, and the test verifies that its pending request/window disappears before cleanup.

The startup-failure scenario blocks the actual built lazy application dependency and verifies the independent recovery surface, existing Close action and negative native readiness notification. It does not replace the native invoke API or change the renderer trust registry.

## Window, language and theme matrix

The requested dimensions below are **Tauri logical client dimensions**: the native window's content area, before WebView zoom. Tauri configuration and layout size APIs use this inner-size contract. Keep the requested sizes unchanged at every UI scale; record the CSS viewport, native geometry, window DPI and saved UI scale separately.

| Surface | Contexts |
| --- | --- |
| Workbench conversation and Overview first screen | English and Chinese × light and dark × 1040 × 680 and 1360 × 860 |
| Companion | 480 × 720 and minimum 360 × 560, with English/Chinese and light/dark represented |
| High scale | Chinese dark, 1040 × 680 logical client area, saved UI scale 150% |
| Other pages | All Settings groups, pending/audit tabs, five developer pages, Task Browser and All Runs in every Workbench language/theme/width combination |

The first screen must show connection state and active work. Conversation flow plus its composer must retain at least 75% of the usable route height. The composer stays reachable when changing modes or opening a conversation inspector.

The layout check rejects horizontal overflow, empty route content and visible native select/details controls. Accessibility-only hidden inputs used by a custom control are allowed. The scrollbar check uses actual wheel and hover input and verifies the six-pixel custom scrollbar.

For reduced motion, read the unique real Switch `INPUT` and its `checked` property in the active Appearance view. When a change is required, resolve its unique associated visible `LABEL` and use W3C pointer input on that label. Read the input's actual `checked` value again, save through the real Save control, and verify both the persisted preference and `dirty=false`. A visually hidden input remains the state source; its associated visible label is the pointer target.

For the reduced-motion drawer check, retain the raw computed transition and animation durations, delays, properties/names, iteration counts and play state, together with parsed timing values. Save `reduced-motion-observation.json` before evaluating the assertion. Every duration must parse to a finite, non-negative value at most 0.01 ms: motion tokens can resolve to 0 ms, while the frozen `foundation.css` rule uses a 0.01 ms completion floor. A strict-zero duration requirement would contradict that contract. Delays and the other raw values remain available for diagnosis.

At high scale the sidebar may collapse automatically. Its effective rail state and automatic reason must be visible without overwriting the saved manual preference.

### Selected tabs and real panel content

Within each active Settings or Approvals tab group, exactly one tab is selected and its `aria-controls` identifies the panel whose `aria-labelledby` points back to that tab. Verify the selected panel's actual computed display, ancestor visibility/opacity and nonzero layout rectangles. Every other panel may remain mounted to preserve state, but must have `display: none`, no client rectangles and zero layout dimensions. An `inert` attribute alone does not hide a panel or prove that it stopped drawing.

Read the selected panel's own content after the real tab input: Appearance controls, the Security permission group, the Diagnostics refresh control, or the appropriate Pending/Audit records or genuine empty state. A selected tab label, a generic page heading or content belonging to another mounted panel is insufficient evidence.

### Plan step reachability

Identify the opened Plan by its actual conversation task ID and the reported steps' count, order, title and status. If the inspector body overflows, use real W3C wheel input on that body to bring the final step into view. Require the step's full box and the title/status text Range rectangles to fit inside the actual scroll viewport; text-line centre hit tests must belong to that step. Retain fractional geometry and avoid decorative corner hit requirements. Without overflow, verify the same visible content without wheel input.

Record the original scroll position, wheel action and resulting readback, then restore the original position with real wheel input and settled verification, including overshoot at zero or the end. Retain failure and restoration evidence. The composer, Send and status remain reachable while the Plan is open; the existing pointer/Escape dismissal, trigger-focus restoration, draft and caret checks remain required.

### Sidebar row geometry

Retain raw CSS rectangles for the sidebar, list, row wrapper, button, title and age, together with client/scroll dimensions, relevant computed styles and the age text's Range rectangles. The measurement includes retained rows before interaction filtering; an inert or offscreen row must not silently disappear from the evidence. Store geometry and row indexes without copying task titles or timestamps.

Each row must fit horizontally inside the list and sidebar. A present age must occupy one text line, remain fully inside its row, fit horizontally inside the list/sidebar and remain unclipped within its own content area. Vertical list scrolling is allowed; the whole list does not have to fit in the viewport. Companion mode and a rail without task rows are explicitly not applicable, while missing or malformed Workbench sidebar structure is a failed measurement.

Comparison uses the documented 1/64 CSS pixel resolution while retaining the original fractional values. For a box without a scrollbar, client bounds use the fractional border box minus its CSS borders; a real scrollbar uses the corresponding client metrics. Do not replace the raw evidence with whole-pixel rounding or change the native client size to hide an overflow.

### Settings footer and final controls

Keep the existing page bottom padding: 24 CSS pixels in Workbench and 16 in Companion. The footer's opaque background extends through that same padding without adding a second section-end gap. The footer check runs on the overflowing Workbench Appearance page. At both the scroll top and the real scroll end, record the bottom strip's geometry, background opacity and nine-point hit ownership; the strip must remain closed by the footer background.

Reach the end with actual wheel input. The last visible SettingRow's complete outer box, main content and control must fit above the footer. Test nine points in the main content and nine in the control; retain decorative row-edge probes as diagnostics. The final Disclosure button must fit completely above the footer. Its nine reachability samples use the visible text content box and must hit the button or its descendants; retain raw rounded-corner samples only as diagnostics. Toggle it through real pointer input and return to its original expanded state without changing any setting value. Restore the original scroll position through real wheel input, using an overshoot when restoring zero and checking settled readback. Preserve both the primary failure and any scroll-restoration failure state; claim restoration only when its state was observed.

### Relative clocks and displayed task time

Shared relative clocks keep a stable subscription across unrelated renders. When a stopped clock gains a subscriber again, its first snapshot uses the current time. Past activity must not acquire future wording because the display clock stopped advancing; a genuine future timestamp must not be clamped into a past label.

On the Workbench Task Browser, read only visible TaskRow `time[datetime]` elements. Record renderer `Date.now()`, the absolute datetime, its activity/heartbeat kind and the displayed English or Chinese text. A timestamp more than five seconds in the past must not display future wording. Missing time samples are not a passed measurement; other pages and Companion mode are explicitly outside this check.

Compare those rows with one real `tasks.snapshot` read, retaining their actual `lastActivityAt` and `agent.lastHeartbeatAt`. The snapshot follows the DOM read and is not atomic with it: a heartbeat can advance between the observations. Preserve both timestamps and their equality result rather than treating every difference as an error or replacing the rendered timestamp with the newer value.

## Native geometry and setup

Tauri's [window API](https://docs.rs/tauri/latest/tauri/window/struct.Window.html) defines inner size as the client area. Verify each requested logical width and height against the same owned HWND's actual physical client pixels:

```text
physicalClientBounds.width  = round(requested.width  * dpi / 96)
physicalClientBounds.height = round(requested.height * dpi / 96)
```

Here, `dpi` comes from `GetDpiForWindow`, and `physicalClientBounds` comes from `GetClientRect` in a temporary per-monitor-aware-v2 probe thread. For example, a 1360 × 860 logical client area at 120 DPI requires exactly 1700 × 1075 physical client pixels. There is no ±1 size allowance and no enlargement to compensate for WebView zoom.

Retain the following observations independently:

| Observation | Evidence and interpretation |
| --- | --- |
| Native client area | `physicalClientBounds`, `clientUnit` and window `dpi`; this is the matrix size predicate. Client coordinates start at (0, 0). |
| Win32 physical window rectangle | `physicalBounds` and `physicalUnit`; this may include invisible resize borders outside the client area. |
| Original caller-coordinate rectangle | `bounds` and `unit`; preserve the raw readback rather than assuming these coordinates are physical pixels. |
| DWM extended frame | `extendedFrameBounds`, its unit, status and HRESULT; these describe the visible frame in physical screen coordinates. An unavailable result remains unavailable. |
| WebView DOM viewport | Read-only CSS inner/outer dimensions, DPR, visual viewport dimensions/scale and the saved UI scale preference; keep these separate from native window DPI and client pixels. Require valid positive inner dimensions and DPR. |

Microsoft documents the distinction between [client coordinates](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getclientrect), the DPI-virtualized [window rectangle and DWM visible frame](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowrect). The same window can legitimately have different client, outer-frame, DWM and WebView rectangles.

Acceptance does not request W3C `GET /window/rect` or `POST /window/rect` from the embedded WebView2 session. Owned Win32 per-monitor-v2 client geometry remains the authority for requested size and Workbench/Companion client-size restoration, with the existing process, HWND, DPI, unit and window-state checks. Record the real DOM viewport separately before and after transitions; it cannot substitute for native geometry.

If `inspectLayout` rejects native window state after a successful Win32 read, preserve that same `nativeWindow` record in the failure evidence, including visibility, minimized/maximized state, HWND, DPI, units and rectangles. An unavailable read remains an explicit probe failure. A previous successful read or DOM visibility observation cannot establish the native state at the failed check.

Attached diagnostics have observed a WebView-only resize after `POST /window/rect` and repeated connection resets while requesting `GET /window/rect`. These observations do not establish a confirmed compatibility defect or prove that removing the request resolves every transport failure. Start a fresh isolated instance after a diagnostic that changed WebDriver geometry. Actual input, exact native dimensions, size tolerance and the 15-second command deadline remain unchanged.

The setup helper rechecks the exact PID, creation time, executable and HWND ownership. Resize rejects minimized or maximized windows, uses the current physical non-client offset, and changes only width and height through `SetWindowPos` with `NOMOVE | NOZORDER | NOACTIVATE | NOOWNERZORDER`. It requires exact client dimensions and unchanged position and visibility afterwards. A separate setup operation can restore an already visible, minimized owned window with `SW_SHOWNOACTIVATE`; it must observe the resulting native state. Both operations restore the probe thread's DPI context.

These are acceptance setup operations. Maximize, minimize, Restore and Close controls still require actual input through the product controls and their own native state or exit evidence. The setup restore is not a Restore-button result. Drag is verified only by its own pointer interaction and observed native position change; a setup resize or restore cannot satisfy that check.

## Frame observations and stationary state changes

The core scenario installs a read-only `requestAnimationFrame` observer after startup readiness and before the first preference changes. It follows the existing real input sequence and stops after uncertain-send verification, before window-control tests can minimize the application. It reads computed styles and layout rectangles directly, independently of the interaction helper's `inert` filter, and leaves application APIs, DOM content, styles and settings unchanged. Stopping cancels its frame callback, removes its read-only input listeners and deletes its owned in-memory observer.

Record actual sample counts, frame intervals and gaps, document visibility, route/mode/theme/language/DPR changes, content/loading anchors, horizontal overflow and the longest consecutive blank-candidate sample sequence. Pending, disabled, status and alert observations are counts of real samples. A fast synchronous action can finish without a sampled busy frame; report that count honestly rather than adding an artificial delay.

The primary stability evidence concerns semantic status and list changes: anonymous task-ID order, recorded task state, Agent glyphs, loading/content transitions and known connection states. Record change frequency, dwell times and returns such as A → B → A. Exclude relative ages, changing clock text, task titles, message bodies and input values from those signatures. Keep interactive changes separate from the stationary observation window.

For the controlled stationary window, create two same-project tasks through real MCP before the ordinary live-task activity. Both start online/running with no operator or Agent message activity beyond creation. Retain each task's actual post-creation `lastActivityAt` as its business-recency baseline; creation is real activity and does not require a null timestamp. Read the actual saved refresh interval and observe for **four configured intervals plus one second**, alternating real A/B/A/B heartbeats without changing their business fields. Maintain the existing 45-second online boundary and record actual heartbeat gaps and online state. The report must demonstrate at least three configured intervals of visible sampling with no input; elapsed configured periods do not establish how many queries actually completed. Preserve `actualQueryCompletionsMeasured: false`.

Pure renewal must advance the real heartbeat/lease while preserving that captured task baseline and project business recency. A pure acknowledgement changes only receipt/presence bookkeeping; a changed business field or a new user/Agent message advances business recency. With unchanged business state, the controlled pair keeps its relative order, a loaded list does not return to its loading placeholder, and connection-state returns are examined separately from genuine underlying changes. Retain both the heartbeat response comparisons and the DOM sequence; do not accept a heartbeat-only reorder because it is an expected reproduction of the defect. Runtime identity/session and task-data comparisons taken at the window boundaries are explicitly boundary observations, not proof that backend data was unchanged between them.

Persist the stationary report before checking its result. Complete the two dedicated tasks through the existing `tasks.update` terminal-state operation after the window, and verify the returned identities and statuses. Full frame observations remain separate from this strict controlled-fixture check. They describe DOM state sampled in the real WebView, not OS composited pixels: preserve `nativePixelFlickerVerified: false`. Static screenshots, a reduced-motion preference and a gap-free DOM trace cannot independently prove that the native window never flashed.

## Screenshots and Mica

WebDriver screenshots capture the WebView image. With the Mica base layer enabled, the PNG can retain fully transparent pixels in the title band and sidebar while content panels remain opaque. The DWM backdrop is not composited into those transparent pixels. A viewer using a black background can therefore make a light-theme capture look like black text on black; RGBA (0, 0, 0, 0) is transparent, not an opaque black product background.

Inspect the PNG alpha channel when assessing this case. Supplement WebDriver page evidence with a native composited capture targeted to the same verified PID and HWND, recording its theme, mode, DPI and capture source. Use that capture to assess the actual title-band/sidebar background and text contrast. Do not infer successful or failed native backdrop composition from a transparent WebDriver image alone.

The native material readback records that Mica was requested; it does not prove the final OS composition. Static captures and the material request do not establish activation-dependent or wallpaper-driven Mica effects, and the acceptance report must not claim those effects without separate observed evidence.

## Ownership, output and cleanup

Every native run allocates a unique directory below `apps/desktop-tauri/artifacts/tauri-ui-<run-id>/`. A marker, canonical paths and process identity prove ownership before launch, attachment or cleanup. Profiles must be fresh, contained and free of reparse-point escapes. The fixture disables adoption of the normal single-instance, guardian and pairing state.

The runner verifies the executable path/hash, native readiness, WebView process ownership, debugger address and RuntimeHost child identity before attaching the driver. After obtaining the owned process proof, it reads the supplied driver's PE `FileVersion` and compares it with that proof's actual `runtimeVersion`. Both must be valid four-part versions, and the first three parts must match, as required by [Microsoft's WebDriver version guidance](https://learn.microsoft.com/en-us/microsoft-edge/webdriver/#download-microsoft-edge-webdriver). Save both versions and the compatibility result in `driver-compatibility.json` before attachment; reject a mismatch before starting WebDriver or issuing W3C input. Successful results retain the same `driverCompatibility` record. The runtime version comes from the verified application's WebView process, not from the newest installed directory.

Shutdown addresses only processes started by that invocation. If exit or ownership cannot be proved, the runner fails and retains the directory for inspection; it never kills processes by name or deletes an uncertain live profile.

The core scenario persists its initial owned process proof before its first page command, whether the run later succeeds or fails. Every WebDriver command uses a new connection to the owned loopback driver, with no socket reuse, no automatic retry and the existing 15-second command deadline.

On the first transport failure, persist the failed operation's sanitized diagnostic before a bounded, read-only native-window observation and an independent driver `/status` request. The diagnostic observer has a separate 15-second bound; it neither extends nor replays the failed command. The original command failure remains the result even if a probe is unavailable or also fails. Retain only the approved operation, timing, status, error-category and process-lifecycle fields; omit request bodies, scripts, connection addresses and raw private error payloads.

After verified exit, runtime/profile storage is removed. Screenshots and result metadata remain for review. Once reviewed and the result has been recorded, remove those specific owned evidence directories and temporary reference exports. Do not remove a different run or a user's profile by a broad wildcard.

Public evidence may contain commit IDs, generic fixture names, aggregate check results and relative paths. Private machine paths, account bindings, credentials, live task text and local audit logs must stay out of source and release assets.

## Limits to report

The transport fixture cannot wake an idle external model. Persisted, awaiting acknowledgement, acknowledged and an actual agent reply are distinct states.

Unicode keyboard input and synthetic composition events do not prove a real Windows Chinese IME session. Record real IME testing separately. Similarly, the isolated manager deliberately has no trusted signing keys: signed-slot/preflight native coverage requires its separate trust/recovery tests and must not be claimed from a built-in-renderer UI run.

Native UI acceptance, source tests, packaged smoke, clean archive verification and an installed-product test remain separate release evidence.
