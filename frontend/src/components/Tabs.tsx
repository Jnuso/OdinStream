import type { ReactNode } from "react";

export default function Tabs<Id extends string>({ label, className, options, active, onChange, disabled }: {
  label: string;
  className: string;
  options: readonly { id: Id; label: ReactNode }[];
  active: Id | undefined;
  onChange: (id: Id) => void;
  disabled?: boolean;
}) {
  return <div className={className} role="group" aria-label={label}>
    {options.map(option => <button key={option.id} type="button" aria-pressed={active === option.id}
      className={active === option.id ? "active" : ""} disabled={disabled}
      onClick={() => onChange(option.id)}>{option.label}</button>)}
  </div>;
}
