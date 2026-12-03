import type { ReactElement, ReactNode } from "react";
import { Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { IconButton } from "./Button.js";
import { cx, domProps, type CommonProps } from "./props.js";
import { uiMessages } from "./messages.js";

export interface DialogProps extends CommonProps {
  readonly title: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly footer?: ReactNode | undefined;
  /** Prevent closing by Escape or outside press while an operation is in flight. */
  readonly isDismissable?: boolean | undefined;
  readonly children: ReactNode;
}

export function Dialog(props: DialogProps): ReactElement {
  const dismissable = props.isDismissable ?? true;
  return (
    <ModalOverlay className="sv-modal-overlay" isOpen={props.isOpen} onOpenChange={props.onOpenChange} isDismissable={dismissable} isKeyboardDismissDisabled={!dismissable}>
      <Modal className="sv-modal">
        <AriaDialog {...domProps(props)} className={cx("sv-dialog", props.className)}>
          <Heading slot="title" className="sv-dialog-title">{props.title}</Heading>
          <div className="sv-dialog-body">{props.children}</div>
          {props.footer === undefined ? null : <footer className="sv-dialog-footer">{props.footer}</footer>}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

export interface DrawerProps extends CommonProps {
  /** Hook on the existing header close control, never a second test-only button. */
  readonly closeButtonTestId?: string | undefined;
  readonly title: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly steps?: string | undefined;
  readonly footer?: ReactNode | undefined;
  readonly isDismissable?: boolean | undefined;
  readonly children: ReactNode;
}

/** A right-side modal panel for configuration; focus is contained and returned on close. */
export function Drawer(props: DrawerProps): ReactElement {
  const t = uiMessages.useT();
  const dismissable = props.isDismissable ?? true;
  return (
    <ModalOverlay className="sv-modal-overlay" data-kind="drawer" isOpen={props.isOpen} onOpenChange={props.onOpenChange} isDismissable={dismissable} isKeyboardDismissDisabled={!dismissable}>
      <Modal className="sv-drawer-modal">
        <AriaDialog {...domProps(props)} className={cx("sv-drawer", props.className)}>
          {({ close }) => (
            <>
              <header className="sv-drawer-header">
                <Heading slot="title" className="sv-drawer-title">{props.title}</Heading>
                <IconButton icon="dismiss" label={t("ui.dialog.close")} data-testid={props.closeButtonTestId} onPress={close} isDisabled={!dismissable} />
              </header>
              {props.steps === undefined ? null : <p className="sv-drawer-steps">{props.steps}</p>}
              <div className="sv-drawer-body">{props.children}</div>
              {props.footer === undefined ? null : <footer className="sv-drawer-footer">{props.footer}</footer>}
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
