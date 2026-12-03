import { useEffect, useRef } from "react";
import type { DesktopAuditReceipt } from "../../shared.js";
import { desktopApi } from "../platform/bridge.js";
import { documentVisible } from "./store.js";
import { readUiSettings } from "./ui-settings.js";

/**
 * External tool activity, derived from new audit receipts exactly like the legacy renderer:
 * receipts from the connected web agent principal that appeared since the last check.
 */
const EXTERNAL_PRINCIPAL = "chatgpt-web";
type Listener = { readonly prefixes: readonly string[]; readonly onActivity: (toolNames: readonly string[]) => void };
const listeners = new Set<Listener>();
let lastReceiptId: string | null = null;
let timer: number | null = null;

let baselineEstablished = false;

/**
 * The first successful read only establishes a baseline. After that, every external receipt newer
 * than the last seen one is activity, including the first one after an empty baseline.
 */
export function detectNewExternalTools(
  receipts: readonly DesktopAuditReceipt[],
  previousId: string | null,
  hasBaseline: boolean,
): { toolNames: string[]; newestId: string | null } {
  const external = receipts.filter((receipt) => receipt.principalId === EXTERNAL_PRINCIPAL);
  const newestId = external[0]?.id ?? previousId;
  if (!hasBaseline || external.length === 0) return { toolNames: [], newestId };
  const index = previousId === null ? -1 : external.findIndex((receipt) => receipt.id === previousId);
  const fresh = index < 0 ? external : external.slice(0, index);
  return { toolNames: [...new Set(fresh.map((receipt) => receipt.toolName))], newestId };
}

async function poll(): Promise<void> {
  if (!documentVisible() || listeners.size === 0) return;
  try {
    const { toolNames, newestId } = detectNewExternalTools(await desktopApi().getAuditReceipts(50), lastReceiptId, baselineEstablished);
    lastReceiptId = newestId;
    baselineEstablished = true;
    if (toolNames.length === 0) return;
    for (const listener of [...listeners]) {
      const matched = toolNames.filter((name) => listener.prefixes.some((prefix) => name.startsWith(prefix)));
      if (matched.length > 0) listener.onActivity(matched);
    }
  } catch { /* the next poll retries; activity hints are advisory */ }
}

function schedule(): void {
  timer = window.setTimeout(async () => { await poll(); if (listeners.size > 0) schedule(); else timer = null; }, readUiSettings().saved.refreshIntervalMs);
}

/** Notifies the caller when external agents used tools with the given prefixes (for example "browser."). */
export function useToolActivity(prefixes: readonly string[], onActivity: (toolNames: readonly string[]) => void): void {
  const callback = useRef(onActivity);
  callback.current = onActivity;
  const key = prefixes.join("|");
  useEffect(() => {
    const listener: Listener = { prefixes: key.split("|"), onActivity: (names) => callback.current(names) };
    listeners.add(listener);
    if (timer === null) { void poll(); schedule(); }
    return () => { listeners.delete(listener); };
  }, [key]);
}
