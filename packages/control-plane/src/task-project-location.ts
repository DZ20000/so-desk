import { isAbsolute } from "node:path";
import { RuntimeError } from "@sovereign/runtime-core";
import { existingDirectoryRoot, normalizeRoot } from "./task-registry-model.js";

/** Logical project grouping never reads or grants that directory. Execution
 * remains attached to the workspace authorized independently by the operator. */
export function taskProjectLocation(projectInput: string | undefined, workspaceRoot: string) {
  const executionRoot = existingDirectoryRoot(workspaceRoot, "Authorized execution workspace").root;
  const requested = projectInput ?? executionRoot;
  if (!isAbsolute(requested) || /[\u0000-\u001f\u007f]/u.test(requested)) {
    throw new RuntimeError("INVALID_INPUT", "Task project root must be an absolute project identity.", 400);
  }
  return { projectRoot: normalizeRoot(requested).root, executionRoot };
}
