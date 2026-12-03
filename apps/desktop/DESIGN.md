# Desktop interface design

## Design source and purpose

The maintained Figma design is the editable design source. This document records its implementation constraints without embedding account-specific file identifiers or local review artifacts. Keep the design and implementation in sync before shipping a visual change.

The editable catalog contains the desktop neutral review, attachment draft/receipt and boundary reviews, readiness/accessibility states, conversation reading review, stable task/sidebar review, and the native spec titled “v0.1.8 会话与本地引用契约”. Exact private node links are recorded in the working conversation and that spec. Public documentation retains these surface names and constraints without publishing account-bound file keys.

The main job of the desktop interface is to let an operator find a running task, send a message to its Agent, and distinguish a saved message from an explicit Agent acknowledgement. Connections, approvals, configuration, audit and developer tools support that job while retaining their existing capabilities.

## Application structure

The workbench (internal `full` mode) has a 44 CSS pixel integrated title bar and one sidebar containing four primary routes: Overview & Connections, Tasks, Approvals & Audit, and Settings. The sidebar shows up to five active tasks and one attention-count entry without repeating the home view's full groups. Active conversations are available from every route. Five developer tools remain in a collapsible group. The sidebar is normally 248 CSS pixels and temporarily becomes a 56 pixel icon rail below 860 pixels of available layout width; automatic collapse must not change the operator's preference.

The task browser and selected conversation are separate routes. Returning to the browser restores its filters and position. Opening a task from any entry selects that exact task without changing the execution workspace.

Conversation content uses a centred reading column up to 720 pixels wide. A single 28 pixel status line sits above a composer with a minimum height of 92 pixels. Plan, Runs, Coordination and Details appear in a 360 pixel inspector that overlays only the message area. Opening it must not move or resize the reading column or composer. The companion plan sheet uses the same resolved step list, has its own scroll container and stays inside the available message area.

The companion window (internal `simple` mode) is compact: task list, conversation, and a clear Back action. It shares the same drafts, message semantics and composer. Advanced inspection opens the workbench; returning preserves the selected task and draft. Native workbench/companion dimensions and bounds restoration use the existing window chrome contract.

Overview places current work and connection status together in the first screen. Its narrow layout begins with a compact connection summary, followed by approvals, current tasks and operator attention. Older unfinished work is available under Continue later; recent unfinished work stays visible even when its Agent is offline.

## Task activity and ordering

Keep recorded workflow status separate from presence and from presentation groups. Unfinished queued, planning or running tasks belong to In progress when they have real business activity within 24 hours or an online assigned Agent. Older unfinished work belongs to Continue later. Waiting-for-user, blocked, failed and follow-up attention remain explicit Needs action states. Completed and cancelled records retain their state. Online queued/planning labels must use their recorded status. Business inactivity beyond seven days is labelled explicitly; a heartbeat is not a substitute for business activity. Task browsing defaults to the previous 72 hours, with explicit All and Collapsed views. Project headings use short names rather than complete local paths.

The currently selected task has a stable Current conversation anchor and is not removed or replaced merely because a group, heartbeat or filter changes. Task organization is local collapse/restore: it does not complete, cancel, merge, unassign, delete or acknowledge a task. All tasks and Collapsed filters provide a restoration path. Preserve the existing activity, unread and deterministic ordering within the applicable groups.

A heartbeat that only renews the Agent session preserves the task and project business update times used by those rules. Repeating identical status, current-step, progress or Agent-name values has the same renewal semantics. The real heartbeat timestamp and session lease still advance, presence remains current, and subscribers still receive the change notification.

Real messages and activity retain their recorded activity times. An actual workflow-status change, current-step or progress change, or advancing explicit acknowledgement continues to update task and project business recency and remains visible through the existing ordering rules. Repeating an already acknowledged or already-clamped acknowledgement watermark does not create new business recency. Preserve this distinction at the data source so periodic lease renewal does not cause otherwise stable task or project lists to alternate.

