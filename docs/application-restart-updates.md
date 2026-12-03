# Application restarts and upgrades

Changes to the native shell, preload, Node runtime, Host Guardian, or native agent require a controlled process restart. The supported restart path is the desktop launcher and installer; it uses the running application identity and the selected verified package.

## Inspect the target

```powershell
pnpm restart:dry-run
pnpm restart:portable:dry-run
```

The ordinary command keeps the running executable in the current Windows session, or selects the installed application when no shell is running. The portable command explicitly selects this checkout's recorded portable build. Multiple running shells or ambiguous installed locations require an explicit target.

## Restart intentionally

```powershell
pnpm restart
pnpm restart:portable
```

A plain launcher restart stops work in that process. Check in-flight operations before stopping it. The launcher provides no automatic task checkpoint, cross-process resume, or transactional rollback.

For a controlled update, the independent maintenance host answers `capabilities.snapshot` on the connector after it takes ownership. A response with `mode: "maintenance"` and `normalRuntimeAvailable: false` means the computer is updating. Continue other work and check again shortly. `upgrade.status` accepts the transaction ID from the snapshot for more detail. The normal capability manifest signals that SO is available again. A timeout during the route handoff calls for a fresh read-only check. Reconcile any interrupted write before retrying it.

Routine maintenance uses these on-demand reads. Skip unsolicited notices to other chats or Tasks, acknowledgement waits, and recovery messages. The operator still confirms the update itself when required.

The launcher asks the selected shell for intentional shutdown. Any bounded stop fallback is restricted to that instance's identified process tree. A portable candidate is verified against its package manifest before launch; its product version alone does not identify the source commit.

## Choose the update owner

- [Renderer hot updates](renderer-hot-updates.md) describes signed renderer installation, activation, readiness, and rollback in the Tauri host.
- [Runtime Host candidate updates](runtime-candidate-updates.md) describes the native candidate supervisor and its release-state commit boundary.
- [Development and packaging](development.md) describes NSIS installation, portable verification, shortcuts, and controlled restart commands.

A full application restart, renderer activation, and Runtime Host cutover have separate owners. Successful process launch alone does not prove Gateway, Tunnel, or remote-session readiness.
