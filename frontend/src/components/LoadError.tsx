import type { ReactNode } from "react";

export default function LoadError({ message, retry, label = "Try again" }: {
  message: ReactNode; retry: () => void; label?: string;
}) {
  return <div role="alert">
    <p className="form-error">{message}</p>
    <button type="button" className="secondary" onClick={retry}>{label}</button>
  </div>;
}
