# Public source and release boundary review

Candidate version: 0.1.18.

This document defines the public product boundary and the evidence required for a release. Results belong to the exact source commit, executable, component manifest and archive being reviewed. An earlier candidate, a focused test or a diagnostic run does not establish acceptance of later bytes. Candidate-specific results are recorded in the corresponding validation receipts and GitHub checks rather than copied between source snapshots.

## Public source boundary

The desktop uses one React 19 renderer for the Workbench and Companion, with an integrated title bar, shared accessible controls, task conversations and connection drawers. The obsolete renderer and Electron visual acceptance harness are retired. The retained file-handle, hard-link, native destructive-operation, child-environment and shutdown protections remain release requirements.

The primary workflow follows a small number of active Agents. The home view and sidebar share the same eligibility counts, keep the selected conversation stable and summarize old work behind a browse or organization entry. The task browser defaults to recent work. Recorded workflow status, business activity, presence and the author of a report remain separate facts. A latest report comes from an actual assistant message; an older host's current-step fallback is labelled accordingly.

Step counts and previews use the same resolved list. Hover and keyboard focus may fetch a small detail preview without replacing conversation history. An inspector overlays the message area without moving the reading column or composer. The Companion keeps its task title and task switcher visible at narrow widths. Native layout changes prepare the destination view before resizing, retain drafts and roll back the view if resizing fails.

Task conversations support restricted Markdown and local file references. Original files stay at their original location; clipboard pixels require an explicit new image save. A file chosen outside the workspace grants access only to that file for the task and principal, never its parent directory. References retain visible feedback for changed, deleted or unauthorized files. Saving a reference does not mean the Agent has read its content.

Explicit batch text sending supports one to five selected tasks. Each target has a frozen request identity and a separate result. Successful targets are not retried. An uncertain result requires fresh review before an explicit retry with the same identity. Batch text does not inherit ordinary drafts or file references. Closing or navigating does not resend; state is retained in memory for the current process. An older host without the request-ledger capability is rejected rather than used through a weaker send path.

Bounded image reading, native MCP image content, authenticated Gemini connections, conversation correlation, shared paging and write-audit logic remain public capabilities. Protected Gemini pairing uses explicit Windows built-in modules, bounded child processes and diagnostics that omit credentials. The normal packaged runtime refreshes only an existing pairing; passive candidates, development builds and isolated test or preflight runs cannot publish it.

Independent maintenance components support a controlled main-process transition and rollback. Process operations validate native identity rather than trusting a reusable PID. The held process handle determines whether a concurrent job-cascade termination has already completed; access-denied responses from a still-running process remain failures. The maintenance path preserves transaction ownership, explicit operator stop intent and the narrowly captured connection handoff. A cancelled update cannot continue as a detached background write.

Workspace instructions and skills use bounded read-only discovery through existing workspace capabilities, path guards and connection reach. Text and image reads share the bounded opened-handle reader. Git push validation clears inherited repository-local environment variables so test repositories cannot redirect it to another checkout.

## Private material excluded from release

Personal configuration, workstation bindings, credentials, user-data directories, audit logs, source attachments, screenshots, local validation receipts and unrelated project content are excluded. Private integration overlays and temporary diagnostic scripts are not public runtime resources. Editable design bindings and personal exclusion lists stay outside the public source.

A local deployed package may include a separately reviewed private compatibility overlay. Its successful operation does not establish the provenance or sanitization of the public download. The public candidate is built and verified independently from the clean public checkout.

Production packaging omits development workspace paths and remaps Rust checkout, Cargo and home paths before release output is distributed. The public renderer trust registry must contain only the intended public state; local trust keys cannot be copied into an archive.

## Evidence required for the exact candidate

| Gate | Required evidence |
| --- | --- |
| Source scope | Review the complete public diff, intended new files and deletions. Keep the source-size baseline unchanged. Include new source in the audit scope before relying on its result. |
| Types and source behavior | Run the maintained TypeScript, source tests, launcher tests, Git-hook tests and structural checks for the reviewed source. Record the actual failed and skipped cases, if any. |
| Native backend and recovery | Run Rust library and health-monitor recovery checks, runtime smoke and the maintained process/guardian checks. Isolated fixtures must not act on the operator's installed instance. |
| Build provenance | Build through the clean Windows release wrapper, retaining exact Git metadata, the source-input digest and the component manifest. |
| Byte identity | Compare relevant emitted code, bundled source maps, staged runtime resources and the exact executable with the frozen source and build outputs. |
| Native UI | Run the complete canonical Windows WebView2 suite, in its maintained order: `core` followed by `startup-failure`. Focused scenarios and diagnostics remain separately labelled. |
| Reference and message boundaries | Verify local file and screenshot behavior, task-specific authority, missing-file feedback, attachment-sensitive request identity, uncertain sends and batch results at their actual implementation layers. |
| Sanitization | Scan the working public source, new-commit metadata and intermediate blobs, and the final archive. Preserve separate evidence for an existing-history credential scan. |
| Archive | Validate the exact component allowlist, maintenance descriptors, versions and Node provenance; read back every archive entry and compare its length and SHA-256. |
| Publication | Check the required successful CI jobs for the exact commit and the release tag's relationship to the protected main branch. |

