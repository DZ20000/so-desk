import { useEffect, useId, useRef, type ReactElement, type ReactNode } from "react";
import {
  Checkbox as AriaCheckbox,
  Label,
  Radio as AriaRadio,
  RadioGroup as AriaRadioGroup,
  Switch as AriaSwitch,
} from "react-aria-components";
import { Icon } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

/** Puts the test hook on the real input element, which is what assistive tech and tests operate. */
function useInputTestId(testId: string | undefined) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    if (input === null) return;
    if (testId === undefined) input.removeAttribute("data-testid");
    else input.setAttribute("data-testid", testId);
  }, [testId]);
  return ref;
}

export interface SwitchProps extends CommonProps {
  readonly label: string;
  readonly labelHidden?: boolean | undefined;
  readonly description?: string | undefined;
  readonly isSelected: boolean;
  readonly onChange: (value: boolean) => void;
  readonly isDisabled?: boolean | undefined;
  readonly testId?: string | undefined;
}

export function Switch(props: SwitchProps): ReactElement {
  const t = uiMessages.useT();
  const inputRef = useInputTestId(props.testId ?? props["data-testid"]);
  return (
    <AriaSwitch
      {...domProps({ ...props, "data-testid": undefined })}
      inputRef={inputRef}
      className={cx("sv-switch", props.className)}
      isSelected={props.isSelected}
      onChange={props.onChange}
      isDisabled={props.isDisabled === true}
    >
      <span className={cx("sv-switch-text", props.labelHidden === true && "sv-visually-hidden")}>
        <span className="sv-switch-label">{props.label}</span>
        {props.description === undefined ? null : <span className="sv-switch-description">{props.description}</span>}
      </span>
      <span className="sv-switch-state" aria-hidden="true">{props.isSelected ? t("ui.switch.on") : t("ui.switch.off")}</span>
      <span className="sv-switch-track" aria-hidden="true"><span className="sv-switch-thumb" /></span>
    </AriaSwitch>
  );
}

export interface CheckboxProps extends CommonProps {
  readonly label: string;
  readonly isSelected: boolean;
  readonly onChange: (value: boolean) => void;
  readonly isDisabled?: boolean | undefined;
  readonly testId?: string | undefined;
}

export function Checkbox(props: CheckboxProps): ReactElement {
  const inputRef = useInputTestId(props.testId ?? props["data-testid"]);
  return (
    <AriaCheckbox
      {...domProps({ ...props, "data-testid": undefined })}
      inputRef={inputRef}
      className={cx("sv-checkbox", props.className)}
      isSelected={props.isSelected}
      onChange={props.onChange}
      isDisabled={props.isDisabled === true}
    >
      <span className="sv-checkbox-box" aria-hidden="true"><Icon name="check" /></span>
      <span className="sv-checkbox-label">{props.label}</span>
    </AriaCheckbox>
  );
}

export interface RadioGroupProps extends CommonProps {
  readonly label: string;
  readonly labelHidden?: boolean | undefined;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly isDisabled?: boolean | undefined;
  readonly children: ReactNode;
}

export function RadioGroup(props: RadioGroupProps): ReactElement {
  return (
    <AriaRadioGroup
      {...domProps(props)}
      className={cx("sv-radio-group", props.className)}
      value={props.value}
      onChange={props.onChange}
      isDisabled={props.isDisabled === true}
    >
      <Label className={cx("sv-group-title", props.labelHidden === true && "sv-visually-hidden")}>{props.label}</Label>
      <div className="sv-radio-list">{props.children}</div>
    </AriaRadioGroup>
  );
}

export interface RadioProps extends CommonProps {
  readonly value: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly trailing?: ReactNode | undefined;
  readonly tone?: "default" | "danger" | undefined;
  readonly isDisabled?: boolean | undefined;
}

/** The title is the accessible name; description and trailing content describe the option. */
export function Radio(props: RadioProps): ReactElement {
  const id = useId();
  const hasDetail = props.description !== undefined || props.trailing !== undefined;
  return (
    <AriaRadio
      {...domProps(props)}
      className={cx("sv-radio", props.className)}
      value={props.value}
      isDisabled={props.isDisabled === true}
      data-tone={props.tone ?? "default"}
      {...(hasDetail ? { "aria-describedby": cx(props.description === undefined ? null : `${id}-description`, props.trailing === undefined ? null : `${id}-trailing`) } : {})}
    >
      <span className="sv-radio-indicator" aria-hidden="true" />
      <span className="sv-radio-text">
        <span className="sv-radio-title">{props.title}</span>
        {props.description === undefined ? null : <span id={`${id}-description`} className="sv-radio-description" aria-hidden="true">{props.description}</span>}
      </span>
      {props.trailing === undefined ? null : <span id={`${id}-trailing`} className="sv-radio-trailing" aria-hidden="true">{props.trailing}</span>}
    </AriaRadio>
  );
}
