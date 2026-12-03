import type { ReactElement, ReactNode, Ref } from "react";
import { cx, domProps, type CommonProps } from "./props.js";

export interface SettingRowProps extends CommonProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly control?: ReactNode | undefined;
  readonly testId?: string | undefined;
  readonly children?: ReactNode | undefined;
}

/** A flat settings row: text on the left, one control on the right, optional detail below. */
export function SettingRow(props: SettingRowProps): ReactElement {
  return (
    <div {...domProps(props)} {...(props.testId === undefined ? {} : { "data-testid": props.testId })} className={cx("sv-setting-row", props.className)}>
      <div className="sv-setting-main">
        <div className="sv-setting-text">
          <span className="sv-setting-title">{props.title}</span>
          {props.description === undefined ? null : <span className="sv-setting-description">{props.description}</span>}
        </div>
        {props.control === undefined ? null : <div className="sv-setting-control">{props.control}</div>}
      </div>
      {props.children === undefined ? null : <div className="sv-setting-detail">{props.children}</div>}
    </div>
  );
}

export function SettingGroup(props: CommonProps & { readonly title?: string | undefined; readonly meta?: ReactNode | undefined; readonly children: ReactNode }): ReactElement {
  return (
    <section {...domProps(props)} className={cx("sv-setting-group", props.className)}>
      {props.title === undefined && props.meta === undefined ? null : (
        <header className="sv-setting-group-header">
          {props.title === undefined ? null : <h2 className="sv-group-title">{props.title}</h2>}
          {props.meta === undefined ? null : <span className="sv-setting-group-meta">{props.meta}</span>}
        </header>
      )}
      <div className="sv-setting-group-rows">{props.children}</div>
    </section>
  );
}

export function PageToolbar(props: CommonProps & { readonly start?: ReactNode | undefined; readonly end?: ReactNode | undefined }): ReactElement {
  return (
    <div {...domProps(props)} className={cx("sv-page-toolbar", props.className)}>
      <div className="sv-page-toolbar-start">{props.start}</div>
      <div className="sv-page-toolbar-end">{props.end}</div>
    </div>
  );
}

export interface ScrollRegionProps extends CommonProps {
  /** Meaningful region name, exposed as data-region for acceptance and diagnostics. */
  readonly region: string;
  readonly children: ReactNode;
  readonly scrollRef?: Ref<HTMLDivElement> | undefined;
  readonly tabIndex?: number | undefined;
  readonly role?: string | undefined;
}

export function ScrollRegion(props: ScrollRegionProps): ReactElement {
  return (
    <div
      {...domProps(props)}
      ref={props.scrollRef}
      className={cx("sv-scroll", props.className)}
      data-testid="scroll-region"
      data-region={props.region}
      {...(props.tabIndex === undefined ? {} : { tabIndex: props.tabIndex })}
      {...(props.role === undefined ? {} : { role: props.role })}
    >
      {props.children}
    </div>
  );
}

export interface PaneProps extends CommonProps {
  readonly title?: string | undefined;
  readonly meta?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

/** A developer-tool pane: separated by a hairline, no card background. */
export function Pane(props: PaneProps): ReactElement {
  return (
    <section {...domProps(props)} className={cx("sv-pane", props.className)}>
      {props.title === undefined && props.actions === undefined ? null : <PaneHeader title={props.title} meta={props.meta} actions={props.actions} />}
      <div className="sv-pane-body">{props.children}</div>
    </section>
  );
}

export function PaneHeader(props: CommonProps & { readonly title?: string | undefined; readonly meta?: ReactNode | undefined; readonly actions?: ReactNode | undefined }): ReactElement {
  return (
    <header {...domProps(props)} className={cx("sv-pane-header", props.className)}>
      <div className="sv-pane-heading">
        {props.title === undefined ? null : <h3 className="sv-pane-title">{props.title}</h3>}
        {props.meta === undefined ? null : <span className="sv-pane-meta">{props.meta}</span>}
      </div>
      {props.actions === undefined ? null : <div className="sv-pane-actions">{props.actions}</div>}
    </header>
  );
}
