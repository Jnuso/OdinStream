import { useEffect, useRef, type ReactNode, type RefObject } from "react";

export default function OverflowMenu({ menuRef, className, label, summaryClassName, summary, keepOpen, children }: {
  menuRef: RefObject<HTMLDetailsElement | null>;
  className: string;
  label: string;
  summaryClassName?: string;
  summary: ReactNode;
  keepOpen?: boolean;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!keepOpen && menuRef.current?.open && !menuRef.current.contains(event.target as Node)) {
        menuRef.current.open = false;
      }
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [keepOpen, menuRef]);
  return <details className={className} ref={menuRef} onKeyDown={event => {
    if (event.key !== "Escape" || keepOpen || !menuRef.current?.open) return;
    event.stopPropagation();
    menuRef.current.open = false;
    trigger.current?.focus();
  }}>
    <summary ref={trigger} className={summaryClassName} aria-label={label}>{summary}</summary>
    {children}
  </details>;
}
