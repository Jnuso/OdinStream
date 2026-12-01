"""Select a bounded set of title seeds from the viewer's own activity."""

from __future__ import annotations

from dataclasses import dataclass, field
from math import inf
from typing import Iterable, NamedTuple, Sequence

MAX_FAVORITE_SEEDS = 3
MAX_ACTIVITY_SEEDS = 2
MAX_RECENT_RATINGS = 20
LOW_RATING_PENALTY = 2
DIVERSITY_LOOKAHEAD = 5
POPULAR_MEDIA_RUN_LENGTH = 3

TitleKey = tuple[str, int]


def _usable_popularity(value: object) -> int | float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < inf:
        return value
    return None


class Reason(NamedTuple):
    label: str | None
    kind: str


@dataclass(frozen=True)
class TitleSeed:
    key: TitleKey
    reason: Reason
    genre_ids: frozenset[int] = frozenset()
    direct_points: int = 6


class TitleMatch(NamedTuple):
    seed: TitleSeed
    direct: bool
    genre_ids: frozenset[int]


class TitleEvidence(NamedTuple):
    points: int
    strongest: TitleMatch | None
    strongest_points: int
    has_direct_match: bool


@dataclass
class Candidate:
    key: TitleKey
    item: dict
    genre_ids: set[int] = field(default_factory=set)
    related_seeds: set[int] = field(default_factory=set)
    score: int = 0
    reason: Reason | None = None
    reason_group: tuple[str, int] | None = None
    reason_priority: tuple[int, bool, bool] = (0, False, False)
    collection_id: int | None = None
    has_direct_title_match: bool = False

    @property
    def popularity(self) -> float:
        return _usable_popularity(self.item.get("popularity")) or 0.0

    @property
    def diversity_group(self) -> tuple[str, int] | None:
        if self.collection_id is not None:
            return "collection", self.collection_id
        return self.reason_group

    def ranking_key(self, evidence: TitleEvidence | None = None, *, penalty: int = 0) -> tuple[int, bool, float, TitleKey]:
        score = self.score - penalty
        direct_match = self.has_direct_title_match
        if evidence is not None:
            score += evidence.points
            direct_match |= evidence.has_direct_match
        return -score, not direct_match, -self.popularity, self.key

    def merge_catalog_item(self, item: dict, *, prefer_incoming: bool = False) -> None:
        primary, secondary = (item, self.item) if prefer_incoming else (self.item, item)
        date_key = "release_date" if self.key[0] == "movie" else "first_air_date"
        missing = {}
        for field in ("poster_path", "overview", date_key):
            value = primary.get(field)
            fallback = secondary.get(field)
            if (not isinstance(value, str) or not value.strip()) and isinstance(fallback, str) and fallback.strip():
                missing[field] = fallback
        if _usable_popularity(primary.get("popularity")) is None:
            popularity = _usable_popularity(secondary.get("popularity"))
            if popularity is not None:
                missing["popularity"] = popularity
        # Source items may belong to the shared catalog cache.
        self.item = primary | missing if missing else primary

    def record_collection(self, details: dict) -> None:
        collection = details.get("belongs_to_collection")
        if self.key[0] == "movie" and isinstance(collection, dict):
            collection_id = collection.get("id")
            if type(collection_id) is int and collection_id > 0:
                self.collection_id = collection_id

    def add_signal(self, points: int, reason: Reason, *, group: tuple[str, int] | None = None,
                   direct: bool = False) -> None:
        self.score += points
        priority = (points, direct, group is not None)
        if points > 0 and priority > self.reason_priority:
            self.reason = reason
            self.reason_group = group
            self.reason_priority = priority

    def add_title_matches(self, matches: list[TitleMatch], seed_ratings: dict[TitleKey, int | None],
                          candidate_audience: int | None) -> None:
        evidence = score_title_evidence(matches, seed_ratings, candidate_audience)
        self.has_direct_title_match |= evidence.has_direct_match
        match = evidence.strongest
        if match is not None:
            self.add_signal(evidence.strongest_points, match.seed.reason, group=match.seed.key, direct=match.direct)
            self.score += evidence.points - evidence.strongest_points


