// Imported candidates expose definitions without constructing a second Host.
export { toolDefinitionsUpdate } from "./tool-definitions-bundle.js";
import { startRuntimeHost } from "./main.js";

if (typeof require !== "undefined" && require.main === module) {
  startRuntimeHost();
}
