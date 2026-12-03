export type RuntimeErrorCode =
  | "AUTH_REQUIRED"
  | "AUTH_INVALID"
  | "HOST_DENIED"
  | "ORIGIN_DENIED"
  | "INVALID_PRINCIPAL"
  | "POLICY_DENIED"
  | "WORKSPACE_NOT_FOUND"
  | "PATH_REJECTED"
  | "PATH_ESCAPE"
  | "PATH_SYMLINK"
  | "PATH_NOT_FOUND"
  | "PATH_NOT_DIRECTORY"
  | "PATH_CHANGED"
  | "FILE_EXISTS"
  | "FILE_LINKED"
  | "FILE_NOT_REGULAR"
  | "FILE_TOO_LARGE"
  | "INVALID_HASH"
  | "STALE_HASH"
  | "TOOL_NOT_FOUND"
  | "INVALID_INPUT"
  | "PROCESS_FAILED"
  | "PROCESS_TIMEOUT"
  | "PYTHON_UNAVAILABLE"
  | "RUN_NOT_FOUND"
  | "TASK_NOT_FOUND"
  | "TASK_WAIT_CANCELLED"
  | "TASK_WAIT_CLOSED"
  | "ATTACHMENT_PATH_DENIED"
  | "ATTACHMENT_NOT_FILE"
  | "ATTACHMENT_TOO_LARGE"
  | "ATTACHMENT_CHANGED"
  | "ATTACHMENT_RANGE"
  | "ATTACHMENT_OWNER_REQUIRED"
  | "ATTACHMENT_LIMIT"
  | "ATTACHMENT_OWNER_CHANGED"
  | "ATTACHMENT_IMAGE_LIMIT"
  | "ATTACHMENT_IMAGE_INVALID"
  | "ATTACHMENT_UNAVAILABLE"
  | "ATTACHMENT_NOT_TEXT"
  | "ATTACHMENT_NOT_IMAGE"
  | "ATTACHMENT_NOT_FOUND"
  | "ATTACHMENT_ACCESS_DENIED"
  | "ATTACHMENT_IDS_INVALID"
  | "TASK_MESSAGE_REPLAY_MISMATCH"
  | "TASK_MESSAGE_REQUEST_LIMIT"
  | "TASK_MESSAGE_INVALID"
  | "TASK_MESSAGE_RECEIPT_EXPIRED"
  | "INTERNAL_ERROR";

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  readonly status: number;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: RuntimeErrorCode,
    message: string,
    status = 400,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
    this.status = status;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface PublicRuntimeError {
  readonly code: RuntimeErrorCode;
  readonly message: string;
  readonly status: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

export function toPublicRuntimeError(error: unknown): PublicRuntimeError {
  if (error instanceof RuntimeError) {
    return {
      code: error.code,
      message: error.message,
      status: error.status,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }

  return {
    code: "INTERNAL_ERROR",
    message: "An internal runtime error occurred.",
    status: 500,
  };
}
