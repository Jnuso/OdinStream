"""Load a complete, versioned benchmark export into an explicitly selected database."""

import argparse
import json
import os
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict


def import_version(url, project_ref, source):
    target = conninfo_to_dict(url)
    host = target.get("host", "")
    user = target.get("user", "")
    direct = host == f"db.{project_ref}.supabase.co"
    pooler = host.endswith(".pooler.supabase.com") and user.endswith(f".{project_ref}")
    if not direct and not pooler:
        raise ValueError("Database connection does not match the supplied Supabase project reference.")
    report = json.loads(source.with_name("benchmark.json").read_text(encoding="utf-8"))
    version, expected = report["model_version"], report["neighbor_rows"]
    with psycopg.connect(url, connect_timeout=8, sslmode="require") as conn:
        conn.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"movielens:{version}",))
        existing, = conn.execute(
            "select count(*) from public.movielens_neighbors where model_version = %s", (version,),
        ).fetchone()
        if existing:
            if existing != expected:
                raise ValueError("Existing model version has a different row count. Resolve before retrying.")
            return version, existing, False

        conn.execute("""
            create temporary table import_neighbors
            (like public.movielens_neighbors including constraints)
            on commit drop
        """)
        with conn.cursor().copy("""
            copy import_neighbors
              (source_tmdb_id, candidate_tmdb_id, similarity, shared_raters, model_version)
            from stdin with (format csv, header match)
        """) as copy, source.open("rb") as artifact:
            for block in iter(lambda: artifact.read(1024 * 1024), b""):
                copy.write(block)
        count, valid_version = conn.execute(
            "select count(*), bool_and(model_version = %s) from import_neighbors", (version,),
        ).fetchone()
        if count != expected or not valid_version:
            raise ValueError("The export does not match the version and row count in benchmark.json.")
        conn.execute("insert into public.movielens_neighbors select * from import_neighbors")
    return version, count, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-ref", required=True, help="Supabase project that will receive the version")
    parser.add_argument("--csv", type=Path, required=True, help="Export next to its benchmark.json")
    args = parser.parse_args()
    url = os.environ.get("MOVIELENS_DATABASE_URL")
    if not url:
        parser.error("Provide the migration administrator connection in MOVIELENS_DATABASE_URL.")
    try:
        version, count, inserted = import_version(url, args.project_ref, args.csv)
    except (ValueError, KeyError, OSError) as error:
        print(error)
        return 1
    except psycopg.Error as error:
        print(f"Import rolled back (PostgreSQL {error.sqlstate or type(error).__name__}).")
        return 1
    print(f"{'Loaded' if inserted else 'Already loaded'} {count:,} scores for {version}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
