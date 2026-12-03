# AI connections

The desktop connection page supports ChatGPT and Gemini while keeping host and workspace permissions in one place. These desktop controls are available from version 0.1.7; version 0.1.6 supports the Gemini bridge through the [source command](gemini-connection.md#run-from-a-source-checkout).

## Choose a client

Open **AI Connections** and select **ChatGPT** or **Gemini**. The summary above the client tabs shows the shared host, workspace permissions and total active MCP sessions. That session count is not a client identity check.

Use **Manage permissions** to review the current workspace's shared AI access. Changing that profile affects the Gateway used by all clients. The page does not imply separate permission profiles for each tab.

The connection configuration can be collapsed after setup. Existing ChatGPT tunnel, connector, proxy and fallback controls remain available.

## ChatGPT

Configure the tunnel identifier and runtime key supplied for your connection, then start the tunnel. The connector selection and integrity check, saved-key controls, connection check, proxy routes and direct fallback retain their existing behavior.

A ready tunnel means the route is available. It does not establish that a particular ChatGPT conversation has created an MCP session.

## Gemini

Gemini uses the existing OAuth MCP bridge. It does not use a Gemini model API key.

1. Provide your public HTTPS MCP address, OAuth discovery and introspection URLs, OAuth client ID and the local port reached by your HTTPS proxy.
2. Enter the authorized owner subject and the introspection service's Authorization value. Save the configuration.
3. Start the listener. Add the public MCP address to the client using your OAuth service.

The application uses the current local Gateway connection internally. You do not need to copy a Gateway bearer into this form. The desktop configuration is separate from the optional command-line bridge pairing.

You must already have a suitable HTTPS route and OAuth authorization server. Saving a URL does not create either service or prove that the public route is reachable. See [Gemini connection requirements](gemini-connection.md#requirements) for the required token scope, client, owner, audience and PKCE behavior.

The page distinguishes unconfigured, saved, starting, listening and error states. **Listening** describes the application's local bridge; it does not claim that Gemini has authenticated or completed a client connection.

### Saved credentials

Owner identity and introspection credentials use the desktop's protected secret storage. Saved values are not sent back to the page. Leave an existing value unchanged, replace it explicitly, or use its forget control. Forgetting a required value leaves the connection unconfigured until it is supplied again.

The page keeps unsaved edits only in its current renderer memory. Secrets are not placed in interface preferences or browser local storage.

### Stop, restart and port conflicts

Saving a changed configuration rebuilds this Gemini listener when it is already enabled. Saving while it is disabled does not start it.

Stopping the Gemini listener changes only the listener owned by this runtime. It does not stop the Gateway or the ChatGPT tunnel. A port already owned by another bridge is reported as a conflict; the application does not terminate that process.

The normal packaged runtime preserves Gemini's separate start/stop intent across host restarts and owner changes. Candidate and isolated verification runtimes do not automatically restore a listener against an existing user's OAuth service.

## Local and other MCP clients

Expand **Local and other MCP clients** for the existing local endpoint, fallback route and connection-bundle controls. The trusted desktop process performs any credential-bearing clipboard operation; the connection page does not retain that bundle as display state.

### Local Claude Code and Codex

On Windows, the packaged runtime provides a stdio adapter for the existing
Streamable HTTP Gateway. It uses the local connection already approved and
encrypted for this Windows account. The adapter starts no second Sovereign
runtime and creates no listener. Client configuration contains only executable
paths and the `--local-mcp-stdio` argument; it contains no Gateway URL or bearer.

The protected local pairing must already exist. The
[explicit local pairing procedure](gemini-connection.md#run-from-a-source-checkout)
creates it; the adapter itself does not create or replace a pairing. The normal
packaged Gateway owner refreshes an existing pairing after restarts and credential
rotation. Isolated test profiles do not publish to that pairing.

After installing a build with this entry point, register it using the clients'
official commands. Use the actual install directory if it differs from the
default below. Preserve existing server entries.

```powershell
$soInstall = Join-Path $env:LOCALAPPDATA 'Programs\Sovereign Code Runtime'
$soNode = Join-Path $soInstall 'node\node.exe'
$soRuntime = Join-Path $soInstall 'runtime-host.cjs'

claude mcp add --transport stdio --scope user sovereign-local -- "$soNode" "$soRuntime" --local-mcp-stdio
codex mcp add sovereign-local -- "$soNode" "$soRuntime" --local-mcp-stdio
```

Claude Code's user scope is shared by its CLI and local Code sessions. Keep its
normal workspace trust and tool permissions. Codex stores a
`[mcp_servers.sovereign-local]` entry with `command` and `args`.
These registrations do not require `SO_MCP_URL` or `SO_MCP_TOKEN`.

Check three distinct things: the server entry was saved, the client completed an
MCP handshake, and the intended model conversation loaded the tools.
`claude mcp get sovereign-local` establishes registration; the client's `/mcp`
status or a successful catalog or harmless read establishes connectivity. Codex
`mcp list` or `mcp get` can establish configuration; a successful catalog or
harmless read through that client establishes connectivity. Existing
conversations may need to reload their MCP servers or start a new session. Saving
configuration alone does not add tools to a conversation already in progress.

Each stdio process has its own upstream MCP session and retains the original
client's initialize data. Complete tool content, including image blocks and
structured data, is passed through unchanged. On startup the adapter reads the
protected pairing. Before a new request it checks the cached local connection;
when that connection fails, it reloads the protected URL and credential and
initializes a fresh session. Notifications and cancellation continue to use the
session associated with their request. An operation already sent to the Gateway
is never replayed by this recovery path.

The connection's existing Gateway principal, workspace and approval policy still
apply. It does not grant the client new privileges or give an Agent an operator's
identity. Each conversation must create or explicitly claim its own formal Task
and establish its authenticated Agent/session binding. Do not share or manually
fix an `Mcp-Session-Id` across independent conversations.

For an existing Task, use the [coordination workflow](task-coordination.md#agent-workflow).
A `tasks.coordination.send` message with `kind=request`,
`deliveryMode=piggyback` and `requiresAcknowledgement=true` requests work and
continues to be delivered until the recipient explicitly acknowledges or replies.
Ordinary text is subject to sender ownership, project and workspace checks;
attachments additionally require the same principal. This is an Agent request,
not an operator-authored user message or an extra authorization grant. A connected
server does not prove a particular Task is reachable or that its owner read a message.

#### Direct HTTP configuration

Clients can also use the current authorized local
`http://127.0.0.1:<port>/mcp` connection and its bearer. This route requires the
client's configured URL and credential environment to be refreshed after a
Gateway restart or credential rotation. The stdio entry above handles that local
discovery without storing credentials in client configuration.

The `scr.connection/v1` bundle contains `transport.url` and
`transport.headers.Authorization`. If a fallback remote bridge is configured,
**Copy MCP connection** uses that remote URL; use the local endpoint for pairing
a client on this machine. Read the authorized bundle privately; do not put it in
Task messages, diagnostic output or a repository. Agents send work messages
through the Task APIs, without clicking the desktop conversation composer.

Client syntax references: [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp)
and [Codex MCP configuration](https://developers.openai.com/codex/mcp).

## Troubleshooting

If saving fails, correct the reported field or protected-storage problem before starting. If startup fails, check that the Gateway is running, the local port is free, and the configured OAuth discovery service supports the required flow. Public HTTPS routing is managed by your deployment.

A failed or interrupted tool write is not automatically replayed after reconnecting. Inspect its existing result or durable job identifier before requesting another write.