Relative-time labels use a shared clock whose subscription stays stable through unrelated renders. A clock that resumes after its last subscriber left must immediately read the current time. Keep activity and heartbeat timestamps truthful: stale display time must not make past events look future, and genuine future values must not be converted into past wording.

## Visual system

Use semantic tokens throughout, with layered component CSS rather than accumulated patch files. The palette is neutral graphite: light window base #F3F3F4 and content #FFFFFF; dark base #1A1A1C and content #212124. Primary text is #1B1B1D / #ECECEF and secondary text #5E5E66 / #A9A9B2. Primary actions use the ink/on-ink pair, reversing contrast in dark mode. Blue is reserved for focus and selection. Progress and unread indicators use neutral foreground tokens. Routine success, warnings and errors use neutral semantic aliases, distinct icons and explicit text rather than red/green status colors or pulsing dots.

Use flat setting rows, small group headings and subtle 1 pixel dividers. Avoid nested decorative cards. Explanations belong to their control as secondary text, a labelled information popover, or a disclosure. Remove decorative risk bars; keep explicit risk labels, consequences, a safe default focus and separate decision buttons.

The product font stack starts with Segoe UI Variable Text and Segoe UI, followed by suitable Chinese and system fallbacks. Use Cascadia Mono or platform monospace for code. Figma uses Inter and Noto Sans SC as available approximations. Typography uses weights 400/600: caption 12/16, small 13/18 (Chinese 13/20), body 14/20, reading 14/22 (Chinese 14/24), title 16/22, and approval display 18/26. Navigation, status and drawer headings stay on one line with appropriate truncation and full accessible names.

Use the pinned official Fluent System Icons 16 Regular subset with its licence; retain the existing Python asset. Do not replace icons with emoji or hand-drawn approximations. Connection rows have one primary action and compact secondary actions or a More menu.

All scroll containers use a 6 pixel WebKit CSS scrollbar, transparent at rest and visible on hover or focus, with a stable gutter. Expanding developer tools and crossing a scroll threshold must preserve the sidebar width and the adjacent content column's origin; navigation scrolling stays inside its allocated region. Native Fluent overlay scrollbars must not override this. Visible selects and disclosures use the shared accessible components. Hidden native elements used by accessibility libraries are permitted.

Settings retains the shell's 24 CSS pixel bottom padding in the workbench and 16 in the companion. Its sticky footer extends the same opaque background through that space at both the scroll top and end, without an additional section-end gap. The last setting's label and control and the final Disclosure remain fully visible and operable above the footer. Verify reachability with real wheel and pointer input, returning the Disclosure and scroll position to their observed original states without changing settings.

Motion durations are 80, 120, 180 and 240 milliseconds, using cubic-bezier(.2,0,0,1). Motion is interruptible and never delays input or focus. Reduced motion limits animation and transition durations to 0.01 milliseconds. Status glyphs and loading skeletons remain steady, not pulsing. Mica is a native enhancement with a solid token fallback; content remains opaque.

## Message truth and recovery

A successful send proves that a user message was saved to its task. Its receipt remains Saved / Waiting for Agent acknowledgement until a real acknowledgedAt value exists. Reading an inbox or receiving it alongside a tool result does not itself acknowledge a message. Agent messages have their own author and time; do not imply a reply relationship unsupported by the protocol.

User messages align right in a subtle bubble, at most 85 percent of the reading column. Pending messages use a dashed border and explicit receipt; acknowledged messages use a solid border and confirmation mark. Agent messages align left without decorative bubbles. New-message markers are local reading state, distinct from Agent acknowledgement. Anchor a marker to a stable message identity so prepending earlier history cannot move it to a different message.

Task summaries show each status once. Progress appears once in the secondary line; when a saved-message summary replaces that line, an otherwise unique live-task progress value remains visible. A row uses a short saved-message label and one acknowledgement count, while each message keeps its own full receipt.