def order_candidates(candidates: Iterable[Candidate], limit: int, *,
                     previous_picks: Sequence[Candidate] = ()) -> list[Candidate]:
    ranked = sorted(candidates, key=Candidate.ranking_key)
    picks = list(previous_picks)
    start = len(picks)
    while ranked and len(picks) < start + limit:
        best = ranked[0]
        group = best.diversity_group
        person = best.reason_group
        alternative = 0
        if len(picks) >= 2:
            repeat_group = group is not None and group == picks[-1].diversity_group == picks[-2].diversity_group
            repeat_person = (person is not None and person[0] == "person"
                             and person == picks[-1].reason_group == picks[-2].reason_group)
        else:
            repeat_group = repeat_person = False

        if repeat_group or repeat_person:
            # A large filmography can put all other sources beyond the normal lookahead.
            stop = len(ranked) if repeat_person else DIVERSITY_LOOKAHEAD + 1
            minimum_score = max(1, best.score - 1) if repeat_person else best.score
            for index, candidate in enumerate(ranked[1:stop], start=1):
                if candidate.score < minimum_score:
                    break
                if repeat_group and candidate.diversity_group == group:
                    continue
                if repeat_person and candidate.reason_group == person:
                    continue
                if candidate.diversity_group or (repeat_person and candidate.reason):
                    alternative = index
                    break
        if not alternative and best.score == 0 and best.reason is None and len(picks) >= POPULAR_MEDIA_RUN_LENGTH:
            media_type = best.key[0]
            if all(pick.score == 0 and pick.reason is None and pick.key[0] == media_type
                   for pick in picks[-POPULAR_MEDIA_RUN_LENGTH:]):
                alternative = next((index for index, candidate in enumerate(ranked[1:], start=1)
                                    if candidate.score == 0 and candidate.reason is None
                                    and candidate.key[0] != media_type), 0)
        picks.append(ranked.pop(alternative))
    return picks[start:]


def title_key(row: dict) -> TitleKey:
    return row["media_type"], row["tmdb_id"]


def title_matches(candidate: Candidate, seeds: list[TitleSeed]) -> list[TitleMatch]:
    matches = []
    for index, seed in enumerate(seeds):
        if candidate.key[0] != seed.key[0]:
            continue
        direct = index in candidate.related_seeds
        shared_genres = seed.genre_ids & candidate.genre_ids
        if direct or shared_genres:
            matches.append(TitleMatch(seed, direct, shared_genres))
    return matches


def select_title_seeds(favorites: list[dict], ratings: list[dict], library: list[dict]) -> tuple[list[TitleSeed], list[TitleKey]]:
    explicit_titles = {title_key(row) for row in ratings}
    explicit_titles.update(title_key(row) for row in favorites)
    recent_ratings = ratings[:MAX_RECENT_RATINGS]
    lower_rated = {title_key(row) for row in ratings if row["rating"] <= 2}
    favorite_seeds = [
        TitleSeed(title_key(row), Reason(row["name"], "favorite_title"), frozenset(row["genre_ids"]))
        for row in favorites if title_key(row) not in lower_rated
    ][:MAX_FAVORITE_SEEDS]
    activity_seeds = [
        TitleSeed(title_key(row), Reason(row["title_name"], "high_rating"))
        for row in recent_ratings if row["rating"] >= 4
    ]

    recent = sorted(library, key=lambda row: (str(row.get("recent_episode_at") or row.get("updated_at") or ""),
                                              title_key(row)), reverse=True)
    implicit_activity = [row for row in recent if title_key(row) not in explicit_titles]
    activity_seeds.extend(TitleSeed(title_key(row), Reason(None, "viewing_history"), direct_points=3)
                          for row in implicit_activity if row.get("status") in ("watched", "completed")
                          or (row.get("status") == "watching" and row.get("recent_episode_at")))
    activity_seeds.extend(TitleSeed(title_key(row), Reason(None, "watchlist"), direct_points=2)
                          for row in implicit_activity if row.get("status") == "watchlist")

    seen = {seed.key for seed in favorite_seeds}
    chosen_activity = []
    for seed in activity_seeds:
        if seed.key in seen:
            continue
        chosen_activity.append(seed)
        seen.add(seed.key)
        if len(chosen_activity) == MAX_ACTIVITY_SEEDS:
            break

    low_ratings = [title_key(row) for row in recent_ratings if row["rating"] <= 2]
    dropped = [title_key(row) for row in implicit_activity if row.get("status") == "dropped"]
    negative_by_media: dict[str, TitleKey] = {}
    for key in [*low_ratings, *dropped]:
        negative_by_media.setdefault(key[0], key)
    return [*favorite_seeds, *chosen_activity], list(negative_by_media.values())


def title_match_strength(match: TitleMatch, seed_audience: int | None,
                         candidate_audience: int | None) -> int:
    if seed_audience is not None and candidate_audience is not None and abs(seed_audience - candidate_audience) == 2:
        return 0
    same_audience = seed_audience is not None and seed_audience == candidate_audience
    return (match.seed.direct_points if match.direct else 0) + len(match.genre_ids) + int(same_audience)


def score_title_evidence(matches: list[TitleMatch], seed_ratings: dict[TitleKey, int | None],
                         candidate_audience: int | None) -> TitleEvidence:
    shared_genres: set[int] = set()
    direct_points = 0
    same_audience = False
    strongest = None
    strongest_priority = (0, False)
    for match in matches:
        seed_audience = seed_ratings.get(match.seed.key)
        strength = title_match_strength(match, seed_audience, candidate_audience)
        if not strength:
            continue
        shared_genres.update(match.genre_ids)
        if match.direct:
            direct_points += match.seed.direct_points
        same_audience |= seed_audience is not None and seed_audience == candidate_audience
        priority = (strength, match.direct)
        if priority > strongest_priority:
            strongest = match
            strongest_priority = priority
    return TitleEvidence(direct_points + len(shared_genres) + int(same_audience), strongest, strongest_priority[0],
                         bool(direct_points))
