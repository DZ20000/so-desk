import type { ReactElement, ReactNode } from "react";
import { dismissNotice, useNotices } from "../state/notify.js";
import { IconButton } from "./Button.js";
import { Icon, type IconName } from "./Icon.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

type Tone = "info" | "success" | "warning" | "error";
const TONE_ICON: Readonly<Record<Tone, IconName>> = { info: "info", success: "check", warning: "warning", error: "error" };

export interface InfoBarProps extends CommonProps {
  readonly tone: Tone;
  readonly title?: string | undefined;
  readonly action?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

export function InfoBar(props: InfoBarProps): ReactElement {
  return (
    <div {...domProps(props)} className={cx("sv-infobar", props.className)} data-tone={props.tone} role={props.tone === "error" ? "alert" : "status"}>
      <Icon name={TONE_ICON[props.tone]} className="sv-infobar-icon" />
      <div className="sv-infobar-text">
        {props.title === undefined ? null : <strong className="sv-infobar-title">{props.title}</strong>}
        {props.children === undefined ? null : <span className="sv-infobar-body">{props.children}</span>}
      </div>
      {props.action === undefined ? null : <div className="sv-infobar-action">{props.action}</div>}
    </div>
  );
}

export interface EmptyStateProps extends CommonProps {
  readonly icon?: IconName | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode | undefined;
}

export function EmptyState(props: EmptyStateProps): ReactElement {
  return (
    <div {...domProps(props)} className={cx("sv-empty", props.className)}>
      {props.icon === undefined ? null : <Icon name={props.icon} size={20} className="sv-empty-icon" />}
      <p className="sv-empty-title">{props.title}</p>
      {props.description === undefined ? null : <p className="sv-empty-description">{props.description}</p>}
      {props.action === undefined ? null : <div className="sv-empty-action">{props.action}</div>}
    </div>
  );
}

export function Skeleton({ lines = 3, className }: { readonly lines?: number | undefined; readonly className?: string | undefined }): ReactElement {
  const t = uiMessages.useT();
  return (
    <div className={cx("sv-skeleton", className)}>
      <span className="sv-visually-hidden" role="status">{t("ui.loading")}</span>
      {Array.from({ length: lines }, (_, index) => <span key={index} className="sv-skeleton-line" aria-hidden="true" />)}
    </div>
  );
}

export type StatusKind = "live" | "attention" | "failed" | "blocked" | "unfinished" | "history" | "activity" | "ok" | "warning" | "error" | "neutral";

/** A small state shape; meaning is always also given in text by the caller or through `label`. */
export function StatusGlyph({ kind, label, className }: { readonly kind: StatusKind; readonly label?: string | undefined; readonly className?: string | undefined }): ReactElement {
  const icon: IconName | null = kind === "attention" ? "flag" : kind === "failed" ? "error" : kind === "blocked" ? "pause" : null;
  return (
    <span className={cx("sv-status", className)} data-kind={kind} {...(label === undefined ? { "aria-hidden": true } : {})}>
      {icon === null ? <span className="sv-status-shape" /> : <Icon name={icon} className="sv-status-icon" />}
      {label === undefined ? null : <span className="sv-visually-hidden">{label}</span>}
    </span>
  );
}

export function Badge({ tone = "neutral", children, className }: { readonly tone?: "neutral" | "attention" | "danger" | "info" | undefined; readonly children: ReactNode; readonly className?: string | undefined }): ReactElement {
  return <span className={cx("sv-badge", className)} data-tone={tone}>{children}</span>;
}

export function LevelChip({ level, className }: { readonly level: "L1" | "L2" | "L3" | "L4"; readonly className?: string | undefined }): ReactElement {
  return <span className={cx("sv-level", className)} data-level={level}>{level}</span>;
}

/** Notifications from `notify()`, shown at the top of the content plane, never over the composer. */
export function ToastRegion(): ReactElement {
  const notices = useNotices();
  const t = uiMessages.useT();
  return (
    <div className="sv-toast-region" aria-live="polite">
      {notices.map((notice) => (
        <div key={notice.id} className="sv-toast" data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.tone === "error" ? <Icon name="error" className="sv-toast-icon" /> : null}
          <span className="sv-toast-text">
            <span>{notice.message}</span>
            {notice.detail === undefined ? null : <span className="sv-toast-detail">{notice.detail}</span>}
          </span>
          <IconButton icon="dismiss" size="sm" label={t("ui.toast.dismiss")} onPress={() => dismissNotice(notice.id)} />
        </div>
      ))}
    </div>
  );
}