The composer status line contains task context and verified Agent presence. Omit presence when it is unavailable, and do not duplicate the message receipt there. A pending-message action must locate a real pending message, including one outside the initial message window. Search older history only after an explicit action, keep requests bounded, and show loading, retry or no-match feedback instead of a clickable no-op. Reading and locating a message never acknowledge it.

A pending user message takes precedence over a stale waiting-for-user label. Completed/cancelled record states remain unchanged. Presence, last activity and last heartbeat use their actual fields; never invent an offline timestamp, typing state or wake-up capability.

For an uncertain send result, retain an editable draft, prevent automatic retry or clearing, and provide an explicit recovery path. A similar message in history is only a candidate. Explicit resending must explain possible duplication; uncertainty must not permanently trap the draft.

## Conversation reading and local references

Agent text keeps paragraphs, headings, lists and quoted content visually distinct. Inline code uses the monospace font. Fenced code uses an independent block with a literal-copy control and confined horizontal scrolling. Long paths, addresses and prose wrap inside the reading column instead of widening the window. A recognizable safe link exposes its label/address and an explicit copy action. Raw HTML and remote media remain inert; local paths are text or file reference items. Operator and system text retains its literal content.

The composer displays recognizable file reference items above the text input. Each item has a filename, source description and removal action. Attachment-only drafts are valid; the note is optional. The reference area is bounded and scrollable so narrow windows and 150 percent scale leave the input and send controls usable. A preparation operation blocks sending and remains attached to the task that started it, even after navigation.

Choosing or copying an existing file preserves its original path and does not copy the file body. Clipboard image pixels have no original file path: the native flow explains this and asks the operator to save a new PNG. Cancelling the save leaves the draft unchanged. The image flow is bounded to 6 MiB, 8192 pixels per side and 16,777,216 pixels total; it must not silently compress or truncate. Removing a reference never deletes the original file or a deliberately saved screenshot.

A reference records an opaque identity, task identity, name/display path, source, workspace or single-file scope, media type and preparation-time file metadata. Display paths are not authority. Files outside the workspace require an explicit single-file grant for the selected task and principal; the grant never covers a parent directory. A prepared draft reference does not authorize remote content access until it is saved in that task's message.

Availability is checked separately from the immutable reference snapshot. Missing, changed and denied references show explicit feedback. When the original location cannot be found, say it may have moved or been deleted; do not invent which event occurred. Selecting a changed file creates a new reference identity. Sent references and message receipts remain historical records. Inspecting a reference does not read its body, deliver an image or acknowledge the message.

Attachment sends require the `scr.task-attachments/v1` handshake and the separate attachment-send method. The current limit is eight references per message. Unsupported or unconfirmed capability blocks the whole attached message and preserves the draft; it must never silently send only the text. The user can explicitly remove references to use the original text-only send path.

Each attached send freezes its normalized text, ordered reference identities, original draft revision and a fresh request identity. Saving, SQLite persistence, history, MCP delivery and replay checks carry the same attachment identity. Identical text with different references is a different payload. A repeated request identity with different text or references is rejected; the durable replay record survives ordinary message retention.

The single task message domain owns drafts, preparation and send locks. Drafts are currently held in memory across routes and desktop modes; they are not restored across a process restart. An uncertain attempt remains immutable while its draft can be edited. Any text or reference edit invalidates the prior review, and explicit resending still requires renewed review and acceptance of possible duplication. No operation automatically resends after remount, refresh, connection recovery or inspection.

## Interaction and lifecycle

Every visible entry has a real action, feedback and keyboard support. Task and approval entries resolve exact identifiers. Focus is visible and returns after menus, dialogs and drawers close. Consequential selections require an explicit Apply or Switch action. Route changes, disclosures, refreshes and lazy mounting retain drafts, editors, selection, scroll position and operation locks.

Local IPC queries run independently of browser internet status. Mutations are never automatically retried, queued offline or replayed on mount. Stale asynchronous responses cannot overwrite a newer task, workspace or form. Protected values are never revealed or logged; preserve explicit keep, replace and clear intent.

