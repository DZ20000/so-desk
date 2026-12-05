# SO Desk

面向 ChatGPT、Claude、Codex 与 Gemini 的 Windows 本地桌面工作台与 MCP 网关。

[![CI](https://github.com/DZ20000/so-desk/actions/workflows/source-check.yml/badge.svg)](https://github.com/DZ20000/so-desk/actions/workflows/source-check.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: Preview](https://img.shields.io/badge/status-preview-orange)

[English](README.md) · [下载发布版](https://github.com/DZ20000/so-desk/releases/latest) · [架构文档](docs/architecture.md) · [开发指南](docs/development.md) · [安全说明](SECURITY.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workbench-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/workbench-light.png">
  <img alt="SO Desk 工作台界面" src="docs/assets/workbench-dark.png">
</picture>

## 为什么做这个

把长任务的状态全留在单个网页对话里很容易断档：标签页断连、上下文塞满，或者干到一半想从 ChatGPT 切到 Codex / Claude，上下文和进度就散了。

SO Desk（原名 *Sovereign Code Runtime*）在 Windows 本机（`127.0.0.1`）运行一套桌面工作台与 MCP 网关，把任务进度、消息记录、目录权限和执行回执都保存在本地 SQLite 里。换一个 AI 客户端或新开会话也能直接接手同一个 Task，而每次改文件、跑命令或提权操作都继续受本机权限和原生弹窗把关。

## 主要功能

- **多客户端 MCP 网关** — 同时支持 ChatGPT Web（通过 MCP Tunnel）、Codex、Claude Code 与 Gemini 接入同一套本地工具。
- **持久化 Task 与无缝交接** — 任务状态、对话消息与会话租约全部落盘在本地。旧会话关闭后租约立即失效，新会话可以直接接续，避免重头再来。
- **内置本地工具链** — 目录隔离的文件读写与 Git、ConPTY 终端、Python、无头 Edge 浏览器、后台桌面控制，以及可选的 Android 手机桥接。
- **L1–L4 分级授权与原生审批** — 权限按工作区独立绑定，默认只读；高影响命令弹出原生审批窗口，管理员操作需显式确认执行计划并过 UAC。
- **单任务多 Agent 协作** — 支持多个 Agent 作为参与者加入同一个 Task 分工留言，或跨 Task 收发协作消息。

## 快速开始

### 方式一：下载便携版（Windows x64）

前往 [Releases](https://github.com/DZ20000/so-desk/releases/latest) 下载最新的 Windows x64 ZIP 与对应 `.sha256` 校验文件，校验解压后即可启动。详见 [docs/windows-portable.md](docs/windows-portable.md)。

### 方式二：先跑一遍连续性 Demo

在隔离临时目录里运行真实的 SQLite 任务库与会话租约，不需要任何账号或 Tunnel（需 Node.js 24+、pnpm 10+）：

```powershell
pnpm install --frozen-lockfile
pnpm demo:continuity
```

详见 [docs/continuity-demo.md](docs/continuity-demo.md)。

### 方式三：从源码运行

环境要求：Windows 10/11、WebView2、Node.js 24+、pnpm 10+、Rust MSVC 工具链、.NET Framework C# 编译器。

```powershell
pnpm install --frozen-lockfile
pnpm dev:desktop
```

启动后选择允许 Agent 访问的工作区目录，配置对应的 MCP 连接（ChatGPT Tunnel、Gemini 或本地 Codex/Claude），先跑一次只读调用确认连通即可。

## 权限分级

权限按具体工作区独立生效，不会自动升级：

| 级别 | 允许范围 |
| --- | --- |
| **L1 Observe（只读）** | 仅允许读文件、查 Git 状态、观察页面/窗口等只读操作。 |
| **L2 Workspace（工作区）** | L1 加上授权目录内的文件写入、本地 Git 提交与固定验证命令。 |
| **L3 Consequential（高影响）** | L1/L2 直接执行；终端、Python、浏览器和桌面控制每次执行前弹出原生审批。 |
| **L4 Bypass（直通）** | 本机显式确认后，已声明工具不再逐次弹窗（仍保留目录边界、哈希校验与审计）。 |

> **安全边界说明：** 常规 PowerShell、ConPTY、Python 和桌面控制均以当前 Windows 用户权限运行，并非操作系统沙箱。如需容器隔离执行，请使用可选的 [secure-execution 工具包](docs/secure-execution.md)；开启 L3/L4 前建议先阅读 [威胁模型](docs/threat-model.md)。

## 目录结构

| 路径 | 职责 |
| --- | --- |
| `apps/desktop-tauri` | Tauri / WebView2 桌面壳、Rust 权限边界、打包脚本与看门狗。 |
| `apps/desktop/src/renderer` | 共享 React 工作台前端。 |
| `apps/runtime-host` | 承载控制面与 MCP Gateway 的 Node 后台服务。 |
| `apps/gateway` | MCP 传输层、动态能力目录与无头入口。 |
| `packages/control-plane` | 配置、权限、Task、会话租约、协作与 Tunnel 管理。 |
| `packages/runtime-core` | 策略引擎、审计回执、后台运行与工作流。 |
| `packages/windows-adapter` | Windows 文件、Git、ConPTY、浏览器与桌面底层封装。 |
| `packages/toolkit` | 工具定义与调度分发。 |
| `packages/update-core` | 渲染层与运行时分层更新事务。 |
| `apps/android-agent` | 实验性 Android 设备控制端。 |

## 说明与协议

- **预览阶段：** 项目仍在快速迭代中，界面与打包方式会继续演进。
- **参与贡献：** 见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下反馈。
- **独立声明：** SO Desk 为独立开源项目，与 OpenAI、Anthropic、Google 无隶属或背书关系。
- **开源协议：** [Apache-2.0](LICENSE)（第三方组件见 [NOTICE](NOTICE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
