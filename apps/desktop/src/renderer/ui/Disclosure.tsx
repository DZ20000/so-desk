import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { Button as AriaButton, Disclosure as AriaDisclosure, DisclosurePanel, Heading } from "react-aria-components";
import { Icon } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";

export interface DisclosureProps extends CommonProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly variant?: "row" | "inline" | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly isExpanded?: boolean | undefined;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly triggerTestId?: string | undefined;
  readonly children: ReactNode;
}

/**
 * Content renders on first expansion and then stays mounted, so typed drafts survive collapsing.
 * Collapsing while focus is inside the panel returns focus to the trigger.
 */
export function Disclosure(props: DisclosureProps): ReactElement {
  const [internal, setInternal] = useState(props.defaultExpanded === true);
  const expanded = props.isExpanded ?? internal;
  const [hasExpanded, setHasExpanded] = useState(expanded);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  if (expanded && !hasExpanded) setHasExpanded(true);
  const variant = props.variant ?? "row";
  return (
    <AriaDisclosure
      {...domProps(props)}
      className={cx("sv-disclosure", props.className)}
      data-variant={variant}
      isExpanded={expanded}
      isDisabled={props.isDisabled === true}
      onExpandedChange={(next) => {
        if (!next && panelRef.current?.contains(document.activeElement) === true) triggerRef.current?.focus();
        if (props.isExpanded === undefined) setInternal(next);
        props.onExpandedChange?.(next);
      }}
    >
      <Heading className="sv-disclosure-heading" level={3}>
        <AriaButton
          slot="trigger"
          ref={triggerRef}
          className="sv-disclosure-trigger"
          {...(props.triggerTestId === undefined ? {} : { "data-testid": props.triggerTestId })}
        >
          {variant === "inline" ? <Icon name="chevron-right" className="sv-disclosure-chevron" /> : null}
          <span className="sv-disclosure-text">
            <span className="sv-disclosure-title">{props.title}</span>
            {props.description === undefined ? null : <span className="sv-disclosure-description">{props.description}</span>}
          </span>
          {variant === "row" ? <Icon name="chevron-down" className="sv-disclosure-chevron" /> : null}
        </AriaButton>
      </Heading>
      <DisclosurePanel ref={panelRef} className="sv-disclosure-panel">
        {hasExpanded ? props.children : null}
      </DisclosurePanel>
    </AriaDisclosure>
  );
}
