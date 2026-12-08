"""Benchmark MovieLens 32M movie ranking and export TMDB item similarities.

Run from the checkout with Python, NumPy, and SciPy installed:
    python backend/scripts/benchmark_movielens.py --dataset .secrets/movielens/ml-32m.zip

The official GroupLens research license applies to the input and derived data.
"""

import argparse
from collections import Counter
import csv
from hashlib import md5, sha256
import io
import json
from pathlib import Path
import platform
import time
import zipfile

import numpy as np
from scipy import sparse


ROOT = Path(__file__).resolve().parents[2]
OFFICIAL_CHECKSUMS = {
    "links.csv": "8f033867bcb4e6be8792b21468b4fa6e",
    "movies.csv": "0df90835c19151f9d819d0822e190797",
    "ratings.csv": "cf12b74f9ad4b94a011f079e26d4270a",
    "tags.csv": "963bf4fa4de6b8901868fddd3eb54567",
}
RATING_DTYPE = np.dtype([("user", "i4"), ("movie", "i4"), ("rating", "f4"), ("time", "i8")])
WEIGHTS = (0.25, 0.50, 0.75)
K = 10
SEEDS = 12
PAIR_HISTORY_LIMIT = 100
MIN_SHARED = 5
MIN_SUPPORT = 20


def archive_names(archive):
    names = {}
    for name in archive.namelist():
        filename = name.rsplit("/", 1)[-1]
        if filename in OFFICIAL_CHECKSUMS:
            if filename in names:
                raise ValueError(f"Archive contains duplicate files named {filename}.")
            names[filename] = name
    return names


def verify(archive, names):
    for name, expected in OFFICIAL_CHECKSUMS.items():
        if name not in names:
            raise ValueError(f"Dataset is missing {name}.")
        with archive.open(names[name]) as file:
            digest = md5(usedforsecurity=False)
            for block in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f"Checksum mismatch for {name}. Use the official MovieLens 32M archive.")


def csv_rows(archive, name):
    with archive.open(name) as file:
        yield from csv.DictReader(io.TextIOWrapper(file, encoding="utf-8", newline=""))


def load_dataset(path):
    with zipfile.ZipFile(path) as archive:
        names = archive_names(archive)
        verify(archive, names)
        print("Verified checksums for all four MovieLens files.", flush=True)
        links = {int(row["movieId"]): int(row["tmdbId"]) for row in csv_rows(archive, names["links.csv"])
                 if row["tmdbId"].isdecimal() and int(row["tmdbId"]) > 0}
        counts = Counter(links.values())
        metadata = [(int(row["movieId"]), links[int(row["movieId"])],
                     tuple(genre for genre in row["genres"].split("|") if genre != "(no genres listed)"))
                    for row in csv_rows(archive, names["movies.csv"])
                    if int(row["movieId"]) in links and counts[links[int(row["movieId"])]] == 1]
        with archive.open(names["ratings.csv"]) as file:
            ratings = np.loadtxt(file, dtype=RATING_DTYPE, delimiter=",", skiprows=1)
    movie_ids, tmdb_ids, genres = zip(*sorted(metadata))
    raw_count = len(ratings)
    mapping = np.full(max(max(movie_ids), int(ratings["movie"].max())) + 1, -1, dtype=np.int32)
    mapping[list(movie_ids)] = np.arange(len(movie_ids), dtype=np.int32)
    indices = mapping[ratings["movie"]]
    keep = indices >= 0
    ratings = ratings[keep]
    ratings["movie"] = indices[keep]
    print(f"Mapped {len(ratings):,}/{raw_count:,} ratings to {len(movie_ids):,} unique TMDB titles.", flush=True)
    return ratings, np.asarray(tmdb_ids), genres, raw_count


def sort_viewers(ratings):
    # The source is normally grouped by user; chronological order is required for recency.
    order = np.lexsort((ratings["time"], ratings["user"]))
    ratings = ratings[order]
    bounds = np.r_[0, np.flatnonzero(np.diff(ratings["user"])) + 1, len(ratings)]
    return ratings, bounds


