import type { Key, ReactElement } from "react";
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover, Text, Tooltip, TooltipTrigger } from "react-aria-components";
import { Icon, type IconName } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";

export interface MenuItemSpec {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName | undefined;
  readonly disabled?: boolean | undefined;
  /** Shown on the same row so a disabled action explains itself. */
  readonly disabledReason?: string | undefined;
  readonly tone?: "danger" | undefined;
}

export interface MenuButtonProps extends CommonProps {
  /** Accessible name and tooltip of the trigger. */
  readonly label: string;
  /** Render the accessible label as a visible text trigger, for actions such as Add step. */
  readonly showLabel?: boolean | undefined;
  readonly icon?: IconName | undefined;
  readonly items: readonly MenuItemSpec[];
  readonly onAction: (id: string) => void;
  readonly size?: "sm" | "md" | undefined;
  readonly isDisabled?: boolean | undefined;
}

export function MenuButton(props: MenuButtonProps): ReactElement {
  const disabledKeys = props.items.filter((item) => item.disabled === true).map((item) => item.id);
  return (
    <MenuTrigger>
      <TooltipTrigger delay={600} closeDelay={0}>
        <AriaButton
          {...domProps(props)}
          className={cx(props.showLabel === true ? "sv-button" : "sv-icon-button", props.className)}
          data-variant={props.showLabel === true ? "secondary" : "ghost"}
          data-size={props.size ?? "md"}
          aria-label={props.label}
          isDisabled={props.isDisabled === true}
        >
          {props.showLabel === true ? <>
            {props.icon === undefined ? null : <Icon name={props.icon} />}
            <span className="sv-button-label">{props.label}</span>
            <Icon name="chevron-down" />
          </> : <Icon name={props.icon ?? "more"} />}
        </AriaButton>
        <Tooltip className="sv-tooltip" offset={6}>{props.label}</Tooltip>
      </TooltipTrigger>
      <Popover className="sv-popover sv-menu-popover" placement="bottom end" offset={4}>
        <Menu className="sv-menu" disabledKeys={disabledKeys} onAction={(key: Key) => props.onAction(String(key))}>
          {props.items.map((item) => (
            <MenuItem key={item.id} id={item.id} textValue={item.label} className="sv-menu-item" data-tone={item.tone}>
              {item.icon === undefined ? <span className="sv-menu-icon" /> : <Icon name={item.icon} className="sv-menu-icon" />}
              <span className="sv-menu-text">
                <Text slot="label" className="sv-menu-label">{item.label}</Text>
                {item.disabled === true && item.disabledReason !== undefined ? <Text slot="description" className="sv-menu-reason">{item.disabledReason}</Text> : null}
              </span>
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
