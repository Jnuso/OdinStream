import { useEffect, useRef, type ReactNode } from "react";
import closeIcon from "../assets/close.svg";

export default function Modal({
  label,
  onClose,
  children,
  className,
  closeDisabled = false,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  closeDisabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={label}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!closeDisabled) onClose();
      }}
      onClick={(event) => {
        if (!closeDisabled && event.target === event.currentTarget) onClose();
      }}
    >
      <button className="close" aria-label={`Close ${label}`} disabled={closeDisabled} onClick={onClose}>
        <img src={closeIcon} width="16" height="16" alt="" />
      </button>
      {children}
    </dialog>
  );
}
