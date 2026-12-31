import type { Period, Statistics } from "../data/statistics";
import { calendarDay } from "../data/episodes";
import { average, lookup, timeline, type Journal } from "./journal";

const total = (rows: { minutes: number | null }[]) => rows.reduce((n, row) => n + (row.minutes ?? 0), 0);
const scores = (rows: { rating: number | null }[]) => rows.flatMap(row => row.rating == null ? [] : [row.rating]);

// Mirror the private journal’s calendar grouping, using the demo visitor’s local day.
export function sampleStatistics(state: Journal, period: Period, now = new Date()): Statistics {
  const today = calendarDay(now);
  const month = (offset: number) => calendarDay(new Date(now.getFullYear(), now.getMonth() + offset, 1));
  const entries = timeline(state).map(play => ({
    ...play, date: play.watched_at ? calendarDay(new Date(play.watched_at)) : null, title: lookup(play.tmdb_id),
  }));
  const monday = new Date(now);
  monday.setDate(now.getDate() - (now.getDay() + 6) % 7);
  const first = { week: calendarDay(monday), month: month(0), year: today.slice(0, 4) + "-01-01",
    all: entries.map(row => row.date || today).sort()[0] ?? today }[period];
  const rows = entries.filter(e => e.date ? e.date >= first && e.date <= today : period === "all");
  const ratings = scores(rows);
  const best = rows.find(e => e.rating === Math.max(...ratings));
  const top = best && best.rating != null ? { ...best.title, rating: best.rating, season_number: best.season_number,
    episode_number: best.episode_number } : null;
  const trend = [-3, -2, -1, 0].map(offset => {
    const start = month(offset);
    return { start, minutes: total(entries.filter(e => e.date?.startsWith(start.slice(0, 7)) &&
      Number(e.date.slice(-2)) <= now.getDate())) };
  });
  const hours = [];
  const cursor = new Date((period === "all" ? first.slice(0, 4) + "-01-01" : first) + "T12:00:00");
  while (calendarDay(cursor) <= today) {
    const start = calendarDay(cursor);
    if (period === "all") cursor.setFullYear(cursor.getFullYear() + 1);
    else if (period === "year") cursor.setMonth(cursor.getMonth() + 1);
    else cursor.setDate(cursor.getDate() + (period === "week" ? 1 : 7));
    const end = calendarDay(cursor);
    hours.push({ start, minutes: total(rows.filter(e => e.date && e.date >= start && e.date < end)) });
  }
  const genres = [...new Set(rows.map(e => e.title.genre))].map(name => {
    const group = rows.filter(e => e.title.genre === name);
    return { name, plays: group.length, minutes: total(group), rating: average(scores(group)) };
  }).sort((a, b) => b.plays - a.plays);
  const actors = new Map<number, Statistics["actors"][number]>();
  for (const { title } of rows) for (const member of title.cast ?? []) {
    actors.set(member.id, { ...member, plays: 1 + (actors.get(member.id)?.plays ?? 0) });
  }
  const bins = ratings.map(value => Math.min(19, Math.floor(value * 2)));
  const distribution = [];
  for (let i = Math.min(...bins); i <= Math.max(...bins); i++) {
    distribution.push({ from: i / 2, count: bins.filter(b => b === i).length });
  }
  const movies = rows.filter(e => e.media_type === "movie").length;
  return { period, first, today, movies, episodes: rows.length - movies, minutes: total(rows),
    rewatches: rows.filter(e => e.rewatch).length, unknown_dates: entries.filter(e => !e.date).length,
    unknown_runtimes: rows.filter(e => !e.minutes).length, rating: average(ratings), rated: ratings.length, top,
    trend, hours, genres, distribution, actors: [...actors.values()].sort((a, b) => b.plays - a.plays) };
}
