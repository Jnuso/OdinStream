"""Compare the current recommendation engine with the pinned develop snapshot offline."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from math import log2
from pathlib import Path
from statistics import mean
from subprocess import CalledProcessError, run
from threading import Lock
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from app import recommendations
from app.auth import AuthenticatedUser
from app.errors import APIError
from app.recommendation_signals import MAX_RECENT_RATINGS
from app.settings import Settings

BASELINE = "af92be47ce71e904d27d0694401013624ec650e4"
UPSTREAM_CALL_BUDGET = 16
TitleKey = tuple[str, int]


@dataclass(frozen=True)
class Title:
    key: TitleKey
    popularity: int
    genres: tuple[int, ...] = (18,)
    votes: int = 100
    subscription: bool = False
    audience_rating: str | None = None

    @property
    def name(self) -> str:
        return f"{self.key[0].capitalize()} {self.key[1]}"

    def summary(self) -> dict:
        media_type, title_id = self.key
        return {"id": title_id, "media_type": media_type, "genre_ids": list(self.genres),
                "popularity": self.popularity, "vote_count": self.votes,
                "title" if media_type == "movie" else "name": self.name}


@dataclass(frozen=True)
class Scenario:
    name: str
    catalog: tuple[Title, ...]
    relevant: dict[TitleKey, int]
    trending: tuple[TitleKey, ...] = ()
    genres: tuple[str, ...] = ()
    favorites: tuple[TitleKey, ...] = ()
    watched: tuple[TitleKey, ...] = ()
    watching: tuple[TitleKey, ...] = ()
    ratings: dict[TitleKey, float] = field(default_factory=dict)
    related: dict[TitleKey, tuple[TitleKey, ...]] = field(default_factory=dict)
    people: tuple[int, ...] = ()
    credits: dict[int, tuple[TitleKey, ...]] = field(default_factory=dict)
    streaming_only: bool = False
    failed_paths: frozenset[str] = frozenset()
    limit: int = 3
    expected_status: int = 200
    minimum_picks: int | None = None
    minimum_ndcg: float = 0.90


def scenarios() -> list[Scenario]:
    movie, seen, related, other_tv = ("movie", 101), ("movie", 102), ("movie", 103), ("tv", 101)
    liked, disliked = ("movie", 1), ("movie", 2)
    everyday = (Title(movie, 90, subscription=True), Title(seen, 100), Title(related, 70, subscription=True),
                Title(other_tv, 80, subscription=True), Title(liked, 0, votes=0), Title(disliked, 0, votes=0))
    streaming_alternatives = (Title(seen, 100, subscription=True), Title(other_tv, 80, votes=12, subscription=True),
                              Title(disliked, 0, votes=0))
    genre_alternatives = (Title(seen, 100), Title(other_tv, 80, genres=(35,)), Title(disliked, 0, votes=0))
    popular_movies = tuple(("movie", title_id) for title_id in range(50, 60))
    popular_show = ("tv", 50)
    popular_catalog = tuple(Title(key, 150 - key[1]) for key in popular_movies) + (Title(popular_show, 70),)
    favorite_ids = (("movie", 1), ("movie", 2), ("movie", 3))
    seeds = tuple(Title(key, 0, votes=0) for key in favorite_ids)
    shared_genres = (18, 35, 80, 53)
    direct, weak, corroborated = ("movie", 40), ("movie", 50), ("movie", 60)
    overlap_catalog = tuple(Title(key, 0, genres=shared_genres, votes=0) for key in favorite_ids) + (
        Title(direct, 70, genres=(16,), subscription=True),
        Title(weak, 200, genres=shared_genres, votes=0, subscription=True),
        Title(corroborated, 60, genres=(16,), subscription=True),
    )
    tied_genres = (*shared_genres, 9648, 878)
    tied_catalog = (Title(liked, 0, genres=tied_genres, votes=0), Title(direct, 70, genres=(16,)),
                    Title(weak, 200, genres=tied_genres))
    batches = tuple(tuple(("movie", seed_id * 10 + i) for i in range(8)) for _, seed_id in favorite_ids)
    long_tail = tuple(Title(key, 200 - key[1], genres=(16,), votes=2, subscription=True)
                      for batch in batches for key in batch)
    sparse_low_vote_title = batches[-1][-1]
    mixed_vote_matches = tuple(Title(title.key, title.popularity, title.genres,
                                     votes=2 if title.key == sparse_low_vote_title else 12, subscription=True)
                               for title in long_tail)
    low_vote_noise = tuple(Title(("movie", title_id), 2000 - title_id, genres=(27,), votes=2, subscription=True)
                           for title_id in range(1500, 1520))
    reviewed_drama = tuple(("movie", title_id) for title_id in range(1000, 1019))
    new_drama = tuple(("movie", title_id) for title_id in range(1019, 1025))
    streaming_drama = tuple(Title(key, 2000 - key[1], subscription=True) for key in (*reviewed_drama, *new_drama))
    tv_favorites = tuple(("tv", title_id) for _, title_id in favorite_ids)
    tv_related = {("tv", seed[1]): tuple(("tv", title_id) for _, title_id in batch)
                  for seed, batch in zip(favorite_ids, batches)}
    tv_tail = tuple(Title(("tv", title.key[1]), title.popularity, title.genres, title.votes, subscription=True)
                    for title in long_tail)
    tv_broad = tuple(Title(("tv", title_id), 1800 - title_id, genres=(10766,), votes=12, subscription=True)
                     for title_id in range(1200, 1203))
    active, next_show = ("tv", 201), ("tv", 202)
    horror, kids = ("movie", 501), ("tv", 502)
    broad_genre_catalog = (Title(liked, 0, genres=(18, 99, 878, 10751), votes=0),
                           Title(horror, 70, genres=(27,)), Title(kids, 60, genres=(10762,)))
    watched_dramas = tuple(("movie", title_id) for title_id in range(550, 570))
    fresh_dramas = (("movie", 570), ("movie", 571))
    drama_catalog = tuple(Title(key, 700 - key[1]) for key in (*watched_dramas, *fresh_dramas))
    filmography = tuple(("movie", title_id) for title_id in range(601, 610))
    independent_show = ("tv", 610)
    actor_catalog = tuple(Title(key, 700 - key[1]) for key in filmography) + (Title(independent_show, 50),)
    crowded_streaming = tuple(("movie", title_id) for title_id in range(700, 740))
    fresh_streaming = (("movie", 740), ("movie", 741))
    streaming_catalog = tuple(Title(key, 900 - key[1], subscription=True)
                              for key in (*crowded_streaming, *fresh_streaming))
    genre_streaming_catalog = streaming_catalog[20:] + tuple(
        Title(("movie", title_id), 1900 - title_id, genres=(35,), subscription=True) for title_id in range(800, 820)
    )
    review_history = tuple(Title(("movie", title_id), 0, votes=0) for title_id in range(900, 920))
    recovered, general_pick = ("movie", 950), ("movie", 951)
    refill_confirmation = (Title(liked, 0, genres=(16,), votes=0), Title(recovered, 70, genres=(35,), subscription=True),
                           Title(general_pick, 100, genres=(27,), subscription=True))
    comedy_seed, comedy_pick = ("tv", 960), ("tv", 961)
    fallback_catalog = everyday + (Title(comedy_seed, 0, genres=(35,), votes=0), Title(comedy_pick, 60, genres=(35,)))
    mixed_genre_seed, science_fiction, old_drama = ("movie", 970), ("movie", 971), ("movie", 972)
    alternate_genre_catalog = (
        Title(mixed_genre_seed, 0, genres=(18, 878), votes=0), Title(science_fiction, 60, genres=(878,)),
        Title(old_drama, 100), Title(other_tv, 90),
    )
    mature_seed, kids_match, mature_pick = ("tv", 1400), ("tv", 1401), ("tv", 1402)
    audience_catalog = (
        Title(mature_seed, 0, genres=(), votes=0, audience_rating="TV-MA"),
        Title(kids_match, 90, genres=(10762,)), Title(mature_pick, 60, audience_rating="TV-14"),
    )
    disliked_show = ("tv", 1403)
    conflicting_audience_catalog = (audience_catalog[0], Title(kids_match, 90, genres=(18, 10762)),
                                    Title(mature_pick, 60, genres=(35,)), Title(disliked_show, 0, votes=0))
    streaming_kids = tuple(("tv", title_id) for title_id in range(1410, 1418))
    streaming_audience_catalog = (
        audience_catalog[0], Title(mature_pick, 60, subscription=True, audience_rating="TV-14"),
        *(Title(key, 1500 - key[1], genres=(10762,), votes=4, subscription=True) for key in streaming_kids),
    )
    rated_scifi, watched_mystery = ("movie", 1300), ("movie", 1301)
    scifi_pick, mystery_pick = ("movie", 1302), ("movie", 1303)
    streaming_activity_catalog = (
        Title(rated_scifi, 0, genres=(878,), votes=0), Title(watched_mystery, 0, genres=(9648,), votes=0),
        Title(scifi_pick, 70, genres=(878,), subscription=True), Title(mystery_pick, 60, genres=(9648,), subscription=True),
        Title(movie, 200, genres=(35,), subscription=True), Title(other_tv, 190, genres=(9648,), subscription=True),
    )
    return [
        Scenario("New profile", everyday, {seen: 3, movie: 2, other_tv: 1}, (seen, movie, other_tv)),
        Scenario("Mixed popular picks", popular_catalog, {**dict.fromkeys(popular_movies[:3], 2), popular_show: 2},
                 (*popular_movies, popular_show), limit=4),
        Scenario("Popular catalog refill", popular_catalog, {**dict.fromkeys(popular_movies[:3], 2), popular_show: 2},
                 popular_movies[:3], limit=4),
        Scenario("Genres only", everyday, {seen: 3, movie: 2, other_tv: 1}, genres=("Drama",)),
        Scenario("Broad genre profile", broad_genre_catalog, {horror: 3, kids: 2},
                 genres=("Action", "Comedy", "Drama", "Horror", "Kids", "Western"), favorites=(liked,), limit=2),
        Scenario("Crowded unfiltered genre", drama_catalog + (Title(other_tv, 200, genres=(35,)),),
                 {fresh_dramas[0]: 3, fresh_dramas[1]: 2}, (other_tv,), ("Drama",), watched=watched_dramas, limit=2),
        Scenario("Crowded general catalog", drama_catalog, {fresh_dramas[0]: 3, fresh_dramas[1]: 2},
                 watched_dramas[:3], ratings=dict.fromkeys(watched_dramas, 3), limit=2),
        Scenario("Long filmography", actor_catalog,
                 {filmography[0]: 3, filmography[1]: 3, independent_show: 2, filmography[2]: 1},
                 genres=("Drama",), people=(1,), credits={1: filmography}, limit=4),
        Scenario("Overlapping favorites", overlap_catalog, {corroborated: 3, direct: 2, weak: 1},
                 favorites=favorite_ids, related={favorite_ids[0]: (direct, corroborated), favorite_ids[1]: (corroborated,)},
                 people=(1,), credits={1: (weak,)}, streaming_only=True),
        Scenario("Tied title evidence", tied_catalog, {direct: 3}, favorites=(liked,), related={liked: (direct,)}, limit=1),
        Scenario("Services only", everyday, {movie: 3, other_tv: 2, related: 1}, streaming_only=True),
        Scenario("Streaming activity genres", streaming_activity_catalog, {scifi_pick: 3, mystery_pick: 2},
                 watched=(watched_mystery,), ratings={rated_scifi: 5}, streaming_only=True, limit=2),
        Scenario("Crowded streaming", streaming_catalog, {fresh_streaming[0]: 3, fresh_streaming[1]: 2},
                 watched=crowded_streaming, streaming_only=True, limit=2),
        Scenario("Streaming genre refill", genre_streaming_catalog, {fresh_streaming[0]: 3, fresh_streaming[1]: 2},
                 genres=("Drama",), watched=crowded_streaming[20:], streaming_only=True, limit=2),
        Scenario("Subscription confirmation", refill_confirmation, {recovered: 3}, genres=("Drama",),
                 favorites=(liked,), related={liked: (recovered,)}, streaming_only=True, limit=1,
                 failed_paths=frozenset({"/movie/950", "/movie/950/watch/providers"})),
        Scenario("Mixed ratings", everyday, {related: 3, movie: 2, other_tv: 1}, genres=("Drama",),
                 ratings={liked: 5, disliked: 1}, related={liked: (related,), disliked: (seen,)}),
        Scenario("Disliked trending match", everyday, {movie: 3}, (seen,), ratings={disliked: 1},
                 related={disliked: (seen,)}, limit=1),
        Scenario("Disliked genre match", genre_alternatives, {other_tv: 3}, (seen, other_tv), ("Drama",),
                 ratings={disliked: 1}, related={disliked: (seen,)}, limit=1),
        Scenario("Disliked streaming match", streaming_alternatives, {other_tv: 3}, ratings={disliked: 1},
                 related={disliked: (seen,)}, streaming_only=True, limit=1),
        Scenario("Second seed fallback", fallback_catalog, {comedy_pick: 3}, (other_tv, movie),
                 ratings={liked: 5, comedy_seed: 4.5}, failed_paths=frozenset({"/movie/1"}), limit=1),
        Scenario("Second genre fallback", alternate_genre_catalog, {science_fiction: 3}, (other_tv,),
                 ratings={mixed_genre_seed: 5, old_drama: 3}, limit=1),
        Scenario("Sparse first genre", alternate_genre_catalog, {old_drama: 3, science_fiction: 2}, (other_tv,),
                 ratings={mixed_genre_seed: 5}, limit=2),
        Scenario("Audience mismatch refill", audience_catalog, {mature_pick: 3}, (mature_pick,),
                 favorites=(mature_seed,), related={mature_seed: (kids_match,)}, limit=1),
        Scenario("Demoted audience mismatch", conflicting_audience_catalog, {mature_pick: 3}, (mature_pick,),
                 genres=("Drama",), favorites=(mature_seed,), ratings={disliked_show: 1},
                 related={mature_seed: (kids_match,), disliked_show: (kids_match,)}, limit=1),
        Scenario("Streaming audience check", streaming_audience_catalog, {mature_pick: 3},
                 favorites=(mature_seed,), related={mature_seed: streaming_kids}, streaming_only=True, limit=1),
        Scenario("Older review history", everyday + review_history, {other_tv: 3, related: 2}, (movie, other_tv, related),
                 ratings={**{title.key: 3 for title in review_history}, movie: 5}, limit=2),
        Scenario("Recent episode progress", everyday + (Title(active, 0, votes=0), Title(next_show, 60)),
                 {next_show: 3, other_tv: 1}, (other_tv, movie), watching=(active,),
                 related={active: (next_show,)}, limit=2),
        Scenario("Crowded library", everyday, {related: 3, other_tv: 2}, (seen, movie), watched=(seen, movie), limit=2),
        Scenario("Partial outage", everyday, {other_tv: 3}, genres=("Drama",),
                 failed_paths=frozenset({"/discover/movie"}), limit=1),
        Scenario("Trending outage", everyday, {seen: 3, movie: 2, other_tv: 1},
                 failed_paths=frozenset({"/trending/all/week"})),
        Scenario("Catalog outage", everyday, {},
                 failed_paths=frozenset({"/trending/all/week", "/discover/movie", "/discover/tv"}), expected_status=503),
        Scenario("Favorite-heavy streaming", seeds + long_tail, {title.key: 1 for title in long_tail},
                 genres=("Comedy", "Mystery", "Western"), favorites=favorite_ids,
                 related=dict(zip(favorite_ids, batches)), people=(1, 2, 3), streaming_only=True, limit=12),
        Scenario("Sparse low-vote streaming", seeds + mixed_vote_matches + low_vote_noise,
                 {title.key: 1 for title in mixed_vote_matches},
                 genres=("Comedy", "Mystery", "Western"), favorites=favorite_ids,
                 related=dict(zip(favorite_ids, batches)), people=(1, 2, 3), streaming_only=True, limit=12),
        Scenario("Cold streaming genre page", seeds + long_tail + streaming_drama,
                 {**{title.key: 1 for title in long_tail}, **dict.fromkeys(new_drama, 1)},
                 genres=("Comedy", "Mystery", "Western"), favorites=favorite_ids, ratings=dict.fromkeys(reviewed_drama, 3),
                 related=dict(zip(favorite_ids, batches)), people=(1, 2, 3), streaming_only=True, limit=12),
        Scenario("TV-first streaming refill", tuple(Title(key, 0, votes=0) for key in tv_favorites) + tv_tail + tv_broad,
                 {title.key: 1 for title in tv_tail + tv_broad}, genres=("Comedy", "Mystery", "Western"),
                 favorites=tv_favorites, related=tv_related, people=(1, 2, 3), streaming_only=True, limit=12),
    ]


def mock_catalog(scenario: Scenario, titles: dict[TitleKey, Title], path: str, params: dict | None) -> dict:
    if path in scenario.failed_paths:
        raise APIError(503, "catalog_unavailable", "Fixture outage")

    def results(keys: Iterable[TitleKey]) -> dict:
        return {"results": [titles[key].summary() for key in keys]}

    params = params or {}
    if path == "/trending/all/week":
        return results(scenario.trending)
    if path.startswith("/discover/"):
        media_type = path.rsplit("/", 1)[1]
        genres = set(map(int, str(params["with_genres"]).split("|"))) if "with_genres" in params else set()
        picks = [title for title in titles.values() if title.key[0] == media_type
                 and title.votes >= int(params.get("vote_count.gte", 0))
                 and (not genres or genres.intersection(title.genres))
                 and (not params.get("with_watch_providers") or title.subscription)]
        start = (int(params.get("page", 1)) - 1) * 20
        page = sorted(picks, key=lambda title: (-title.popularity, title.key))[start:start + 20]
        return {**results(title.key for title in page), "total_pages": (len(picks) + 19) // 20}
    if path.startswith("/person/") and path.endswith("/combined_credits"):
        person_id = int(path.split("/")[2])
        return {"cast": [titles[key].summary() for key in scenario.credits.get(person_id, ())], "crew": []}

    media_type, raw_id, *resource = path.strip("/").split("/")
    key = (media_type, int(raw_id))
    title = titles[key]
    providers = [{"provider_id": 8}] if title.subscription else []
    movie_ratings = [{"iso_3166_1": "US", "release_dates": [{"certification": title.audience_rating}]}]
    tv_ratings = [{"iso_3166_1": "US", "rating": title.audience_rating}]
    payloads = {"recommendations": results(scenario.related.get(key, ())),
                "watch/providers": {"results": {"US": {"flatrate": providers}}},
                "release_dates": {"results": movie_ratings if title.audience_rating else []},
                "content_ratings": {"results": tv_ratings if title.audience_rating else []}}
    if resource:
        return payloads["/".join(resource)]
    appended = params["append_to_response"].split(",") if "append_to_response" in params else []
    return {**title.summary(), "genres": [{"id": genre} for genre in title.genres],
            **{name: payloads[name] for name in appended}}


@dataclass(frozen=True)
class Evaluation:
    status: int
    picks: tuple[TitleKey, ...]
    calls: int
    violations: int
    ndcg: float | None


def dcg(grades: Iterable[int]) -> float:
    return sum((2 ** grade - 1) / log2(position + 2) for position, grade in enumerate(grades))


def evaluate(engine: ModuleType, case: Scenario) -> Evaluation:
    titles = {title.key: title for title in case.catalog}
    favorites = [{"media_type": kind, "tmdb_id": ident, "name": titles[kind, ident].name,
                  "genre_ids": list(titles[kind, ident].genres)} for kind, ident in case.favorites]
    ratings = [{"media_type": kind, "tmdb_id": ident, "title_name": titles[kind, ident].name, "rating": rating}
               for (kind, ident), rating in case.ratings.items()]
    library_rows = [{"media_type": kind, "tmdb_id": ident, "status": "watched" if kind == "movie" else "completed"}
                    for kind, ident in case.watched]
    library_rows.extend({"media_type": kind, "tmdb_id": ident, "status": "watching", "recent_episode_at": "2026-11-28"}
                        for kind, ident in case.watching)
    explicit_titles = set(case.favorites) | case.ratings.keys()
    excluded = set(case.watched) | set(case.watching) | explicit_titles
    activity = [row for row in library_rows if (row["media_type"], row["tmdb_id"]) not in explicit_titles]
    library = SimpleNamespace(list=lambda *_: library_rows, recommendation_titles=lambda _: activity,
                              excluded_candidates=lambda _, keys: keys & excluded)
    preferences = SimpleNamespace(get=lambda _: {"favorite_genres": list(case.genres),
                                                  "streaming_services": ["Netflix"] if case.streaming_only else []})
    people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in case.people]
    calls = 0
    call_lock = Lock()

    def transport(path: str, params: dict | None = None, **_options) -> dict:
        nonlocal calls
        with call_lock:
            calls += 1
        return mock_catalog(case, titles, path, params)

    status, items = 200, []
    with (patch.object(engine, "tmdb_get", new=transport),
          patch.object(engine, "favorite_signals", return_value=(favorites, people)),
          patch.object(engine, "rating_signals", return_value=ratings[:MAX_RECENT_RATINGS], create=True),
          patch.object(engine, "cached_tmdb_response", return_value=None, create=True),
          patch("app.catalog._get_client", side_effect=AssertionError("Offline evaluation cannot call TMDB"))):
        try:
            items = engine.read_recommendations(Settings("", "", "", ()), case.limit, case.streaming_only,
                                                AuthenticatedUser("fixture-viewer", None), preferences, library)["items"]
        except APIError as exc:
            status = exc.status_code

    picks = tuple((item["media_type"], item["id"]) for item in items)
    violations = len(picks) - len(set(picks))
    violations += sum(key in excluded or key not in titles or (case.streaming_only and not titles[key].subscription) for key in picks)
    ideal = dcg(sorted(case.relevant.values(), reverse=True)[:case.limit])
    quality = dcg(case.relevant.get(key, 0) for key in picks[:case.limit]) / ideal if ideal else None
    return Evaluation(status, picks, calls, violations, quality)


def load_baseline() -> ModuleType:
    repo = Path(__file__).resolve().parents[2]
    try:
        source = run(["git", "show", f"{BASELINE}:backend/app/recommendations.py"], cwd=repo,
                     check=True, capture_output=True, encoding="utf-8").stdout
    except (CalledProcessError, FileNotFoundError) as exc:
        raise SystemExit(f"Run from a Git checkout that contains the develop baseline {BASELINE[:7]}.") from exc
    module = ModuleType("recommendations_baseline")
    exec(compile(source, f"{BASELINE[:7]}:backend/app/recommendations.py", "exec"), module.__dict__)
    return module


def format_result(result: Evaluation, limit: int) -> str:
    quality = f"{result.ndcg:.3f}" if result.ndcg is not None else "--"
    return f"{result.status:3} {len(result.picks):2}/{limit:<2} {result.calls:3} {result.violations:3} {quality:>5}"


def scenario_issues(case: Scenario, result: Evaluation) -> list[str]:
    issues = []
    if result.status != case.expected_status:
        issues.append(f"HTTP {result.status}, expected {case.expected_status}")
    if result.violations:
        issues.append(f"{result.violations} eligibility violations")
    maximum = case.limit if case.expected_status == 200 else 0
    minimum = case.minimum_picks if case.minimum_picks is not None else maximum
    count = len(result.picks)
    if count < minimum:
        issues.append(f"returned {count} picks, expected at least {minimum}")
    if count > maximum:
        issues.append(f"returned {count} picks, expected at most {maximum}")
    if result.calls > UPSTREAM_CALL_BUDGET:
        issues.append(f"used {result.calls} TMDB calls, budget is {UPSTREAM_CALL_BUDGET}")
    if any(grade > 0 for grade in case.relevant.values()):
        if result.ndcg is None:
            issues.append("missing nDCG for a scored scenario")
        elif result.ndcg < case.minimum_ndcg:
            issues.append(f"nDCG {result.ndcg:.3f} is below {case.minimum_ndcg:.3f}")
    return issues


def main() -> int:
    baseline = load_baseline()
    cases = scenarios()
    current_quality, baseline_quality = [], []
    failures = []
    print(f"{'Scenario':25} | {'develop ' + BASELINE[:7]:>22} | {'Working tree':>22}")
    print(f"{'':25} | {'HTTP filled API bad nDCG':>22} | {'HTTP filled API bad nDCG':>22}")
    for case in cases:
        before, after = evaluate(baseline, case), evaluate(recommendations, case)
        print(f"{case.name:25} | {format_result(before, case.limit):>22} | {format_result(after, case.limit):>22}")
        if before.ndcg is not None:
            baseline_quality.append(before.ndcg)
            current_quality.append(after.ndcg if after.ndcg is not None else 0.0)
        issues = scenario_issues(case, after)
        if issues:
            failures.append(f"{case.name} - {', '.join(issues)}")
    if baseline_quality:
        before_mean, after_mean = mean(baseline_quality), mean(current_quality)
        print(f"Mean synthetic nDCG: {before_mean:.3f} -> {after_mean:.3f}")
        if after_mean <= before_mean:
            failures.append("Mean nDCG must improve over the pinned develop snapshot")
    else:
        failures.append("The scorecard needs at least one scored scenario")
    print("Gate: status, eligibility, fill, relevance and upstream budget " + ("FAIL" if failures else "PASS"))
    for failure in failures:
        print(f"- {failure}")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
