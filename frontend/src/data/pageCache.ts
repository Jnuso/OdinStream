const FRESH_MS = 30_000;

export function createPageCache<T>(fetchPage: () => Promise<T>, freshMs = FRESH_MS) {
  let snapshot: { page: T; fetchedAt: number } | undefined;
  let pending: Promise<T> | undefined;
  const peekFresh = () => snapshot && Date.now() - snapshot.fetchedAt < freshMs ? snapshot.page : undefined;

  return {
    peek: () => snapshot?.page,
    peekFresh,
    load(): Promise<T> {
      const fresh = peekFresh();
      if (fresh !== undefined) return Promise.resolve(fresh);
      if (pending) return pending;
      const request = fetchPage()
        .then(page => {
          if (pending === request) snapshot = { page, fetchedAt: Date.now() };
          return page;
        })
        .finally(() => {
          if (pending === request) pending = undefined;
        });
      pending = request;
      return request;
    },
    invalidate() {
      snapshot = undefined;
      pending = undefined;
    },
    // A single changed row must not extend the lifetime of all the other rows
    // or overwrite a full refresh that is already in progress.
    update(apply: (page: T) => T) {
      if (!snapshot || pending || peekFresh() === undefined) return false;
      snapshot = { ...snapshot, page: apply(snapshot.page) };
      return true;
    },
    store(page: T) {
      pending = undefined;
      snapshot = { page, fetchedAt: Date.now() };
    },
  };
}

/** A bounded per-session group of independently refreshable pages. */
export function createPageGroup<T>(load: (key: string) => Promise<T>, limit: number, freshMs?: number) {
  const entries = new Map<string, ReturnType<typeof createPageCache<T>>>();
  return {
    get(key: string) {
      const entry = entries.get(key) ?? createPageCache(() => load(key), freshMs);
      entries.delete(key);
      entries.set(key, entry);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
      return entry;
    },
    invalidate(key?: string) {
      if (key !== undefined) entries.get(key)?.invalidate();
      else for (const entry of entries.values()) entry.invalidate();
    },
  };
}
