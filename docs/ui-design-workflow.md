# Frontend design workflow

The application maintains an editable Figma design for every visible frontend surface. Design changes precede implementation changes. The catalog is a working product design, not a collection of flattened screenshots.

## Surface coverage

| Route or window | Design coverage |
| --- | --- |
| Home & Connections (`overview`; Chinese: 概览与连接) | Workbench and Companion modes; host/workspace summaries; ChatGPT and Gemini cards; configuration drawers; protected-value editing; public-configuration import and presets; advanced connection and local MCP controls |
| Tasks (`tasks`) | Project and directory selection; current/history queues; selected task; explicitly reported progress and steps; conversation with local file/image path references, an advisory coordination inbox, explicit original-conversation binding and independent Task windows; terminal output/logs and all-run history, including unassociated runs |
| Approvals & Audit (`approvals`) | Pending approvals, request details, decision/result states, audit search and outcome filters |
| Settings (`settings`) | General and appearance; Workspace and permissions; Advanced and diagnostics. Host startup belongs to General; workspace permission editing has one Settings form. |
| Terminal (`terminal`) | Session list, command/output, session options, resize and close |
| Python (`python`) | Interpreter state, editor, execution options, output and activity |
| Browser (`browser`) | Domain boundary, sessions, navigation, observation, elements and advanced actions |
| Desktop Control (`computer`) | Windows, observations, target actions, keyboard/text and advanced actions |
| Workflows (`workflows`) | Templates, fields, step builder, validation and advanced JSON |
| Approval window | Pending, submitting, uncertain, expired, unavailable and administrator-handoff states; focus, return and decision behavior |

The four primary routes are Home & Connections, Tasks, Approvals & Audit, and Settings. The five developer tools are grouped in a collapsible area in Workbench and hidden in Companion. The user-visible layout names are Workbench and Companion; the internal preference keys remain `full` and `simple`. Companion remains a compact surface, with a destination-labelled return action that does not imply maximization.

Task conversation includes text and task-scoped local file references. Copying an existing file preserves its path; pasting screenshot pixels requires an explicit native “Save and attach” flow that creates a new PNG. Designs cover single-file read permission, unavailable or changed references, attachment drafts, immutable send identities and older-host rejection. References do not upload file bodies automatically. Native acceptance must verify the implemented transport and file-reading boundaries before release. Run history is part of Tasks; audit is part of Approvals & Audit. Design references must not imply automatic task planning, run retries or task-level cancellation without the corresponding implementation.

Conversation designs include paragraph and list hierarchy, safe links, inline code and copyable code blocks with a local wrap toggle, stable long-path layout, Unicode and literal-copy samples, and narrow/150 percent text variants. Opening, returning to, and automatically following a conversation uses direct positioning rather than replaying a long scroll animation. Reading earlier history preserves the current position; the explicit jump-to-new-messages action may animate. Mouse reading and keyboard focus have distinct states; the message scroll region retains a complete inset keyboard focus indicator and keyboard scrolling. Task designs distinguish business recency from Agent presence, retain completed conversations in navigation, and keep Task Browser local collapse/restore separate from the task's lifecycle. The existing Organize entry also covers full-project archive preview, protected-task reasons, archived history, capacity-aware restore and explicit duplicate relations. Archive is separate from local collapse, retains the original records, and frees working task capacity only after the backend accepts the listed preview revisions. Row context may truncate while its complete displayed time stays visible. Side by side opens two existing Tasks inside the same workbench page; the chooser shows both task titles and project context before applying the layout. Each pane keeps its own draft, plan expansion, reading position and keyboard focus. Narrow windows switch visible panes without unmounting the other conversation. Steps occupy a separate sidebar when the pane is wide enough and a bounded collapsible area directly above the composer when narrow. Independent windows remain pinned to one Task, with their own draft and inspector state; opening or closing a window does not claim, complete or stop its Task. Original-conversation binding and delivery feedback use the existing Task message record, distinguish transport acceptance from Agent acknowledgement, and never send earlier messages merely because a binding is created.

The sidebar has Pinned, Projects and Recent sections. Selecting a project expands its conversations inline. Selecting a conversation displays it in the workbench while keeping the sidebar position and expanded projects. Recent includes older and completed formal conversations across projects. Pinned conversations are omitted from Recent and remain accessible in their project. The Tasks navigation item focuses Recent, or opens the same picker beside the compact rail. Management and history remain available separately. The row menu offers pin, side-by-side and separate-window actions. Pinning and expanded width are saved on this device. The middle list scrolls independently and the draggable separator preserves space for the conversation.

The mobile catalog is an editable design reference, including language, theme and enlarged-text states. It is not a native mobile implementation or mobile acceptance result.

Shared navigation, page headings, status indicators, notifications and layout modes are part of the catalog. An update-preflight window reuses the application renderer; it is not a separate product page.

Unused historical view definitions do not become new navigation pages merely because they remain in source.

## Working sequence

Update the relevant Figma view first. Retain the existing product's tokens and controls where they suit the change, and use reusable component instances for repeated UI. Keep advanced options collapsible and show the next useful action clearly.

Implement with the shared React/TypeScript renderer, the Token styles and the two desktop transports. A design-only frame does not establish that functionality has shipped. Record which surfaces were implemented and which remain design references.

Use the isolated visual fixture to verify language changes, keyboard operation, narrow windows, errors and the important states of the affected flow. Readability, interaction and truthful status take precedence over decorative changes. The [UI v2 validation guide](ui-v2-source-validation.md) records implementation boundaries and the source/package evidence required for release.

## Design data and publication

Use generic sample projects, domains and requests in designs and fixtures. Do not include real workspace paths, account credentials, identity-provider values, personal conversations or live application state.

The private editable catalog can be linked in the working conversation or local project coordination record. Public repository documentation records the workflow and surface inventory without embedding private account bindings.

The current desktop source uses the Windows Segoe UI font stack. If a design service lacks that font, document the substitute in the design file and preserve the actual product font during implementation.
