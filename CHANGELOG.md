# Changelog

## 0.1.8

- Rebuild the shared desktop interface with React 19, reusable accessible controls, an integrated title bar, bilingual Workbench and Companion layouts, and 6px custom scrollbars.
- Open the exact task from Overview with pointer or keyboard input. Preserve drafts, caret position and task filters across navigation, and keep completed records distinct from active Agent work.
- Separate saved messages, waiting for explicit acknowledgement and acknowledged messages. Keep uncertain sends visible and require a state check before another send; neither persistence nor transport activity implies that an Agent has read the message.
- Render Agent replies with readable paragraphs, headings, lists, inline code, copyable code blocks and safe links while retaining literal user-message text and stable long-line layout.
- Attach task-scoped local file references without copying the original file body. Native file selection preserves the original path; screenshot pixels use an explicit Save and attach flow. Check reference availability, preserve attachment drafts and immutable send identities, and block attachment sends when the host lacks the required capability.
- Keep the selected conversation anchored, distinguish recent unfinished work from older work, and provide local collapse/restore without changing task state. Business activity determines recency; lease renewal and acknowledgement alone do not imply new progress. Locate pending messages through bounded, explicit history reads and retain the new-message divider across prepended history.
- Label the layout destinations Switch to Companion and Back to Workbench, using the existing desktop glyph without expansion arrows. Preserve independent native window controls.
- Add the Gemini configuration drawer with protected local storage and explicit save, keep, replace, forget and cancel behavior.
- Correct selected-value alignment, inactive Settings and Approvals panel painting, sidebar timestamp containment, and the Settings save area's lower edge.
- Keep task and project order and sidebar content width stable during heartbeat-only updates and developer-tools expansion. Keep relative clocks advancing during repeated renders and refresh dormant clocks when a view returns; preserve genuine future-relative text.
- Retire the obsolete renderer and Electron visual harness. Validate the Tauri interface through fresh owned Windows/WebView2 instances, real pointer/key/wheel input, exact native client geometry, and an independent startup-failure fallback scenario.

See [the public release review](docs/public-release-review.md) for measured verification results and remaining scope, and [native visual testing](docs/visual-testing.md) for the reproducible acceptance procedure.

## Initial source-preview preparation

- Publish original project material under Apache-2.0 with separate upstream notices and a dependency-license inventory.
- Reject empty, whitespace, oversized, and recognizable example Gateway Bearer values at each configuration entry point. Leave the environment example non-operational and document secure local generation.
- Require a genuine Git source root and checked-out commit for Runtime Host and release provenance. Document the source-archive limitation instead of inventing a commit or borrowing an ancestor repository.
- Pin targeted dependency remediations and upgrade the test runner to the patched Vitest 4 line. Preserve full-audit findings and document residual build-tool risk separately from runtime reachability.
- Replace only Electron Packager's legacy extract-zip edge with the pinned Electron-maintained native extractor and add real-consumer containment regressions.
- Retain genuine tunnel failure evidence without manufacturing a failure at the short startup-grace deadline; correct recovery-fixture poll generations and stale documentation/installer static guards.
- Add source-preview/security/contribution documentation and a least-privilege Windows source-check workflow.

This section is not a release, installation record, signed-binary attestation, or claim that every platform and native interaction has been accepted. No release date or public binary download is announced here.
