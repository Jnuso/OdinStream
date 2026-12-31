import { createContext, useContext } from "react";
import type { TitleSummary } from "../data/social";
import type { Episode } from "../data/episodes";
import type { EpisodeBatch, EpisodeRef, LibraryItem, Play, TitleRef, WatchChanges } from "../data/tracking";

export type TrackingDialog =
  | { view: "select"; title: TitleSummary; season: number; episodes: Episode[]; watched: Set<string> }
  | { view: "batch"; title: TitleSummary; batch: EpisodeBatch }
  | { view: "preview" | "actions" | "episodes" | "rate"; title: TitleSummary }
  | { view: "saved" | "edit" | "delete"; title: TitleSummary; play: Play };

export type TrackingActions = {
  items: LibraryItem[];
  item: (title: TitleRef) => LibraryItem | undefined;
  pending: (title: TitleRef) => boolean;
  loading: boolean;
  error?: Error;
  retry: () => void;
  preview: (title: TitleSummary) => void;
  more: (title: TitleSummary) => void;
  edit: (title: TitleSummary, play: Play) => void;
  open: (dialog: TrackingDialog | null) => void;
  queue: (title: TitleSummary) => void;
  favorite: (title: TitleSummary) => void;
  hide: (title: TitleSummary) => void;
  log: (title: TitleSummary, episode?: EpisodeRef) => void;
  logBatch: (title: TitleSummary, batch: EpisodeBatch, undo?: boolean) => void;
  rate: (title: TitleSummary, rating: number | null) => void;
  save: (title: TitleSummary, play: Play, changes: WatchChanges) => void;
  remove: (title: TitleSummary, play: Play, undo: boolean) => void;
  why: (title: TitleRef) => string | undefined;
};

export const TrackingContext = createContext<TrackingActions | null>(null);

export function useTracking() {
  const state = useContext(TrackingContext);
  if (!state) throw new Error("Tracking controls need a TrackingProvider.");
  return state;
}
