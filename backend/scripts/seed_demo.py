"""Provision fictional OdinStream viewers in a local Supabase project."""

from __future__ import annotations

import argparse
import json
import os
import secrets
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import psycopg
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[2]
CREDENTIALS = ROOT / ".secrets" / "odinstream-demo.json"
VIEWERS = (
    ("odin_demo_maya", "Maya Chen", ["Drama", "Science Fiction"], ["Netflix", "Apple TV+"],
     [("tv", 1396, "watching"), ("movie", 603, "watched"), ("movie", 329865, "watchlist")],
     [("movie", 603, "The Matrix", "1999-03-31", 4.5, "The action holds up, but the questions it asks are what stuck with me.")]),
    ("odin_demo_eli", "Eli Rivera", ["Comedy", "Mystery"], ["Netflix", "Hulu"],
     [("tv", 66573, "watching"), ("movie", 546554, "watched"), ("movie", 496243, "watchlist")],
     [("movie", 546554, "Knives Out", "2019-11-27", 4.5, "A clever mystery with a cast that makes every part of the family drama fun.")]),
    ("odin_demo_nora", "Nora Patel", ["Animation", "Fantasy"], ["Max", "Netflix"],
     [("tv", 95396, "watchlist"), ("movie", 129, "watched"), ("movie", 27205, "watchlist")],
     [("movie", 129, "Spirited Away", "2001-07-20", 5, "The world feels lived in, and the quiet moments are as memorable as the big ones.")]),
)
FAVORITES = {
    "odin_demo_maya": [("movie", 27205, "Inception", [28, 878]), ("tv", 95396, "Severance", [18, 10765])],
    "odin_demo_eli": [("movie", 603, "The Matrix", [28, 878]), ("movie", 27205, "Inception", [28, 878])],
    "odin_demo_nora": [("movie", 329865, "Arrival", [18, 878]), ("tv", 66573, "The Good Place", [35, 10765])],
}


def email_for(handle: str) -> str:
    return f"{handle}@odinstream.example"


def local_settings(workdir: Path) -> dict:
    try:
        output = subprocess.run(
            ["npx.cmd" if os.name == "nt" else "npx", "--yes", "supabase@2.95.3", "status", "-o", "json"],
            cwd=workdir, check=True, capture_output=True, text=True, timeout=60,
        ).stdout
    except FileNotFoundError as exc:
        raise ValueError("Could not run the Supabase CLI. Check the project directory and that Node.js and npx are installed.") from exc
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Supabase CLI status did not return within 60 seconds. Check that Docker and the local stack are running.") from exc
    except subprocess.CalledProcessError as exc:
        raise ValueError("Supabase CLI status failed. Start the local Supabase stack before seeding.") from exc
    settings = json.loads(output)
    if not settings.get("API_URL"):
        with (workdir / "supabase" / "config.toml").open("rb") as config:
            port = tomllib.load(config)["api"]["port"]
        settings["API_URL"] = f"http://127.0.0.1:{int(port)}"
    api_url = urlsplit(settings["API_URL"])
    db = conninfo_to_dict(settings["DB_URL"])
    loopback = {"localhost", "127.0.0.1", "::1"}
    if api_url.hostname not in loopback or db.get("host") not in loopback or db.get("hostaddr", db.get("host")) not in loopback:
        raise ValueError("Demo seed requires a running local Supabase project.")
    return settings


