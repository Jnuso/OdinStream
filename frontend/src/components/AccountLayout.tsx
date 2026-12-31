import type { ReactNode } from "react";
import { DEMO_URL } from "../data/demoMode";
import { useSlowLoading, wakingUpMessage } from "../data/useSlowLoading";
import BrandWordmark from "./BrandWordmark";
import "./AccountLayout.css";

export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <main className="onboarding-page">
      <div className="onboarding-content">
        <div className="onboarding-brand"><BrandWordmark large /></div>
        <section className="onboarding-panel">{children}</section>
      </div>
    </main>
  );
}

export function AccountStatus({ error = false, waking = false, onRetry, onSignOut }: {
  error?: boolean;
  waking?: boolean;
  onRetry?: () => void;
  onSignOut?: () => void;
}) {
  const slow = useSlowLoading(waking);
  const waitingForServer = waking && slow;
  return (
    <AccountLayout>
      <div className="account-status" role={error ? "alert" : "status"}>
        <span className={`account-status-indicator${error ? " is-error" : ""}`} aria-hidden="true">
          {error ? "!" : ""}
        </span>
        <h1>{error ? "We couldn’t open your account" : waitingForServer ? wakingUpMessage : "Getting your account ready"}</h1>
        <p>{error ? "Your account details couldn’t load. Please try again."
          : waitingForServer ? "The first request can take longer after a period of inactivity. We’ll continue automatically."
          : "One moment while we check your account details."}</p>
      </div>
      {error && <div className="setup-actions">
        <button className="primary" onClick={onRetry}>Try again</button>
        <button className="secondary" onClick={onSignOut}>Sign out</button>
      </div>}
      {(waitingForServer || error) && <p className="muted">
        <a className="link-action" href={DEMO_URL} target="_blank" rel="noreferrer">Explore the demo in a new tab</a>
      </p>}
    </AccountLayout>
  );
}
