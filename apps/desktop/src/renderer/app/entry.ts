import { createStartupView, describeStartupError } from "./bootstrap.js";

// Recovery travels with the entry; only the React application is loaded lazily.
const startup = createStartupView(document);
const onFatal = (error: unknown): void => { startup.setPhase("error", describeStartupError(error)); };
try {
  const root = document.querySelector<HTMLElement>("#app");
  if (root === null) throw new Error("The application root is missing.");
  const { mount } = await import("./main.js");
  await mount(root, { requireNonce: true, onFatal });
  startup.setPhase("ready");
} catch (error) {
  onFatal(error);
  throw error;
}