The framework-independent bootstrap shows loading or a visible failure with the existing bounded Close action. Application readiness follows real mount and handoff restoration. Preserve the existing candidate rollback, CSP and narrow IPC permissions. Accessible libraries and editors must use the actual per-document nonce, never a fixed replacement.

## Verification and completion

Verify real interaction in an isolated desktop instance: Overview-to-task navigation, one send creating one message, explicit inbox and ordinary-tool delivery paths, explicit acknowledgement, Agent message display, Gemini save/cancel/protected-value handling, and approval-window targeting. Record actual acknowledgement latency.

Cover English/Chinese, light/dark and native window client sizes 1040×680 / 1360×860, plus representative companion 480×720 / 360×560 and 150 percent UI scale cases. These dimensions use Tauri's logical client-area units. Verify exact physical client pixels against the owning window's DPI; report the Win32 outer frame, DWM visible frame, WebDriver rectangle and WebView viewport separately. Fractional-DPI enclosure and invisible resize borders must not be mistaken for layout size or compensated by enlarging for UI zoom. Design canvas estimates are not native measurements. Exercise title-bar controls, focus, scrolling and reduced motion. Distinguish simulated composition-event tests from a real Windows IME test.

For the local-reference workstream, also exercise actual Windows copied-file data and screenshot pixels, native save cancellation, exact external-file authorization, a moved/deleted or changed file, attachment-only sending, same-text/different-reference delivery, an uncertain committed send, owner changes, retained request identities, and a native MCP image result. Check the full workbench and narrow companion in both languages and themes, including 150 percent scale. The complete `core` and `startup-failure` suites remain release requirements; focused tests, diagnostics and Figma screenshots are not substitutes. The current source implementation is awaiting that complete native acceptance.

A migration is complete only when every page retains its capabilities and the temporary legacy host, obsolete CSS and DOM-based localisation are removed. Static screenshots and type checks alone do not establish interaction correctness. Remove owned temporary review captures and isolated profiles after verification.


## Multi-Agent reading and sending

The home view shows up to five current task cards before operator requests with business updates in the previous 72 hours. Older attention records join the one-line backlog. The same attention boundary applies to sidebar, companion and the browser attention shortcut; All retains every stored status. Each card reads the optional latest assistant-message projection, preserving its actual author and timestamp independently of the current owner. When an older host has no projection, a reported current step is labelled as a step; no tool event is presented as a human progress report. Completed and old work stays behind a compact count and organization entry. Healthy connection and workspace state shares one compact line; problems retain their clear actions.

The current conversation is an anchor, not an exclusion from counts. Presentation filtering and local collapse must not change eligibility totals. Counts shown with the same label use the same population across the home view, sidebar and companion. Refreshes preserve the current task, message scroll, composer draft and caret.

Step count and content use one resolved step list. Succeeded and explicitly skipped steps count as resolved; a failed step does not. Separately reported numerical progress is labelled as an Agent report when it differs from the list. Hover or keyboard focus opens a bounded preview with loading, empty, failure and retry states; Escape dismisses it. Its one-message detail read has an independent query key and must never replace the full conversation history cache.

The companion keeps the selected task title and active/attention counts at the top. At narrow widths and increased type sizes, title and controls wrap within the window. File actions read Add file and Paste file; Send has a visible label. Mode changes render the destination layout before native resizing, persist only after success and restore the previous layout on failure.

Batch text sending uses explicit task checkboxes, a separate text draft and an upper bound of five recipients. The result view lists each target's saved, rejected, blocked or uncertain result. It never retries successful targets. Checking an uncertain result is read-only; a further explicit retry retains the original request identity. No file references are inherited, and each task's ordinary draft remains intact. Batch state survives closing and navigation in memory, not process restart.

Settings success feedback is compact and expires after four seconds; failures remain available for review. A switch inside a labelled settings row keeps one visible label and one accessible name. Destructive approval actions retain explicit risk text and an unaccented Allow once control. Return to Workbench, open Companion and Desktop Control use distinct existing icons.
