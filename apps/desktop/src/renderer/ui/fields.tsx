import type { ReactElement, Ref } from "react";
import {
  Button as AriaButton,
  FieldError,
  Input,
  Label,
  SearchField as AriaSearchField,
  Text,
  TextArea as AriaTextArea,
  TextField as AriaTextField,
} from "react-aria-components";
import { Icon } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

interface FieldBaseProps extends CommonProps {
  readonly label: string;
  readonly labelHidden?: boolean | undefined;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly description?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly isRequired?: boolean | undefined;
  readonly mono?: boolean | undefined;
  readonly autoComplete?: string | undefined;
  readonly spellCheck?: boolean | undefined;
  readonly name?: string | undefined;
  readonly maxLength?: number | undefined;
  readonly autoFocus?: boolean | undefined;
}

export interface TextFieldProps extends FieldBaseProps {
  readonly type?: "text" | "password" | "url" | "number" | "search" | undefined;
  readonly inputRef?: Ref<HTMLInputElement> | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
}

export interface TextAreaProps extends FieldBaseProps {
  readonly rows?: number | undefined;
  readonly textAreaRef?: Ref<HTMLTextAreaElement> | undefined;
}

function FieldChrome(props: FieldBaseProps): ReactElement {
  return (
    <>
      <Label className={cx("sv-field-label", props.labelHidden === true && "sv-visually-hidden")}>{props.label}</Label>
      {props.description === undefined ? null : <Text slot="description" className="sv-field-description">{props.description}</Text>}
    </>
  );
}

function FieldErrorText({ message }: { readonly message: string | undefined }): ReactElement | null {
  if (message === undefined) return null;
  return <FieldError className="sv-field-error"><Icon name="error" />{message}</FieldError>;
}

function common(props: FieldBaseProps) {
  return {
    value: props.value,
    onChange: props.onChange,
    isDisabled: props.isDisabled === true,
    isReadOnly: props.isReadOnly === true,
    isRequired: props.isRequired === true,
    isInvalid: props.errorMessage !== undefined,
    validationBehavior: "aria" as const,
    autoFocus: props.autoFocus === true,
    ...(props.name === undefined ? {} : { name: props.name }),
    ...(props.autoComplete === undefined ? {} : { autoComplete: props.autoComplete }),
    ...(props.maxLength === undefined ? {} : { maxLength: props.maxLength }),
  };
}

/** Interaction selectors identify the editable input; field layout attributes stay on its wrapper. */
function fieldWrapperProps(props: CommonProps): Record<string, string> {
  const attributes = domProps(props);
  delete attributes["data-testid"];
  return attributes;
}

export function TextField(props: TextFieldProps): ReactElement {
  return (
    <AriaTextField {...fieldWrapperProps(props)} {...common(props)} type={props.type ?? "text"} className={cx("sv-field", props.className)} data-mono={props.mono === true || undefined}>
      <FieldChrome {...props} />
      <Input
        ref={props.inputRef}
        data-testid={props["data-testid"]}
        className="sv-input"
        spellCheck={props.spellCheck ?? false}
        {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
        {...(props.min === undefined ? {} : { min: props.min })}
        {...(props.max === undefined ? {} : { max: props.max })}
        {...(props.step === undefined ? {} : { step: props.step })}
      />
      <FieldErrorText message={props.errorMessage} />
    </AriaTextField>
  );
}

export function TextArea(props: TextAreaProps): ReactElement {
  return (
    <AriaTextField {...fieldWrapperProps(props)} {...common(props)} className={cx("sv-field", props.className)} data-mono={props.mono === true || undefined}>
      <FieldChrome {...props} />
      <AriaTextArea
        ref={props.textAreaRef}
        data-testid={props["data-testid"]}
        className="sv-input sv-textarea"
        rows={props.rows ?? 3}
        spellCheck={props.spellCheck ?? false}
        {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
      />
      <FieldErrorText message={props.errorMessage} />
    </AriaTextField>
  );
}

export interface SearchFieldProps extends CommonProps {
  readonly maxLength?: number | undefined;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly isDisabled?: boolean | undefined;
}

export function SearchField(props: SearchFieldProps): ReactElement {
  const t = uiMessages.useT();
  return (
    <AriaSearchField {...fieldWrapperProps(props)} value={props.value} onChange={props.onChange} isDisabled={props.isDisabled === true} className={cx("sv-search", props.className)}>
      <Label className="sv-visually-hidden">{props.label}</Label>
      <Icon name="search" className="sv-search-icon" />
      <Input data-testid={props["data-testid"]} className="sv-input sv-search-input" {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })} {...(props.maxLength === undefined ? {} : { maxLength: props.maxLength })} />
      <AriaButton className="sv-search-clear" aria-label={t("ui.search.clear")}><Icon name="dismiss" /></AriaButton>
    </AriaSearchField>
  );
}
