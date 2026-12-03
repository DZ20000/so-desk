import type { ReactElement } from "react";
import { ICON_PATHS, type IconName } from "./icon-paths.js";
import { cx } from "./props.js";

export type { IconName } from "./icon-paths.js";

export interface IconProps {
  readonly name: IconName;
  readonly size?: 16 | 20 | undefined;
  /** An accessible name makes the icon meaningful; without it the icon is decorative. */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export function Icon({ name, size = 16, label, className }: IconProps): ReactElement {
  const icon = ICON_PATHS[name];
  return (
    <svg
      className={cx("sv-icon", className)}
      width={size}
      height={size}
      viewBox={icon.viewBox}
      focusable="false"
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      {icon.paths.map((path, index) => path.stroke === true
        ? <path key={index} d={path.d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        : <path key={index} d={path.d} fill="currentColor" />)}
    </svg>
  );
}

/** A small activity indicator used by busy buttons and loading rows. */
export function Spinner({ label }: { readonly label?: string | undefined }): ReactElement {
  return <span className="sv-spinner" {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })} />;
}
