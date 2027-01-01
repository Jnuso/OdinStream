import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../data/api";
import { cachedCatalog, peekCatalog, titleDetailsPath } from "../data/catalogCache";
import { viewingStatusLabels, type SavedEntry } from "../data/libraryCache";
import type { MediaType, Review } from "../data/social";
import type { CastCrewMember } from "../components/ActorPortrait";
import { saveRegion, savedRegion } from "../data/region";

type Title = {
  id: number;
  media_type: MediaType;
  name: string;
  release_date: string | null;
  overview: string;
  poster_path: string | null;
};
export type Availability = {
  region?: string; link: string | null; flatrate: string[]; rent: string[]; buy: string[]; available_regions?: string[];
  theatrical?: { status: "upcoming"; release_date: string } | { status: "in_theaters" };
};
export type Details = Title & {
  backdrop_path?: string | null;
  tmdb_vote_average?: number | null;
  runtime: number | null;
  series_status?: string;
  next_episode_air_date?: string | null;
  last_episode_to_air?: { season_number: number; episode_number: number } | null;
  genres: string[];
  seasons: { season_number: number; name: string; episode_count: number }[];
  availability: Availability;
  cast?: { id: number; name: string; profile_path: string | null; characters: string[] }[];
  creators?: CastCrewMember[];
  directors?: CastCrewMember[];
};
type LibraryCheck = { token: string; mediaType: MediaType; id: number; entry: SavedEntry | null; error?: string };
type ReviewPage = { items: Review[]; following?: { count: number; average: number | null } };

export function useTitleDetails(selection: { media_type: MediaType; id: number }) {
  // A regional availability change should not reload the entire title.
  const path = useMemo(() => titleDetailsPath(selection.media_type, selection.id), [selection.media_type, selection.id]);
  const [snapshot, setSnapshot] = useState<{ path: string; data?: Details; error?: Error }>();
  const [attempt, setAttempt] = useState(0);
  const current = snapshot?.path === path ? snapshot : undefined;
  const detail = peekCatalog<Details>(path) ?? current?.data ?? null;

  useEffect(() => {
    let active = true;
    cachedCatalog<Details>(path).then(data => {
      if (active) setSnapshot({ path, data });
    }, error => {
      if (active) setSnapshot({ path, error });
    });
    return () => { active = false; };
  }, [path, attempt]);

  const error = current?.error;
  const notFound = error instanceof ApiError && error.status === 404;
  return { detail, detailError: notFound ? "" : error?.message ?? "", notFound,
    retryDetails: () => { setSnapshot(undefined); setAttempt(value => value + 1); } };
}

export function useWatchRegion(detail: Details | null) {
  const [region, setRegion] = useState(savedRegion);
  const [regional, setRegional] = useState<{ title: string; data: Availability } | null>(null);
  const [availabilityError, setAvailabilityError] = useState("");
  const [availabilityRetry, setAvailabilityRetry] = useState(0);
  const titleKey = detail ? `${detail.media_type}/${detail.id}` : "";
  const regionalAvailability = regional?.title === titleKey ? regional.data : null;
  const availability = [regionalAvailability, detail?.availability]
    .find(option => option && (option.region ?? "US") === region) ?? null;
  const availableRegions = regionalAvailability?.available_regions ?? detail?.availability?.available_regions ?? [];

  useEffect(() => {
    if (!detail || (detail.availability?.region ?? "US") === region) return;
    const controller = new AbortController();
    api<Availability>(`/api/catalog/${detail.media_type}/${detail.id}/availability?region=${region}`, undefined, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRegional({ title: `${detail.media_type}/${detail.id}`, data }); })
      .catch(err => {
        if (!controller.signal.aborted) setAvailabilityError(err instanceof Error ? err.message : "Could not load watch options.");
      });
    return () => controller.abort();
  }, [detail, region, availabilityRetry]);

  return {
    region, availability, availableRegions, availabilityError,
    chooseRegion: (value: string) => { saveRegion(value); setAvailabilityError(""); setRegion(value); },
    retryAvailability: () => { setAvailabilityError(""); setAvailabilityRetry(value => value + 1); },
  };
}

export function useReviews(path: string | null, token: string | null, reloadKey: number) {
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const request = useMemo(() => ({ path, token, reloadKey, reviewAttempt }), [path, token, reloadKey, reviewAttempt]);
  const [result, setResult] = useState<{ request: typeof request; data?: ReviewPage; error?: string }>();

  useEffect(() => {
    if (!request.path || !request.token) return;
    const controller = new AbortController();
    api<ReviewPage>(request.path, request.token, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ request, data }); })
      .catch(err => {
        if (!controller.signal.aborted) {
          setResult({ request, error: err instanceof Error ? err.message : "Could not load reviews." });
        }
      });
    return () => controller.abort();
  }, [request]);

  // Never render another episode's result while this request is in flight.
  const current = result?.request === request ? result : undefined;
  return { reviews: current?.data ?? null, reviewError: current?.error ?? "", retryReviews: () => setReviewAttempt(value => value + 1) };
}

