import { flushSync } from "react-dom";
import { defaultUiSettings, normalizeUiSettings, type UiSettings } from "../interface-preferences.js";
import { activateLocale } from "../i18n/index.js";
import { isTaskWindow } from "../platform/window-context.js";
import { desktopApi, windowChrome } from "../platform/bridge.js";
import { createStore, useStore } from "./store.js";

/** Same key and format as the legacy renderer; the independent approval window reads it too. */
export const UI_SETTINGS_KEY = "sovereign.ui.settings.v1";
const DEFAULTS = defaultUiSettings(typeof navigator === "undefined" ? "en" : navigator.language);

function readSaved(): UiSettings {
  try {
    return normalizeUiSettings(JSON.parse(window.localStorage.getItem(UI_SETTINGS_KEY) ?? "null"), DEFAULTS);
  } catch {
    return { ...DEFAULTS };
  }
}

interface SettingsState { readonly saved: UiSettings; readonly draft: UiSettings; readonly layoutPreview?: UiSettings["experienceMode"] }
const initial = typeof window === "undefined" ? DEFAULTS : readSaved();
const settings = createStore<SettingsState>({ saved: initial, draft: initial });
let appliedUiScale: UiSettings["uiScale"] | null = null;
const darkQuery = typeof window === "undefined" ? null : window.matchMedia("(prefers-color-scheme: dark)");

function resolvedTheme(theme: UiSettings["theme"]): "light" | "dark" {
  return theme === "system" ? (darkQuery?.matches === true ? "dark" : "light") : theme;
}

/**
 * Applies a settings snapshot to the document synchronously, then to the bounded native shell
 * APIs. The returned promise rejects if a native preview (title-bar theme or zoom) failed; the
 * document state and the draft are kept either way so the operator can retry or revert.
 */
export async function applyUiSettings(value: UiSettings, options: { initial?: boolean | undefined } = {}): Promise<void> {
  const root = document.documentElement;
  const theme = resolvedTheme(value.theme);
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.dataset.reducedMotion = String(value.reducedMotion);
  root.dataset.uiMode = isTaskWindow() ? "simple" : settings.get().layoutPreview ?? settings.get().saved.experienceMode;
  root.style.setProperty("--font-scale", String(value.fontScale));
  activateLocale(value.language);
  const native: Promise<void>[] = [];
  const chrome = windowChrome();
  if (chrome !== null) native.push(chrome.setTheme(value.theme));
  // The shell owns its default zoom; only an explicit preference changes it.
  const changeScale = options.initial === true ? value.uiScale !== 1 : appliedUiScale !== null && value.uiScale !== appliedUiScale;
  if (changeScale) native.push(desktopApi().setUiScale(value.uiScale).then(() => { appliedUiScale = value.uiScale; }));
  else appliedUiScale = value.uiScale;
  const results = await Promise.allSettled(native);
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure !== undefined) throw failure.reason;
}

darkQuery?.addEventListener("change", () => {
  if (settings.get().draft.theme === "system") void applyUiSettings(settings.get().draft).catch(() => undefined);
});

/** Throws when storage is unavailable; callers must keep the draft and report the failure. */
function persist(value: UiSettings): void {
  window.localStorage.setItem(UI_SETTINGS_KEY, JSON.stringify(value));
}

export function readUiSettings(): SettingsState { return settings.get(); }

export function useUiSettings(): SettingsState & {
  dirty: boolean;
  patchDraft(patch: Partial<UiSettings>): Promise<void>;
  save(): Promise<void>;
  revert(): Promise<void>;
  resetToDefaults(): Promise<void>;
} {
  const state = useStore(settings);
  return {
    ...state,
    dirty: JSON.stringify(state.saved) !== JSON.stringify(state.draft),
    async patchDraft(patch) {
      const draft = normalizeUiSettings({ ...settings.get().draft, ...patch }, DEFAULTS);
      settings.set((current) => ({ ...current, draft }));
      await applyUiSettings(draft);
    },
    async save() {
      await queueLayoutChange(() => changeLayoutPreference({}, true));
    },
    async revert() {
      await queueLayoutChange(async () => {
        const saved = settings.get().saved;
        settings.set({ saved, draft: saved });
        await applyUiSettings(saved);
      });
    },
    async resetToDefaults() {
      await queueLayoutChange(async () => {
        const draft = { ...DEFAULTS, language: settings.get().draft.language };
        settings.set((current) => ({ ...current, draft }));
        await applyUiSettings(draft);
      });
    },
  };
}

/**
 * Render the destination layout before the native resize so the old workbench never appears in
 * the narrow window. Only a successful native change is persisted; failures restore the old view.
 */
let layoutChange: Promise<void> | null = null;
async function changeLayoutPreference(patch: Partial<Pick<UiSettings, "experienceMode" | "sidebarCollapsed">>, saveDraft = false): Promise<void> {
  if (isTaskWindow()) throw new Error("Task windows keep an independent layout.");
  const previous = settings.get();
  const mode = saveDraft ? previous.draft.experienceMode : patch.experienceMode;
  const changeMode = mode !== undefined && mode !== previous.saved.experienceMode;
  let nativeChanged = false;
  try {
    if (changeMode) {
      flushSync(() => settings.set(current => ({ ...current, layoutPreview: mode })));
      document.documentElement.dataset.uiMode = mode;
      await windowChrome()?.setLayoutMode(mode);
      nativeChanged = true;
    }
    const current = settings.get();
    const saved = normalizeUiSettings({ ...(saveDraft ? current.draft : current.saved), ...patch }, DEFAULTS);
    const draft = normalizeUiSettings({ ...current.draft, ...patch }, DEFAULTS);
    persist(saved);
    flushSync(() => settings.set({ saved, draft }));
    await applyUiSettings(draft).catch(() => undefined);
  } catch (error) {
    const current = settings.get();
    flushSync(() => settings.set({ saved: current.saved, draft: current.draft }));
    document.documentElement.dataset.uiMode = previous.saved.experienceMode;
    if (nativeChanged) await windowChrome()?.setLayoutMode(previous.saved.experienceMode);
    throw error;
  }
}
function queueLayoutChange(action: () => Promise<void>): Promise<void> {
  const next = (layoutChange ?? Promise.resolve()).catch(() => undefined).then(action);
  layoutChange = next;
  void next.finally(() => { if (layoutChange === next) layoutChange = null; }).catch(() => undefined);
  return next;
}
export function setLayoutPreference(patch: Partial<Pick<UiSettings, "experienceMode" | "sidebarCollapsed">>): Promise<void> {
  return queueLayoutChange(() => changeLayoutPreference(patch));
}

export async function setExperienceMode(mode: UiSettings["experienceMode"]): Promise<void> {
  await setLayoutPreference({ experienceMode: mode });
}

let startupLayoutApplied = false;
/** Applies saved preferences at mount; a saved Simple layout is requested from the shell exactly once. */
export async function applyStartupUiSettings(): Promise<void> {
  const saved = settings.get().saved;
  await applyUiSettings(saved, { initial: true }).catch(() => undefined);
  if (!isTaskWindow() && !startupLayoutApplied && saved.experienceMode === "simple") {
    startupLayoutApplied = true;
    await windowChrome()?.setLayoutMode("simple").catch(() => undefined);
  }
}
