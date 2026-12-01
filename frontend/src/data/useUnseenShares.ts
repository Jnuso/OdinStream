import { useEffect, useState } from "react";
import { fetchShares, type TitleShare } from "./titleShares";

export function useUnseenShares(token: string | null, viewerId: string, version: number) {
  const [snapshot, setSnapshot] = useState<{ viewerId: string; items: TitleShare[]; count: number }>();
  useEffect(() => {
    if (!token) return;
    const accessToken = token;
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const page = await fetchShares(accessToken, true, null, controller.signal);
        if (!controller.signal.aborted) setSnapshot({ viewerId, items: page.items ?? [], count: page.unseen_count ?? 0 });
      } catch {
        // The Inbox offers a retry if the service is unavailable.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const interval = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, viewerId, version]);
  return token && snapshot?.viewerId === viewerId ? snapshot : { items: [], count: 0 };
}