export function useLibraryEntry(detail: Details | null, token: string | null, onSaved?: () => void) {
  const [libraryCheck, setLibraryCheck] = useState<LibraryCheck | null>(null);
  const [libraryRetry, setLibraryRetry] = useState(0);
  const [mutation, setMutation] = useState<{ detail: Details; token: string; pending: boolean; message: string }>();
  const currentMutation = mutation?.detail === detail && mutation?.token === token ? mutation : undefined;
  const saving = mutation?.detail === detail && mutation.pending;
  const saveMessage = currentMutation?.message ?? "";
  const mutationGeneration = useRef(0);
  const pending = useRef(false);
  const currentToken = useRef(token);
  useLayoutEffect(() => { currentToken.current = token; }, [token]);
  const currentLibraryCheck = detail && libraryCheck?.token === token &&
    libraryCheck.mediaType === detail.media_type && libraryCheck.id === detail.id ? libraryCheck : null;
  const savedEntry = currentLibraryCheck?.entry;

  useEffect(() => () => { mutationGeneration.current += 1; }, [detail]);

  useEffect(() => {
    if (!detail || !token) return;
    const controller = new AbortController();
    const identity = { token, mediaType: detail.media_type, id: detail.id };
    async function checkLibrary() {
      try {
        let offset: number | null = 0;
        while (offset !== null) {
          const page: { items: SavedEntry[]; next_offset?: number | null } = await api(
            `/api/me/saved-titles?media_type=${identity.mediaType}&limit=50&offset=${offset}`, identity.token, { signal: controller.signal });
          if (controller.signal.aborted) return;
          const saved = page.items.find(item => item.media_type === identity.mediaType && item.tmdb_id === identity.id);
          if (saved) { setLibraryCheck({ ...identity, entry: saved }); return; }
          const nextOffset = page.next_offset ?? null;
          if (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset)) {
            throw new Error("Library pagination did not advance.");
          }
          offset = nextOffset;
        }
        if (!controller.signal.aborted) setLibraryCheck({ ...identity, entry: null });
      } catch {
        if (!controller.signal.aborted) setLibraryCheck({ ...identity, entry: null, error: "Could not check your library." });
      }
    }
    void checkLibrary();
    return () => controller.abort();
  }, [detail, token, libraryRetry]);

  async function saveStatus(status: string) {
    if (!token || !detail || !currentLibraryCheck || currentLibraryCheck.error || pending.current || savedEntry?.status === status) return;
    pending.current = true;
    const request = mutationGeneration.current;
    const mutationIdentity = { detail, token };
    setMutation({ ...mutationIdentity, pending: true, message: "" });
    try {
      const entry = savedEntry
        ? await api<SavedEntry>(`/api/me/saved-titles/${savedEntry.id}`, token, {
          method: "PATCH", body: JSON.stringify({ status }),
        })
        : await api<SavedEntry>("/api/me/saved-titles", token, {
          method: "POST", body: JSON.stringify({ media_type: detail.media_type, tmdb_id: detail.id, status }),
        });
      onSaved?.();
      if (request !== mutationGeneration.current) return;
      setMutation({ detail, token: currentToken.current ?? token, pending: false,
        message: savedEntry ? `Status changed to ${viewingStatusLabels[status]}.` : "Added to your watchlist." });
      if (currentToken.current === token) {
        setLibraryCheck({ token, mediaType: detail.media_type, id: detail.id,
          entry: { id: entry?.id ?? savedEntry?.id ?? "", media_type: detail.media_type, tmdb_id: detail.id, status } });
      } else {
        setLibraryCheck(null);
        setLibraryRetry(value => value + 1);
      }
    } catch (err) {
      if (request === mutationGeneration.current) {
        setMutation({ ...mutationIdentity, token: currentToken.current ?? token, pending: false,
          message: err instanceof Error ? err.message : "Could not save title." });
      }
    } finally {
      pending.current = false;
    }
  }

  function syncProgressStatus(status: string) {
    setLibraryCheck(check => check?.entry && check.token === token && check.entry.id === savedEntry?.id
      ? { ...check, entry: { ...check.entry, status } } : check);
    setMutation(previous => previous?.detail === detail && previous.token === token && !previous.pending
      ? { ...previous, message: "Status changed to " + viewingStatusLabels[status] + "." } : previous);
  }

  return { currentLibraryCheck, savedEntry, saving, saveMessage, saveStatus, syncProgressStatus, retryLibrary: () => {
    setLibraryCheck(null);
    setLibraryRetry(value => value + 1);
  } };
}
