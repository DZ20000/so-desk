# UI V2 source and release validation

The shared React/TypeScript application follows the editable Figma catalog. Use the [design workflow](ui-design-workflow.md) before changing a visible surface and the [native acceptance guide](visual-testing.md) when verifying it.

## Implementation boundaries

| Area | Responsibility |
| --- | --- |
| Application entry and shell | `renderer/app/` owns framework-independent recovery, providers, navigation, native window controls and Workbench/Companion layout. The main application is the default entry in both desktop shells. |
| Overview and connections | `renderer/features/overview/` presents actual task/approval entries. `features/connections/` owns ChatGPT, Gemini and host configuration. Host-wide MCP activity is not proof that a particular client is connected. |
| Tasks and runs | `renderer/features/tasks/` owns discovery, conversation, reported progress and run views. Its framework-independent `domain/` retains per-task send locks, literal drafts, uncertain outcomes and explicit review/resend behavior. |
| Settings | `features/settings/` presents flat settings rows. Permission changes have one explicit, workspace-scoped Apply flow. Task browsing does not change the execution workspace. |
| Approvals and audit | `features/approvals/` reads the shared pending queue and actual audit records. The independent approval window retains the existing decision lifecycle, expiry, default-deny and uncertain-outcome safeguards. |
| Developer tools | `features/developer/` contains Terminal, Python, Browser, Computer and Workflows. Mounting, reading or switching a page does not execute its tool operation. |
| Shared controls and state | `ui/`, `state/`, `platform/` and `i18n/` provide Token controls, query ownership, native bridge access and bilingual messages. Feature styles consume the shared tokens. |

Task progress requires explicit reported progress. User-message text remains literal; Agent messages support restricted formatting, copyable code blocks and safe links. The interface supports task-scoped local file references. Native selection or copied-file paste preserves the original path without copying the file body; clipboard screenshot pixels require explicit saving as a new PNG before a reference can be attached. An external selection grants access to that exact file, not its surrounding directory. Unavailable or changed references receive explicit feedback, and an older host without attachment capability blocks the whole attached send rather than silently dropping its references.

Draft text and attachment references survive route and layout changes within the running renderer; this is not a claim of draft recovery after process restart. An uncertain send freezes the attempted content, ordered reference IDs and request identity while keeping the draft editable. Checking or resending must respect that identity. Task and message storage, MCP inbox transport and acknowledgement remain separate boundaries. The UI does not imply automatic planning or a desktop task-creation API. Run inspection does not execute a run, and cancellation applies only to an actual cancellable run.

Recent unfinished work and online Agent execution remain discoverable without treating a 45-second presence timeout as task completion. Genuine business activity drives recency; empty renewal and acknowledgement alone do not reorder tasks. The selected conversation has its own stable entry. Local collapse/restore changes organization only, and pending-message navigation uses bounded read-only history lookup with visible loading/error outcomes. Source and focused component checks for these changes do not replace final native acceptance.

The delivery UI distinguishes local persistence, transport acceptance by an explicitly bound conversation, waiting for an Agent acknowledgement, acknowledgement and an actual Agent reply. Ordinary MCP inbox delivery is passive. Optional [original-conversation continuation](native-conversation-continuation.md) forwards subsequent committed local human messages only after an explicit local binding; AI coordination and assistant messages never trigger that path. A lost response is not silently retried or inferred successful from a similar history entry.

Independent Task windows reuse the same RuntimeHost and durable Task records. The native registry pins each window to its Task and rejects other Task operations and global controls. Window drafts remain independent; ordinary text uses an immutable request ID on capable hosts so two windows can intentionally send identical text without being mistaken for one attempt. Coordination attachments reuse published workspace references; the independent window displays the source filename and path without broadening its native Task boundary.

## Source checks

Run from the verified checkout root:

```powershell
node --test scripts/public-source-check.test.mjs
node scripts/public-source-check.mjs --root .
pnpm audit:source-structure
pnpm exec vitest run tests/integration/source-structure-audit.test.ts apps/desktop-tauri/test/source-provenance.test.ts --reporter=dot
pnpm --filter @sovereign/desktop-tauri run test:portable-release
pnpm --filter @sovereign/desktop-tauri run test:ui-isolation
pnpm exec vitest run apps/desktop/test/v2 --reporter=dot
```

These checks do not establish that the native UI or a public installer has run. Temporary ZIP fixtures and isolated component/native-transport doubles are identified in their tests.

The public scanner checks current tracked and non-ignored untracked files, file names and recognizable credential material, including UTF-8/UTF-16LE data. Additional private deny terms remain outside public source. Reports identify paths and rule names without reproducing secret matches.

The structure guard reads current Git-indexed source. Add new public files to the index before the final check; review deletions and untracked additions as well. Remove baseline entries only when their files are retired. Keep all remaining size ceilings; do not raise them for the migration.

The [Windows source workflow](../.github/workflows/source-check.yml) additionally runs typing, native and Rust/recovery checks, regression tests, Windows protected pairing, Android tests and dependency audits. Guard unit tests do not replace running the guard on the final release tree. See [development validation](development.md) for the build responsibilities.

## Frontend resources in Portable

The main entries load the shared React application and Token styles. Tauri builds its main and standalone approval documents and embeds the configured frontend distribution into `SovereignCodeRuntime.exe`. Dynamic styles use the per-document nonce; the verified renderer-update response creates a fresh nonce after validating the signed bytes.

The independent approval window uses its own bounded renderer and stylesheet. It does not mount the application shell.

CSS, icons and frontend modules travel through the build into the executable. They are not unrestricted source-directory copies in the ZIP. A source import check only establishes that resources are referenced; a rebuilt executable and rendered acceptance establish that they are present and usable.

The public archive retains explicit runtime-component and notice allowlists. It excludes profiles, pairing/settings files, smoke reports and private design-account bindings. The release wrapper remaps build paths, verifies source provenance and component hashes, scans the archive, and writes the ZIP checksum.

## Evidence required for release

- Record the final public commit and require a clean source tree before packaging.
- Keep the root product, Tauri package/configuration, Cargo package/lock entry, Gateway and Runtime Host on the intended product version. Internal workspace package versions serve a separate purpose.
- Require successful source, Android and dependency-audit jobs for that exact release commit. Version tags must identify a commit already merged into public main.
- Run the native interaction suite, review the rendered pages in both languages/themes and window sizes, and record every unverified boundary honestly.
- Build Portable from that commit, verify the component manifest and checksum, scan the final archive, and verify the published download.
- Clean owned temporary screenshots, scratch output and test profiles after review and verified process exit.

Source checks, native UI acceptance, packaged smoke and an installed application are separate results. Passing one does not establish the others.

Public validation notes may include commands, commit IDs, aggregate results and relative finding paths. They must exclude personal paths, hostnames, credentials, private Figma keys, personal conversations and live profile data.