Useful maintained entry points include:

```text
pnpm verify:push
pnpm test:launchers
pnpm --filter @sovereign/desktop-tauri run test:rust
pnpm --filter @sovereign/runtime-host run smoke:run
pnpm --filter @sovereign/desktop-tauri run test:portable-release
node scripts/public-source-check.mjs --root .
node scripts/public-source-check.mjs --root . --history <reviewed-public-base>..HEAD
pnpm --filter @sovereign/desktop-tauri run release:portable
pnpm test:visual --executable <exact-release-executable> --driver <matching-msedgedriver>
```

Commands are entry points, not a claim that the current candidate has passed them. Use the maintained source and release workflows to identify all required jobs, including platform-specific checks. The release wrapper supplies the clean-checkout requirement and encoded Rust path-remapping environment; an ordinary local release build is not interchangeable with its output.

## Windows native acceptance boundary

Use an isolated Windows profile and the final executable and resources. Record their identities before running the suite. Preserve exact physical client dimensions, owning-window DPI, Win32 outer frame, DWM visible frame, WebDriver rectangle and WebView viewport separately. Fractional-DPI enclosure and invisible resize borders must not be compensated by silently enlarging the requested layout.

Cover English and Chinese, light and dark, Workbench and Companion, representative native client sizes and 150 percent UI scale. Validate real pointer and keyboard entry, title-bar controls, focus restoration, reading-column stability, scrolling, last-row reachability and reduced motion. Validate the independent approval window, explicit risk wording, destructive-action emphasis and safe default focus.

The task checks cover actual report author/time, shared counts, recent-versus-all browsing, local collapse and restore, stable selection and message history, real step counts, preview loading/error/empty states, explicit recipients, separate batch results and duplicate prevention. Connection checks retain save/cancel/escape behavior and protected Gemini storage.

A deterministic assistant fixture echo proves only the exercised protocol path. It is not a natural-model response. Simulated composition events are not a real Windows IME test. DOM interaction is not native OS clipboard or file-dialog evidence. Native screenshots must distinguish actual window composition from a WebView-only capture. An unobserved or unreproduced case remains identified as such; it is not counted as fixed.

A focused failure followed by a focused pass must not be relabelled as one successful full run. If source or runtime bytes change after a complete run, establish the new byte relationship and rerun the affected required gates. Release records must state the final suite's real totals and material limitations.

After evidence has been archived and verified, remove only exact temporary acceptance directories whose ownership and process-exit checks pass. Keep unresolved directories, active driver dependencies, rollback packages and maintenance transaction records outside that cleanup.

## Sanitization and dependencies

The public source checker examines tracked and pending new paths and UTF-8 or UTF-16LE content. Private deny terms and path rules are supplied only to the local validation process. Reports should identify a finding's location and category without reproducing protected values.

New-commit history is checked separately, including intermediate blobs that no longer appear in the final tree. Existing public history also receives an independent credential scan. A clean current tree does not prove that either history scope is clean.

The ZIP is assembled from verified component entries plus an explicit set of installation and license files. Local smoke reports and generated installation pointers are not selected. Every entry is read back and checked against its expected length and hash, then scanned. Uninspectable, oversized, escaping or encrypted entries fail the check.

Dependency advisory data changes. Perform current production and full JavaScript audits for the exact dependency graph. A zero-finding JavaScript audit does not establish a zero-finding Rust or Android graph. Target-specific Cargo findings and the non-Windows GTK boundary are documented in [dependency security](dependency-security.md).

The Windows Portable includes the configured Node binary and matching upstream license, verified against official release checksums. It does not include the legacy Electron application. The final archive checksum and embedded component manifest identify the download that was reviewed.

## Publication boundary

The protected main branch requires a pull request with source, Android, dependency-audit and CodeQL checks. A release tag must match the committed product version and point to a commit already in main. The release workflow verifies successful source checks for that exact commit, rebuilds on Windows, runs isolated portable and guardian smoke checks, scans the archive, and publishes only the ZIP and checksum.

Local preparation, packaging and acceptance do not imply a push, merge, tag or publication. Public release construction does not install the package or restart an existing runtime. An explicitly authorized local update instead uses a staged package, verified rollback and controlled restart with post-switch health and communication checks.

See [Windows Portable installation](windows-portable.md), [image tools](image-tools.md), [Gemini connection](gemini-connection.md), and [dependency security](dependency-security.md).
