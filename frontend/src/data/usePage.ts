import { useEffect, useState } from "react";
import type { createPageCache } from "./pageCache";

type Cache<T> = ReturnType<typeof createPageCache<T>>;
type Snapshot<T> = { cache: Cache<T>; data?: T; error?: Error };

/** Share a request across mounts. A late result may never replace another viewer or filter. */
export function usePage<T>(cache: Cache<T> | undefined, version = 0, recheckOnFocus = true) {
  const [value, setValue] = useState<Snapshot<T>>();
  const [attempt, setAttempt] = useState(0);
  const current = cache && value?.cache === cache ? value : undefined;
  const data = cache?.peek() ?? current?.data;
  useEffect(() => {
    if (!cache) return;
    let active = true;
    let running = false;
    function load() {
      if (!cache || running) return;
      running = true;
      cache.load().then(data => {
        if (active && cache.peek() === data) setValue({ cache, data });
      }, error => {
        if (active) setValue(previous => ({ cache, error, data: previous?.cache === cache ? previous.data : undefined }));
      }).finally(() => { running = false; });
    }
    function resume() {
      if (!document.hidden && navigator.onLine && cache?.peekFresh() === undefined) load();
    }
    load();
    if (recheckOnFocus) {
      document.addEventListener("visibilitychange", resume);
      window.addEventListener("online", resume);
    }
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [cache, version, attempt, recheckOnFocus]);
  return { data, error: current?.error, loading: !!cache && !data && !current?.error,
    retry: () => { cache?.invalidate(); setValue(undefined); setAttempt(n => n + 1); } };
}
