# SO Desk

Windows desktop workbench and local MCP gateway for ChatGPT, Claude, Codex, and Gemini.

[![CI](https://github.com/DZ20000/so-desk/actions/workflows/source-check.yml/badge.svg)](https://github.com/DZ20000/so-desk/actions/workflows/source-check.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: Preview](https://img.shields.io/badge/status-preview-orange)

[中文](README.zh-CN.md) · [Releases](https://github.com/DZ20000/so-desk/releases/latest) · [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](SECURITY.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workbench-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/workbench-light.png">
  <img alt="SO Desk workbench" src="docs/assets/workbench-dark.png">
</picture>

## Why

Long-running local tasks break easily when all state lives in a single chat window. Browser sessions disconnect, hit context limits, or get switched mid-task between ChatGPT, Codex, and Claude.

SO Desk (formerly *Sovereign Code Runtime*) runs a local MCP gateway and task workbench on `127.0.0.1`. Task state, messages, workspace permissions, and execution receipts stay in local SQLite on your Windows machine, so another connected agent can pick up the same task while writes, shell commands, and elevated actions remain gated locally.

## What it does

- **Multi-client MCP gateway** — Connects ChatGPT Web (via MCP Tunnel), Codex, Claude Code, and Gemini to one local toolset.
- **Persistent Tasks & handoff** — Tasks, progress, messages, and live session leases are stored locally. Closing a chat drops its lease without losing the work; the next session resumes from local state.
- **Built-in local tools** — Workspace-scoped file edits, Git, ConPTY terminal, Python, headless Edge, background desktop control, and an optional Android device bridge.
- **Scoped permissions & native approvals** — Four workspace-bound profiles (L1–L4), native approval prompts for consequential actions, and explicit UAC elevation plans.
- **Multi-agent collaboration** — Multiple agents can join a Task as participants, post signed updates, or exchange task-to-task messages.

## Quick start

### Option 1: Portable build (Windows x64)

Download the latest Windows x64 ZIP and matching `.sha256` from [Releases](https://github.com/DZ20000/so-desk/releases/latest), verify the checksum, extract, and launch. See [docs/windows-portable.md](docs/windows-portable.md) for setup details.

### Option 2: Try the continuity demo

Runs the real SQLite Task registry and session-lease logic in an isolated temp folder—no accounts, tunnel, or repo changes required (Node.js 24+ and pnpm 10+):

```powershell
pnpm install --frozen-lockfile
pnpm demo:continuity
```

See [docs/continuity-demo.md](docs/continuity-demo.md) for JSON output and details.

### Option 3: Run from source

Requirements: Windows 10/11, WebView2, Node.js 24+, pnpm 10+, Rust MSVC toolchain, and the .NET Framework C# compiler.

```powershell
pnpm install --frozen-lockfile
pnpm dev:desktop
```

Select an authorized workspace folder, configure your MCP connection (ChatGPT Tunnel, Gemini, or local Codex/Claude), and run a read-only call first to verify the link.

## Permission levels

Permissions are bound per workspace and never silently escalated:

| Level | Allowed behavior |
| --- | --- |
| **L1 Observe** | Read-only inspection (files, Git status/diff, observation). |
| **L2 Workspace** | L1 plus contained workspace edits, local Git commits, and fixed validation runs. |
| **L3 Consequential** | L1/L2 directly; terminal, Python, browser, and desktop actions prompt natively before running. |
| **L4 Bypass** | Runs declared tools without per-call prompts after explicit local confirmation. |

> **Security note:** Normal PowerShell, ConPTY, Python, and desktop control run under your Windows user account—they are not OS sandboxes. For containerized execution, use the optional [secure-execution pack](docs/secure-execution.md). Review the [threat model](docs/threat-model.md) before enabling L3/L4.

## Project layout

| Path | Role |
| --- | --- |
| `apps/desktop-tauri` | Tauri / WebView2 shell, Rust authority boundary, packaging, and Host Guardian. |
| `apps/desktop/src/renderer` | Shared React workbench UI. |
| `apps/runtime-host` | Node sidecar hosting the control plane and MCP Gateway. |
| `apps/gateway` | MCP transport, live capability catalog, and headless entry point. |
| `packages/control-plane` | Settings, permissions, Tasks, session leases, coordination, and Tunnel management. |
| `packages/runtime-core` | Policy, audit receipts, background runs, and workflows. |
| `packages/windows-adapter` | Windows file, Git, ConPTY, browser, and desktop primitives. |
| `packages/toolkit` | Tool schemas and dispatch. |
| `packages/update-core` | Layered renderer and runtime update transactions. |
| `apps/android-agent` | Experimental Android device bridge. |

## Notes & License

- **Preview software:** Under active development; interfaces and packaging are still evolving.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately via [SECURITY.md](SECURITY.md).
- **Independence:** SO Desk is an independent open-source project and is not affiliated with OpenAI, Anthropic, or Google.
- **License:** [Apache-2.0](LICENSE) (see [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components).