def neighbors(ratings, bounds, cutoff, movie_count, model_limit, depth):
    train = (ratings["time"] < cutoff) & (ratings["rating"] >= 4)
    support = np.bincount(ratings["movie"][train], minlength=movie_count)
    eligible = np.flatnonzero(support >= MIN_SUPPORT)
    ranked = eligible[np.argsort(-support[eligible], kind="stable")][:model_limit]
    lookup = np.full(movie_count, -1, dtype=np.int32)
    lookup[ranked] = np.arange(len(ranked), dtype=np.int32)
    index_chunks = []
    offsets = np.zeros(len(bounds), dtype=np.int32)
    for user_idx, (a, b) in enumerate(zip(bounds, bounds[1:])):
        picks = lookup[ratings["movie"][a:b][train[a:b]]]
        picks = picks[picks >= 0][-PAIR_HISTORY_LIMIT:]
        index_chunks.append(picks)
        offsets[user_idx + 1] = offsets[user_idx] + len(picks)
    indices = np.concatenate(index_chunks)
    del index_chunks
    viewer_items = sparse.csr_matrix((np.ones(len(indices), dtype=np.float32), indices, offsets),
                                     shape=(len(bounds) - 1, len(ranked)))
    viewer_items.sum_duplicates()
    viewer_items.data[:] = 1
    matrix = viewer_items.T.tocsr()
    norms = np.sqrt(np.asarray(matrix.sum(axis=1)).ravel())
    result = {}
    print(f"Computing item similarities for {len(ranked):,} movies.", flush=True)
    for start in range(0, len(ranked), 160):
        block = matrix[start:start + 160] @ viewer_items
        for row in range(block.shape[0]):
            a, b = block.indptr[row:row + 2]
            col, common = block.indices[a:b], block.data[a:b]
            source = start + row
            valid = (col != source) & (common >= MIN_SHARED)
            col, common = col[valid], common[valid]
            if not len(col):
                continue
            score = common / (norms[source] * norms[col]) * common / (common + 25)
            shortlist = np.lexsort((ranked[col], -score))[:depth]
            result[int(ranked[source])] = (ranked[col[shortlist]], score[shortlist], common[shortlist])
        if start and start % 4000 == 0:
            print(f"  Computed {start:,}/{len(ranked):,} source movies.", flush=True)
    return result, support


def genre_pools(genres, popularity):
    pools = {}
    for item in popularity:
        for genre in genres[item]:
            pool = pools.setdefault(genre, [])
            if len(pool) < 160:
                pool.append(int(item))
    return pools


def normalized(scores, candidates):
    out = np.array([scores.get(item, 0) for item in candidates], dtype=np.float32)
    maximum = out.max(initial=0)
    return out / maximum if maximum else out


def rank_viewer(history, excluded, related, support, genres, popularity, pools):
    seeds = history[history["rating"] >= 4][-SEEDS:]
    genre_weights, collaborative = Counter(), Counter()
    for seed in seeds:
        item, weight = int(seed["movie"]), float(seed["rating"]) - 3.0
        for genre in genres[item]:
            genre_weights[genre] += weight
        if item in related:
            ids, scores, _ = related[item]
            for other, score in zip(ids, scores):
                collaborative[int(other)] += weight * float(score)
    candidate_set = set(popularity[:300].tolist()) | set(collaborative)
    for genre, _ in genre_weights.most_common(5):
        candidate_set.update(pools.get(genre, ()))
    candidates = np.asarray(sorted(candidate_set - excluded), dtype=np.int32)
    pop = np.log1p(support[candidates])
    pop = pop / pop.max(initial=1)
    tag_scores = {item: sum(genre_weights[g] for g in genres[item]) / max(1, len(genres[item]))
                  for item in candidates}
    metadata = 0.90 * normalized(tag_scores, candidates) + 0.10 * pop
    collab = normalized(collaborative, candidates)
    models = {"popularity": pop, "genre_metadata": metadata, "collaborative": collab + 0.01 * metadata}
    for weight in WEIGHTS:
        models[f"hybrid_{weight:.2f}"] = weight * collab + (1 - weight) * metadata
    return {model: candidates[np.lexsort((candidates, -scores))[:K]] for model, scores in models.items()}


def metrics(recommendations, positives):
    hits = np.array([item in positives for item in recommendations], dtype=np.float64)
    discounts = 1 / np.log2(np.arange(K) + 2)
    return hits.sum() / len(positives), float(hits @ discounts[:len(hits)]) / discounts[:min(K, len(positives))].sum()


