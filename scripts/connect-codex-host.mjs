import {
  connectNativeConversationHost,
  verifyNativeConversationCapabilities,
} from "../apps/gateway/dist/conversation-continuation.js";

try {
  // Run from the intended local Codex executor. This only initializes and lists
  // capabilities; it does not read conversation history or send a message.
  await verifyNativeConversationCapabilities(process.env, true);
  await connectNativeConversationHost(process.env);
  console.log("Native conversation host connected. Select a target explicitly in Sovereign.");
} catch {
  console.error("Could not connect the local Codex executor. Check that the intended desktop host and its first-party app-tools plugin are available.");
  process.exitCode = 1;
}
