import { useState, type ReactNode } from "react";
import Modal from "./Modal";
import "./ImagePreview.css";

export default function ImagePreview({ label, src, fallbackSrc, dialogClassName, children }: {
  label: string;
  src: string;
  fallbackSrc?: string;
  dialogClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="image-preview-trigger" aria-label={`Enlarge ${label}`} aria-haspopup="dialog"
      onClick={event => {
        event.currentTarget.focus();
        setOpen(true);
      }}>
      {children}
      <span className="image-preview-expand" aria-hidden="true">⤢</span>
    </button>
    {open && <Modal label={label} className={`image-preview-dialog ${dialogClassName ?? ""}`} onClose={() => setOpen(false)}>
      <img alt={label} src={src} onError={event => {
        if (fallbackSrc && event.currentTarget.src !== fallbackSrc) event.currentTarget.src = fallbackSrc;
      }} />
    </Modal>}
  </>;
}
