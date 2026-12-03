import type { ReactElement, ReactNode, Ref } from "react";
import { Button as AriaButton, Tooltip, TooltipTrigger } from "react-aria-components";
import { Icon, Spinner, type IconName } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

export interface ButtonProps extends CommonProps {
  readonly variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-ghost" | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly icon?: IconName | undefined;
  readonly busy?: boolean | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly type?: "button" | "submit" | undefined;
  readonly form?: string | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly excludeFromTabOrder?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly buttonRef?: Ref<HTMLButtonElement> | undefined;
  readonly children: ReactNode;
}

export function Button(props: ButtonProps): ReactElement {
  const { variant = "secondary", size = "md", icon, busy = false, isDisabled = false, type = "button", children, className } = props;
  const t = uiMessages.useT();
  return (
    <AriaButton
      {...domProps(props)}
      ref={props.buttonRef}
      type={type}
      {...(props.form === undefined ? {} : { form: props.form })}
      className={cx("sv-button", className)}
      data-variant={variant}
      data-size={size}
      data-busy={busy || undefined}
      isDisabled={isDisabled || busy}
      autoFocus={props.autoFocus === true}
      excludeFromTabOrder={props.excludeFromTabOrder === true}
      aria-busy={busy || undefined}
      onPress={() => props.onPress?.()}
    >
      {busy ? <Spinner label={t("ui.busy")} /> : icon === undefined ? null : <Icon name={icon} />}
      <span className="sv-button-label">{children}</span>
    </AriaButton>
  );
}

export interface IconButtonProps extends CommonProps {
  readonly icon: IconName;
  /** Accessible name and tooltip text. */
  readonly label: string;
  readonly variant?: "ghost" | "secondary" | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly busy?: boolean | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly pressed?: boolean | undefined;
  readonly excludeFromTabOrder?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly buttonRef?: Ref<HTMLButtonElement> | undefined;
  readonly badge?: ReactNode | undefined;
}

export function IconButton(props: IconButtonProps): ReactElement {
  const { icon, label, variant = "ghost", size = "md", busy = false, isDisabled = false, pressed, className } = props;
  return (
    <TooltipTrigger delay={600} closeDelay={0}>
      <AriaButton
        {...domProps(props)}
        ref={props.buttonRef}
        className={cx("sv-icon-button", className)}
        data-variant={variant}
        data-size={size}
        aria-label={label}
        aria-busy={busy || undefined}
        {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
        isDisabled={isDisabled || busy}
        excludeFromTabOrder={props.excludeFromTabOrder === true}
        onPress={() => props.onPress?.()}
      >
        {busy ? <Spinner /> : <Icon name={icon} />}
        {props.badge === undefined ? null : <span className="sv-icon-button-badge">{props.badge}</span>}
      </AriaButton>
      <Tooltip className="sv-tooltip" offset={6}>{label}</Tooltip>
    </TooltipTrigger>
  );
}
