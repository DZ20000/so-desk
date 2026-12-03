import type { Key, ReactElement } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { cx, domProps, type CommonProps } from "./props.js";

export interface SegmentedProps<V extends string> extends CommonProps {
  readonly label: string;
  readonly value: V;
  readonly onChange: (value: V) => void;
  readonly options: readonly { readonly value: V; readonly label: string; readonly testId?: string | undefined }[];
}

/** A view switch: exactly one option is selected; arrow keys move between options. */
export function Segmented<V extends string>(props: SegmentedProps<V>): ReactElement {
  return (
    <ToggleButtonGroup
      {...domProps(props)}
      aria-label={props.label}
      className={cx("sv-segmented", props.className)}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[props.value]}
      onSelectionChange={(keys) => {
        const next = [...(keys as Set<Key>)][0];
        if (next !== undefined && next !== props.value) props.onChange(String(next) as V);
      }}
    >
      {props.options.map((option) => (
        <ToggleButton key={option.value} id={option.value} className="sv-segment" data-value={option.value} {...(option.testId === undefined ? {} : { "data-testid": option.testId })}>
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
