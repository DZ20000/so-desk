import { execFile } from "node:child_process";
import type { ControlPlaneController } from "@sovereign/control-plane";
import { canonicalTaskConversationUrl, type DesktopTaskRelatedConversationInput } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { requiredRecord, requiredString } from "./request-values.js";

/** Same authenticated workbench boundary as opening a saved link; never a Gateway tool. */
export function registerTaskRelatedConversation(
  active: Pick<ControlPlaneController, "registerTaskRelatedConversation">,
  input: unknown,
) {
  const record = requiredRecord(input, "Task conversation registration");
  const taskId = requiredString(record.taskId, "Task ID", 128);
  const relatedConversation = requiredRecord(record.relatedConversation, "Related conversation");
  if (Object.keys(record).length !== 2) throw new RuntimeError("INVALID_INPUT", "Task conversation registration is invalid.", 400);
  return active.registerTaskRelatedConversation(taskId, relatedConversation as unknown as DesktopTaskRelatedConversationInput);
}

/** This is a workbench control request, not a Gateway tool. */
export async function openTaskRelatedConversation(
  active: Pick<ControlPlaneController, "taskDetail">,
  input: unknown,
  launch: (url: string) => Promise<void>,
): Promise<void> {
  const record = requiredRecord(input, "Task conversation parameters");
  const taskId = requiredString(record.taskId, "Task ID", 128);
  const url = requiredString(record.url, "Conversation address", 96);
  if (Object.keys(record).length !== 2) {
    throw new RuntimeError("INVALID_INPUT", "Task conversation parameters are invalid.", 400);
  }
  const saved = active.taskDetail(taskId, 1).relatedConversations?.find(conversation => conversation.url === url);
  if (saved === undefined || canonicalTaskConversationUrl(saved.kind, saved.url) !== url) {
    throw new RuntimeError("POLICY_DENIED", "The conversation is not linked to this Task.", 403);
  }
  await launch(saved.url);
}

export function launchTaskRelatedConversation(nativeAgentPath: string, url: string): Promise<void> {
  const { SystemRoot, WINDIR, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env;
  const args = ["computer-action", "launch", Buffer.from(url, "utf8").toString("base64")];
  return new Promise((resolve, reject) => {
    execFile(nativeAgentPath, args, {
      windowsHide: true,
      env: { SystemRoot, WINDIR, USERPROFILE, LOCALAPPDATA, APPDATA },
    }, (error, stdout) => {
      if (error !== null || stdout.trim() !== "OK") {
        reject(new RuntimeError("PROCESS_FAILED", "Windows could not open the linked conversation.", 500));
      } else resolve();
    });
  });
}
