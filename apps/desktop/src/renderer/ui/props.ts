/** Pass-through attributes every shared component accepts. Optional values may be undefined. */
export interface CommonProps {
  readonly id?: string | undefined;
  readonly className?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "aria-labelledby"?: string | undefined;
  readonly "aria-describedby"?: string | undefined;
  readonly [dataAttribute: `data-${string}`]: string | number | boolean | undefined;
}

/** Copies id, aria-* and data-* attributes, dropping undefined values. */
export function domProps(props: object): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "id" || key.startsWith("aria-") || key.startsWith("data-")) result[key] = String(value);
  }
  return result;
}

export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name.length > 0).join(" ");
}
