import { Component, type ReactNode } from "react";
import AccountLayout from "./AccountLayout";
import { DEMO_URL, isDemo } from "../data/demoMode";

export default class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <AccountLayout>
      <div className="account-status" role="alert">
        <h1>Something went wrong</h1>
        <p>We couldn’t display this page. Try loading it again.</p>
      </div>
      <div className="setup-actions">
        <button type="button" className="primary" onClick={() => window.location.reload()}>Reload page</button>
        {isDemo
          ? <a className="secondary" href="/tour.html">Watch the tour</a>
          : <a className="secondary" href={DEMO_URL}>Try the demo</a>}
      </div>
    </AccountLayout>;
  }
}
