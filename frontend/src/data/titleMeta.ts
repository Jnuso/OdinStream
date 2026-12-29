import type { Details } from "../pages/useTitlePageData";
import { formatYear, type TitleSummary } from "./social";
import { kind } from "./tracking";

export function titleMeta(title: TitleSummary, detail?: Details | null) {
  const count = detail?.seasons?.filter(s => s.season_number > 0).length;
  const runtime = detail?.runtime;
  const duration = runtime ? [Math.floor(runtime / 60) ? `${Math.floor(runtime / 60)}h` : "", runtime % 60 ? `${runtime % 60}m` : ""]
    .filter(Boolean).join(" ") : undefined;
  return [formatYear(title.release_date), detail?.genres?.[0], count ? `${count} season${count === 1 ? "" : "s"}`
    : duration || kind(title.media_type)].filter(Boolean).join("  ·  ");
}
