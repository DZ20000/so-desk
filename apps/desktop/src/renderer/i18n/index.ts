import { setupI18n, type I18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { useLingui } from "@lingui/react";
import { useCallback, useSyncExternalStore } from "react";

export type Locale = "en" | "zh-CN";
/** One ICU MessageFormat string per supported locale; both are required. */
export interface MessageEntry { readonly en: string; readonly "zh-CN": string }
type Values = Readonly<Record<string, unknown>>;

const english: Record<string, string> = {};
const registered = new Set<string>();

/** The single application i18n instance. Missing translations fall back to English, never to an ID. */
export const i18n: I18n = setupI18n({
  missing: (_locale: string, id: string) => english[id] ?? id,
});
i18n.setMessagesCompiler(compileMessage);
i18n.load({ en: {}, "zh-CN": {} });
i18n.activate("en");

/** Registers one feature catalog. IDs are `<feature>.<area>.<name>` and must be unique. */
export function defineMessages<const T extends Record<string, MessageEntry>>(entries: T): {
  useT(): (id: keyof T & string, values?: Values) => string;
  t(id: keyof T & string, values?: Values): string;
} {
  const en: Record<string, string> = {};
  const zh: Record<string, string> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (registered.has(id)) throw new Error(`Duplicate message id: ${id}`);
    registered.add(id);
    en[id] = entry.en;
    zh[id] = entry["zh-CN"];
    english[id] = entry.en;
  }
  i18n.load("en", en);
  i18n.load("zh-CN", zh);
  return {
    useT() {
      const { _ } = useLingui();
      return useCallback((id: keyof T & string, values?: Values) => _(id, values as Record<string, unknown> | undefined), [_]);
    },
    t(id, values) {
      return i18n._(id, values as Record<string, unknown> | undefined);
    },
  };
}

export function normalizeLocale(value: string | null | undefined): Locale {
  return value?.toLowerCase().startsWith("zh") === true ? "zh-CN" : "en";
}

/** Activates a locale for every mounted component and the document language. */
export function activateLocale(locale: Locale): void {
  if (i18n.locale !== locale) i18n.activate(locale);
  document.documentElement.lang = locale;
}

export function currentLocale(): Locale {
  return i18n.locale === "zh-CN" ? "zh-CN" : "en";
}

export function useLocale(): Locale {
  const { i18n: active } = useLingui();
  return active.locale === "zh-CN" ? "zh-CN" : "en";
}

function toDate(value: string | number | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatDateTime(value: string | number | Date, style: "time" | "date" | "datetime" = "datetime"): string {
  const date = toDate(value);
  if (date === null) return String(value);
  const options: Intl.DateTimeFormatOptions =
    style === "time" ? { hour: "2-digit", minute: "2-digit" }
      : style === "date" ? { year: "numeric", month: "short", day: "numeric" }
        : { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" };
  return new Intl.DateTimeFormat(currentLocale(), options).format(date);
}

/** Relative time such as “12 sec ago” or “12 秒前”; falls back to the date for old values. */
export function formatRelative(value: string | number | Date, now: number = Date.now()): string {
  const date = toDate(value);
  if (date === null) return String(value);
  const seconds = Math.round((date.getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto", style: "short" });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(seconds === 0 ? -1 : seconds, "second");
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  if (abs < 86_400 * 30) return format.format(Math.round(seconds / 86_400), "day");
  return formatDateTime(date, "date");
}

/** A short elapsed duration such as “3 min” / “3 分钟” or “1 hr, 5 min”. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.floor(ms / 60_000));
  const unit = (value: number, name: "minute" | "hour") =>
    new Intl.NumberFormat(currentLocale(), { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  if (totalMinutes < 60) return unit(totalMinutes, "minute");
  const hours = Math.floor(totalMinutes / 60);
  const rest = totalMinutes % 60;
  return rest === 0 ? unit(hours, "hour") : `${unit(hours, "hour")} ${unit(rest, "minute")}`;
}

const tickers = new Map<number, { now: number; listeners: Set<() => void>; timer: number | null }>();
function ticker(intervalMs: number) {
  let entry = tickers.get(intervalMs);
  if (entry === undefined) {
    entry = { now: Date.now(), listeners: new Set(), timer: null };
    tickers.set(intervalMs, entry);
  }
  return entry;
}
/** A shared clock for relative times. One interval per distinct period, stopped when unused. */
export function useNow(intervalMs = 5000): number {
  const entry = ticker(intervalMs);
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener);
    if (entry.timer === null) {
      // Resuming a stopped clock must not reuse its old relative-time snapshot.
      entry.now = Date.now();
      entry.timer = window.setInterval(() => {
        entry.now = Date.now();
        for (const notify of entry.listeners) notify();
      }, intervalMs);
    }
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0 && entry.timer !== null) { window.clearInterval(entry.timer); entry.timer = null; }
    };
  }, [entry, intervalMs]);
  return useSyncExternalStore(subscribe, () => entry.now);
}
