import { useEffect, useRef, type ReactNode } from "react";

export default function SettingsSection({ id, label, open, onToggle, badge, children }: {
  id: string; label: string; open: boolean; onToggle: () => void; badge?: ReactNode; children: ReactNode;
}) {
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) trigger.current?.focus({ preventScroll: true });
  }, [open]);
  return <details className="profile-setting" open={open} id={id}>
    <summary ref={trigger} aria-controls={`${id}-body`} onClick={event => {
      event.preventDefault();
      onToggle();
    }}>
      {label}{badge}<span className="profile-chevron" aria-hidden="true" />
    </summary>
    <div className="profile-setting-body" id={`${id}-body`}>{open && children}</div>
  </details>;
}
