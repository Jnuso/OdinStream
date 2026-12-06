import { useState, type ReactNode } from "react";
import { catalogImageUrl } from "../data/catalogCache";
import Modal from "./Modal";
import "./CatalogImagePreview.css";

export default function CatalogImagePreview({ name, path, kind, children }: {
  name: string;
  path?: string | null;
  kind: "poster" | "portrait";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!path) return children;

  const label = `${name} ${kind}`;
  const thumbnail = catalogImageUrl(path, "w342");
  return <>
    <button type="button" className="catalog-image-trigger" aria-label={`Enlarge ${label}`} aria-haspopup="dialog"
      onClick={event => {
        event.currentTarget.focus();
        setOpen(true);
      }}>
      {children}
      <span className="catalog-image-expand" aria-hidden="true">⤢</span>
    </button>
    {open && <Modal label={label} className="catalog-image-dialog" onClose={() => setOpen(false)}>
      <img alt={label} src={catalogImageUrl(path, kind === "poster" ? "w780" : "h632")}
        onError={event => {
          if (event.currentTarget.src !== thumbnail) event.currentTarget.src = thumbnail;
        }} />
    </Modal>}
  </>;
}
