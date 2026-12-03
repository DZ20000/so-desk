export const TASK_MESSAGE_MAX_LENGTH = 8_000;

export interface TaskMessageShortcutEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode?: number;
}

export function taskMessageContent(value: string): string | null {
  const content = value.trim();
  if (content.length === 0) return null;
  if (content.length > TASK_MESSAGE_MAX_LENGTH) {
    throw new Error(
      `Task messages cannot exceed ${TASK_MESSAGE_MAX_LENGTH} characters.`,
    );
  }
  return content;
}

export function taskMessageCanSubmit(value: string, attachmentCount = 0): boolean {
  try {
    return taskMessageContent(value) !== null || attachmentCount > 0;
  } catch {
    return false;
  }
}

export function isTaskMessageSubmitShortcut(
  event: TaskMessageShortcutEvent,
): boolean {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}
