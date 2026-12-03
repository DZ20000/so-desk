import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const root = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("native window chrome capability boundary", () => {
  it("registers the fixed command and grants it exclusively to the main window", () => {
    expect(read("build.rs")).toContain('"window_chrome"');
    expect(read("src/lib.rs")).toContain("window_chrome::window_chrome");
    for (const file of readdirSync(join(root, "capabilities")).filter(name => name.endsWith(".json"))) {
      const capability = JSON.parse(read("capabilities/" + file)) as { windows: string[]; permissions: (string | { identifier: string })[] };
      const permissions = capability.permissions.map(permission => typeof permission === "string" ? permission : permission.identifier);
      if (file === "main.json") {
        expect(capability.windows).toEqual(["main"]);
        expect(permissions).toContain("allow-window-chrome");
      } else expect(permissions, file).not.toContain("allow-window-chrome");
      expect(permissions.filter(permission => permission.startsWith("core:window:")), file).toEqual([]);
    }
  });
});
