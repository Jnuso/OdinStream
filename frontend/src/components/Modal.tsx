import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import closeIcon from "../assets/close.svg";

function keepTabInDialog(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const dialog = event.currentTarget;
  if (event.target instanceof Element && event.target.closest("dialog") !== dialog) return;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=true]",
  )).filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible");
  const first = controls[0];
  const last = controls.at(-1);
  const active = dialog.ownerDocument.activeElement;
  if (!first || !last) {
    event.preventDefault();
    return;
  }
  if (active === dialog || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export default function Modal({
  label,
  onClose,
  children,
  className,
  closeDisabled = false,
  initialFocus,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  closeDisabled?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    initialFocus?.current?.focus();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [initialFocus]);
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={label}
      onKeyDown={keepTabInDialog}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!closeDisabled) onClose();
      }}
      onClick={(event) => {
        if (!closeDisabled && event.target === event.currentTarget) onClose();
      }}
    >
      <button type="button" className="close" aria-label={`Close ${label}`} disabled={closeDisabled} onClick={onClose}>
        <img src={closeIcon} width="16" height="16" alt="" />
      </button>
      {children}
    </dialog>
  );
}
