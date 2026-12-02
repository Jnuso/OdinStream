import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../data/api";
import { cachedCatalog } from "../data/catalogCache";
import { viewingStatusLabels, type SavedEntry } from "../data/libraryCache";
import type { MediaType, Review } from "../data/social";
import type { CastCrewMember } from "./CastCrewPage";

type Title = {
  id: number;
  media_type: MediaType;
  name: string;
  release_date: string | null;
  overview: string;
  poster_path: string | null;
};
export type Details = Title & {
  runtime: number | null;
  series_status?: string;
  genres: string[];
  seasons: { season_number: number; name: string; episode_count: number }[];
  availability: { link: string | null; flatrate: string[]; rent: string[]; buy: string[] };
  cast?: { id: number; name: string; profile_path: string | null; characters: string[] }[];
  creators?: CastCrewMember[];
  directors?: CastCrewMember[];
};
type LibraryCheck = { token: string; mediaType: MediaType; id: number; entry: SavedEntry | null; error?: string };
type ReviewPage = { items: Review[]; following?: { count: number; average: number | null } };

export function useTitleDetails(selection: { media_type: MediaType; id: number }) {
  const [detail, setDetail] = useState<Details | null>(null);
  const [detailError, setDetailError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [detailRetry, setDetailRetry] = useState(0);
  const detailRequest = useRef(0);

  useEffect(() => {
    const request = ++detailRequest.current;
    cachedCatalog<Details>(`/api/catalog/${selection.media_type}/${selection.id}`)
      .then(data => { if (request === detailRequest.current) setDetail(data); })
      .catch(err => {
        if (request !== detailRequest.current) return;
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setDetailError(err instanceof Error ? err.message : "Could not load title details.");
      });
    return () => { detailRequest.current += 1; };
  }, [selection.media_type, selection.id, detailRetry]);

  return { detail, detailError, notFound, retryDetails: () => {
    setDetailError("");
    setDetailRetry(value => value + 1);
  } };
}

export function useTitleReviews(detail: Details | null, token: string | null, reloadKey: number) {
  const [reviews, setReviews] = useState<ReviewPage | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [reviewAttempt, setReviewAttempt] = useState(0);

  useEffect(() => {
    if (!detail || !token) return;
    const controller = new AbortController();
    setReviewError("");
    api<ReviewPage>(`/api/titles/${detail.media_type}/${detail.id}/posts`, token, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setReviews(data); })
      .catch(err => { if (!controller.signal.aborted) setReviewError(err instanceof Error ? err.message : "Could not load reviews."); });
    return () => controller.abort();
  }, [detail, token, reloadKey, reviewAttempt]);

  return { reviews, reviewError, retryReviews: () => setReviewAttempt(value => value + 1) };
}

export function useLibraryEntry(detail: Details | null, token: string | null, onSaved?: () => void) {
  const [libraryCheck, setLibraryCheck] = useState<LibraryCheck | null>(null);
  const [libraryRetry, setLibraryRetry] = useState(0);
  const [mutation, setMutation] = useState<{ detail: Details; token: string; pending: boolean; message: string }>();
  const currentMutation = mutation?.detail === detail && mutation?.token === token ? mutation : undefined;
  const saving = currentMutation?.pending ?? false;
  const saveMessage = currentMutation?.message ?? "";
  const mutationGeneration = useRef(0);
  const currentLibraryCheck = detail && libraryCheck?.token === token &&
    libraryCheck.mediaType === detail.media_type && libraryCheck.id === detail.id ? libraryCheck : null;
  const savedEntry = currentLibraryCheck?.entry;

  useEffect(() => () => { mutationGeneration.current += 1; }, [detail, token]);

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
          offset = page.next_offset ?? null;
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
    if (!token || !detail || !currentLibraryCheck || currentLibraryCheck.error || saving || savedEntry?.status === status) return;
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
      setMutation({ ...mutationIdentity, pending: false,
        message: savedEntry ? `Status changed to ${viewingStatusLabels[status]}.` : "Added to your watchlist." });
      setLibraryCheck({ token, mediaType: detail.media_type, id: detail.id,
        entry: { id: entry?.id ?? savedEntry?.id ?? "", media_type: detail.media_type, tmdb_id: detail.id, status } });
    } catch (err) {
      if (request === mutationGeneration.current) {
        setMutation({ ...mutationIdentity, pending: false, message: err instanceof Error ? err.message : "Could not save title." });
      }
    }
  }

  return { currentLibraryCheck, savedEntry, saving, saveMessage, saveStatus, retryLibrary: () => {
    setLibraryCheck(null);
    setLibraryRetry(value => value + 1);
  } };
}
