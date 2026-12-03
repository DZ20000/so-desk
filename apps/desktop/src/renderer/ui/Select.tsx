import type { Key, ReactElement } from "react";
import {
  Button as AriaButton,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select as AriaSelect,
  SelectValue,
  Text,
} from "react-aria-components";
import { Icon } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

export interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: string;
  readonly disabled?: boolean | undefined;
  readonly description?: string | undefined;
}

export interface SelectProps<V extends string> extends CommonProps {
  readonly label: string;
  readonly labelHidden?: boolean | undefined;
  readonly value: V;
  readonly onChange: (value: V) => void;
  readonly options: readonly SelectOption<V>[];
  readonly isDisabled?: boolean | undefined;
  readonly description?: string | undefined;
  /** Placed on the real combobox trigger, which also exposes the current value as data-value. */
  readonly testId?: string | undefined;
}

/**
 * A field-styled select. A choice only updates the caller's value; consequential settings keep it
 * as a draft until their explicit Apply or Switch action.
 */
export function Select<V extends string>(props: SelectProps<V>): ReactElement {
  const t = uiMessages.useT();
  const disabledKeys = props.options.filter((option) => option.disabled === true).map((option) => option.value);
  return (
    <AriaSelect
      {...domProps({ ...props, "data-testid": undefined })}
      className={cx("sv-select", props.className)}
      value={props.value}
      onChange={(key: Key | null) => {
        if (key === null) return;
        const option = props.options.find((candidate) => candidate.value === String(key));
        if (option !== undefined && option.value !== props.value) props.onChange(option.value);
      }}
      disabledKeys={disabledKeys}
      isDisabled={props.isDisabled === true}
      placeholder={t("ui.select.placeholder")}
    >
      <Label className={cx("sv-field-label", props.labelHidden === true && "sv-visually-hidden")}>{props.label}</Label>
      <AriaButton
        className="sv-select-trigger"
        data-value={props.value}
        {...((props.testId ?? props["data-testid"]) === undefined ? {} : { "data-testid": props.testId ?? props["data-testid"] })}
      >
        <SelectValue className="sv-select-value">
          {({ selectedText, isPlaceholder }) => isPlaceholder ? t("ui.select.placeholder") : selectedText}
        </SelectValue>
        <Icon name="chevron-down" className="sv-select-chevron" />
      </AriaButton>
      {props.description === undefined ? null : <Text slot="description" className="sv-field-description">{props.description}</Text>}
      <Popover className="sv-popover sv-select-popover" offset={4}>
        <ListBox className="sv-listbox" items={props.options.map((option) => ({ ...option, id: option.value }))}>
          {(option) => (
            <ListBoxItem id={option.value} textValue={option.label} className="sv-option" data-value={option.value}>
              <Icon name="check" className="sv-option-check" />
              <span className="sv-option-text">
                <span className="sv-option-label">{option.label}</span>
                {option.description === undefined ? null : <span className="sv-option-description">{option.description}</span>}
              </span>
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