def credentials(path: Path) -> dict[str, dict]:
    if path.exists():
        stored = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(stored, dict):
            raise ValueError("The local demo credential file must contain a viewer object.")
        for handle, *_ in VIEWERS:
            login = stored.get(handle)
            if (not isinstance(login, dict) or login.get("email") != email_for(handle)
                    or not isinstance(login.get("password"), str) or not login["password"].strip()):
                raise ValueError(f"The local demo credential file is incomplete for {handle}.")
        return {handle: {"email": stored[handle]["email"], "password": stored[handle]["password"]}
                for handle, *_ in VIEWERS}
    path.parent.mkdir(parents=True, exist_ok=True)
    created = {viewer[0]: {"email": email_for(viewer[0]), "password": secrets.token_urlsafe(24)} for viewer in VIEWERS}
    fd, temporary_name = tempfile.mkstemp(prefix=".demo-credentials-", dir=path.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as target:
            json.dump(created, target, indent=2)
            target.write("\n")
            target.flush()
            os.fsync(target.fileno())
        try:
            # Windows rename refuses an existing target. POSIX rename would replace it.
            if os.name == "nt":
                temporary.rename(path)
            else:
                os.link(temporary, path)
        except FileExistsError:
            return credentials(path)
    finally:
        temporary.unlink(missing_ok=True)
    return created


def ensure_viewer(conn: psycopg.Connection, auth: httpx.Client, key: str, service_key: str,
                  handle: str, login: dict):
    email = email_for(handle)
    existing = conn.execute("select id, raw_app_meta_data from auth.users where email = %s", (email,)).fetchone()
    if existing is None:
        headers = {"apikey": service_key}
        if service_key.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {service_key}"
        response = auth.post("/admin/users", headers=headers, json={
            **login, "email_confirm": True, "app_metadata": {"odinstream_demo": True},
        })
        if not response.is_success:
            raise ValueError(f"Supabase could not create {handle} (HTTP {response.status_code}).")
    elif (existing[1] or {}).get("odinstream_demo") is not True:
        raise ValueError(f"{handle} is already in use by an account without the demo marker.")

    response = auth.post("/token", params={"grant_type": "password"}, headers={"apikey": key}, json=login)
    if not response.is_success:
        raise ValueError(f"Could not sign in as {handle} with the stored local credentials (HTTP {response.status_code}).")
    user_id = response.json()["user"]["id"]
    if existing and str(existing[0]) != user_id:
        raise ValueError(f"Supabase returned an unexpected account for {handle}.")
    return user_id


def seed(workdir: Path, path: Path):
    settings = local_settings(workdir)
    key = settings.get("PUBLISHABLE_KEY") or settings["ANON_KEY"]
    service_key = settings.get("SECRET_KEY") or settings["SERVICE_ROLE_KEY"]
    logins = credentials(path)
    with (psycopg.connect(settings["DB_URL"], connect_timeout=5) as conn,
          httpx.Client(base_url=settings["API_URL"].rstrip("/") + "/auth/v1/", timeout=10, trust_env=False) as auth):
        locked, = conn.execute("select pg_try_advisory_xact_lock(hashtext(%s), 0)", ("odinstream-demo-seed",)).fetchone()
        if not locked:
            raise ValueError("Another demo seed is running against this local database. Retry when it finishes.")
        users = {viewer[0]: ensure_viewer(conn, auth, key, service_key, viewer[0], logins[viewer[0]]) for viewer in VIEWERS}
        for handle, name, genres, providers, library, posts in VIEWERS:
            user_id = users[handle]
            conn.execute("""update public.profiles set handle = %s, display_name = %s, visibility = 'public',
                setup_complete = true where user_id = %s and not setup_complete""", (handle, name, user_id))
            conn.execute("""insert into public.user_preferences (user_id, favorite_genres, streaming_services)
                values (%s, %s::text[], %s::text[]) on conflict do nothing""", (user_id, genres, providers))
            for item in library:
                conn.execute("""insert into public.saved_titles (user_id, media_type, tmdb_id, status)
                    values (%s, %s, %s, %s) on conflict do nothing""", (user_id, *item))
            for post in posts:
                conn.execute("""insert into public.posts (user_id, media_type, tmdb_id, title_name, release_date, rating, review)
                    values (%s, %s, %s, %s, %s, %s, %s) on conflict do nothing""", (user_id, *post))
            for title in FAVORITES[handle]:
                conn.execute("""insert into public.favorite_titles (user_id, media_type, tmdb_id, name, genre_ids)
                    values (%s, %s, %s, %s, %s::integer[]) on conflict do nothing""", (user_id, *title))

        for follower in users.values():
            for followee in users.values():
                if follower == followee:
                    continue
                conn.execute("""insert into public.follows (follower_id, followee_id, status)
                    select %s::uuid, %s::uuid, 'following'
                    where not public.profile_pair_blocked(%s::uuid, %s::uuid)
                    on conflict do nothing""", (follower, followee, follower, followee))
        conn.execute("""insert into public.watched_episodes (user_id, tmdb_id, season_number, episode_number)
            values (%s, 1396, 1, 1), (%s, 66573, 1, 1) on conflict do nothing""",
            (users["odin_demo_maya"], users["odin_demo_eli"]))
    print(f"Seeded {len(users)} local demo accounts. Sign-in credentials are stored in {path}.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workdir", type=Path, default=ROOT, help="Local Supabase project directory")
    parser.add_argument("--credentials", type=Path, default=CREDENTIALS, help="Ignored local sign-in credential file")
    args = parser.parse_args()
    try:
        seed(args.workdir, args.credentials)
    except ValueError as error:
        print(f"Demo seed failed: {error}", file=sys.stderr)
        return 1
    except (OSError, subprocess.CalledProcessError, KeyError, psycopg.Error, httpx.HTTPError) as error:
        print(f"Demo seed failed: {type(error).__name__}. Check that the local stack is running with all migrations.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
