import type { Key, ReactElement, ReactNode } from "react";
import {
  Tab as AriaTab,
  TabList as AriaTabList,
  TabPanel as AriaTabPanel,
  Tabs as AriaTabs,
} from "react-aria-components";
import { cx, domProps, type CommonProps } from "./props.js";

export interface TabsProps<K extends string> extends CommonProps {
  readonly selectedKey: K;
  readonly onSelectionChange: (key: K) => void;
  /** "manual" keeps arrow keys from activating lazily loaded panels. */
  readonly keyboardActivation?: "automatic" | "manual" | undefined;
  readonly children: ReactNode;
}

export function Tabs<K extends string>(props: TabsProps<K>): ReactElement {
  return (
    <AriaTabs
      {...domProps(props)}
      className={cx("sv-tabs", props.className)}
      selectedKey={props.selectedKey}
      onSelectionChange={(key: Key) => props.onSelectionChange(String(key) as K)}
      keyboardActivation={props.keyboardActivation ?? "automatic"}
    >
      {props.children}
    </AriaTabs>
  );
}

export interface TabListProps extends CommonProps {
  readonly size?: "page" | "compact" | undefined;
  readonly children: ReactNode;
  readonly end?: ReactNode | undefined;
}

export function TabList(props: TabListProps): ReactElement {
  return (
    <div className={cx("sv-tablist-row", props.className)} data-size={props.size ?? "page"}>
      <AriaTabList {...domProps(props)} className="sv-tablist">{props.children}</AriaTabList>
      {props.end === undefined ? null : <div className="sv-tablist-end">{props.end}</div>}
    </div>
  );
}

export interface TabProps extends CommonProps {
  readonly id: string;
  readonly badge?: ReactNode | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly children: ReactNode;
}

/** data-testid lands on the real tab element. */
export function Tab(props: TabProps): ReactElement {
  return (
    <AriaTab {...domProps(props)} id={props.id} className={cx("sv-tab", props.className)} isDisabled={props.isDisabled === true}>
      <span className="sv-tab-label">{props.children}</span>
      {props.badge === undefined ? null : <span className="sv-tab-badge">{props.badge}</span>}
    </AriaTab>
  );
}

export interface TabPanelProps extends CommonProps {
  readonly id: string;
  /** Keep the panel mounted while hidden, preserving control state. */
  readonly shouldForceMount?: boolean | undefined;
  readonly children: ReactNode;
}

export function TabPanel(props: TabPanelProps): ReactElement {
  return (
    <AriaTabPanel {...domProps(props)} id={props.id} className={cx("sv-tabpanel", props.className)} shouldForceMount={props.shouldForceMount === true}>
      {props.children}
    </AriaTabPanel>
  );
}
