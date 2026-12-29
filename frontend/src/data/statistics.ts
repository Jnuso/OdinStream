import type { TitleSummary } from "./social";

export const periods = { month: "This month", week: "This week", year: "This year", all: "All time" };
export type Period = keyof typeof periods;
export type TimePoint = { start: string; minutes: number };
export type Statistics = {
  period: Period; first: string; today: string; episodes: number; movies: number; rewatches: number;
  minutes: number; unknown_dates: number; unknown_runtimes: number; rated: number; rating: number | null;
  top: (Omit<TitleSummary, "overview"> & { rating: number; season_number: number | null; episode_number: number | null }) | null;
  hours: TimePoint[]; trend: TimePoint[];
  genres: { name: string; plays: number; minutes: number; rating: number | null }[];
  distribution: { from: number; count: number }[];
  actors: { id: number; name: string; profile_path: string | null; plays: number }[];
};