def evaluate(ratings, bounds, start, end, related, support, genres, max_viewers, random_seed):
    popularity = np.argsort(-support, kind="stable")
    popularity = popularity[support[popularity] > 0]
    pools = genre_pools(genres, popularity)
    sums = {}
    coverage = {}
    n = 0
    rng = np.random.default_rng(random_seed)
    for idx in rng.permutation(len(bounds) - 1):
        user = ratings[bounds[idx]:bounds[idx + 1]]
        t = user["time"]
        history = user[t < start]
        relevant = set(user["movie"][(t >= start) & (t < end) & (user["rating"] >= 4)].tolist())
        relevant.difference_update(history["movie"].tolist())
        if not len(history) or not relevant:
            continue
        n += 1
        comparisons = [(history, "all_history"), (history[-3:], "last_3_interactions")]
        for signals, cohort in comparisons:
            # Hide older preferences in the sparse simulation, while excluding known watched titles.
            ranks = rank_viewer(signals, set(history["movie"].tolist()), related, support, genres, popularity, pools)
            for name, recs in ranks.items():
                key = cohort, name
                sums.setdefault(key, np.zeros(2))
                sums[key] += metrics(recs, relevant)
                coverage.setdefault(key, set()).update(recs)
        if n >= max_viewers:
            break
    if not n:
        raise ValueError("No eligible evaluation viewers in this window.")
    return {"viewers": n, "cohorts": {
        cohort: {
            model: {"recall_at_10": round(float(score[0] / n), 6),
                    "ndcg_at_10": round(float(score[1] / n), 6),
                    "distinct_recommended_movies": len(coverage[cohort, model])}
            for (group, model), score in sums.items() if group == cohort}
        for cohort in ("all_history", "last_3_interactions")
    }}


def export(path, version, tmdb, related):
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(("source_tmdb_id", "candidate_tmdb_id", "similarity", "shared_raters", "model_version"))
        for item, (ids, scores, common) in sorted(related.items()):
            for candidate, score, count in zip(ids, scores, common):
                writer.writerow((tmdb[item], tmdb[candidate], f"{score:.7f}", int(count), version))
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / ".secrets" / "movielens" / "benchmark")
    parser.add_argument("--max-model-movies", type=int, default=18000)
    parser.add_argument("--neighbors", type=int, default=60)
    parser.add_argument("--evaluation-viewers", type=int, default=2000)
    args = parser.parse_args()
    if min(args.max_model_movies, args.neighbors, args.evaluation_viewers) < 1:
        parser.error("Model size, neighbors, and evaluation viewers must be positive.")
    started = time.monotonic()
    ratings, tmdb, genres, raw_count = load_dataset(args.dataset)
    train_cutoff, validation_cutoff = np.quantile(ratings["time"], [0.80, 0.90], method="higher").astype("int64")
    ratings, bounds = sort_viewers(ratings)
    related, support = neighbors(ratings, bounds, train_cutoff, len(tmdb), args.max_model_movies, args.neighbors)
    print("Evaluating validation and untouched test windows.", flush=True)
    valid = evaluate(ratings, bounds, train_cutoff, validation_cutoff, related, support, genres,
                     args.evaluation_viewers, 19)
    selected = max((f"hybrid_{weight:.2f}" for weight in WEIGHTS),
                   key=lambda model: valid["cohorts"]["all_history"][model]["ndcg_at_10"])
    test = evaluate(ratings, bounds, validation_cutoff, np.iinfo("int64").max, related, support, genres,
                    args.evaluation_viewers, 23)
    spec = {"train_before_unix": int(train_cutoff), "test_from_unix": int(validation_cutoff),
            "max_model_movies": args.max_model_movies, "neighbors": args.neighbors,
            "pair_history_limit": PAIR_HISTORY_LIMIT, "min_positive_support": MIN_SUPPORT,
            "min_shared_viewers": MIN_SHARED, "positive_rating": 4.0}
    digest = sha256(json.dumps(spec, sort_keys=True).encode()).hexdigest()[:12]
    version = f"ml32m-positive-cosine-v1-{digest}"
    report = {"model_version": version, "model": spec, "raw_ratings": raw_count,
              "mapped_ratings": len(ratings), "mapped_movies": len(tmdb),
              "training_ratings": int(np.count_nonzero(ratings["time"] < train_cutoff)),
              "validation_ratings": int(np.count_nonzero((ratings["time"] >= train_cutoff)
                                                         & (ratings["time"] < validation_cutoff))),
              "test_ratings": int(np.count_nonzero(ratings["time"] >= validation_cutoff)),
              "neighbor_source_movies": len(related),
              "neighbor_rows": sum(len(ids) for ids, _, _ in related.values()),
              "selected_hybrid": selected, "validation": valid, "test": test,
              "evaluation": "Candidate-pool ranking on timestamp holdouts; unseen positive ratings are relevant.",
              "export_training_scope": "Training window only; matches the model used in the benchmark.",
              "license": "https://files.grouplens.org/datasets/movielens/ml-32m-README.html",
              "elapsed_seconds": round(time.monotonic() - started, 1), "python": platform.python_version()}
    args.out.mkdir(parents=True, exist_ok=True)
    export(args.out / "movie_neighbors.csv", version, tmdb, related)
    (args.out / "benchmark.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"version": version, "selected_hybrid": selected,
                      "test": test["cohorts"]["all_history"], "artifacts": str(args.out.resolve())}, indent=2))


if __name__ == "__main__":
    main()
