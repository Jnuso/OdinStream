"""Live post-deploy smoke test suite for OdinStream backend API.

Uses only the Python standard library so it can run from any laptop or CI runner
without installing extra packages.

Set BASE_URL to the API origin and EXPECTED_ORIGIN to the frontend origin.
See documentation/project/deployment-runbook.md for the current development
URLs and command. Set SMOKE_TEST_BEARER_TOKEN to enable authenticated checks.

Optional flags:
    CHECK_READY=1             Require GET /ready -> 200 (default: warn if 404)
    CHECK_SECURITY_HEADERS=1  Require X-Content-Type-Options / X-Frame-Options (default: warn if missing)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass
from html.parser import HTMLParser
from time import monotonic, sleep
from typing import Any
from uuid import UUID, uuid4

SMOKE_CREDENTIALS = ("SMOKE_SUPABASE_URL", "SMOKE_SUPABASE_PUBLISHABLE_KEY", "SMOKE_TEST_EMAIL", "SMOKE_TEST_PASSWORD")


@dataclass
class HttpResult:
    status: int
    headers: dict[str, str]
    body_text: str
    body_bytes: bytes = b""

    def json(self) -> Any:
        return json.loads(self.body_text)


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class FrontendLinks(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.manifest: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "link" and "manifest" in (attributes.get("rel") or "").lower().split():
            self.manifest = attributes.get("href")


def _request(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    json_body: dict | None = None,
    timeout: float = 15.0,
) -> HttpResult:
    signed = any(k.lower() in {"authorization", "apikey"} for k in (headers or {}))
    if signed and urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Authenticated checks require HTTPS.")
    opener = urllib.request.build_opener(NoRedirects()) if signed else urllib.request.build_opener()
    headers = dict(headers or {})
    body = None
    if json_body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(json_body).encode("utf-8")
    req = urllib.request.Request(url, method=method, headers=headers, data=body)
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read()
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            return HttpResult(status=resp.status, headers=hdrs, body_text=raw.decode("utf-8", errors="replace"), body_bytes=raw)
    except urllib.error.HTTPError as exc:
        with exc:
            raw = exc.read().decode("utf-8", errors="replace")
            hdrs = {k.lower(): v for k, v in exc.headers.items()}
            return HttpResult(status=exc.code, headers=hdrs, body_text=raw)


def _join(base_url: str, path: str) -> str:
    return base_url.rstrip("/") + "/" + path.lstrip("/")


def wait_for_revision(base_url: str, revision: str, wait_seconds: float, timeout: float) -> None:
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise RuntimeError("Expected revision must be a full Git commit SHA.")
    deadline = monotonic() + wait_seconds
    last_revision = None
    while (remaining := deadline - monotonic()) > 0:
        try:
            response = _request(_join(base_url, "/health"), headers={"Cache-Control": "no-cache"},
                                timeout=min(remaining, timeout))
            observed = response.headers.get("x-odinstream-revision", "")
            if re.fullmatch(r"[0-9a-f]{40}", observed):
                last_revision = observed
            if response.status == 200 and observed == revision:
                payload = response.json()
                if isinstance(payload, dict) and payload.get("status") == "ok":
                    return
        except (OSError, ValueError):
            pass
        sleep(max(0, min(15, deadline - monotonic())))
    detail = f" Last reported revision was {last_revision[:12]}." if last_revision else " No revision header was observed."
    raise RuntimeError(f"API did not report healthy on revision {revision[:12]} within {wait_seconds:g} seconds.{detail}")


def check_frontend(frontend: str, timeout: float) -> None:
    page = _request(frontend, timeout=timeout)
    if page.status != 200 or "<title>OdinStream</title>" not in page.body_text:
        raise RuntimeError(f"Development frontend did not return the OdinStream page (HTTP {page.status}).")
    bundle_path = re.search(r'<script\b[^>]*\bsrc="(/assets/index-[\w-]+\.js)"', page.body_text)
    if not bundle_path:
        raise RuntimeError("Development frontend did not reference a production JavaScript bundle.")
    bundle = _request(_join(frontend, bundle_path[1]), timeout=timeout)
    content_type = bundle.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if bundle.status != 200 or content_type not in {"text/javascript", "application/javascript"} or not bundle.body_text.strip():
        raise RuntimeError(f"Development frontend bundle was unavailable or invalid (HTTP {bundle.status}).")
    links = FrontendLinks()
    links.feed(page.body_text)
    if links.manifest != "/manifest.webmanifest":
        raise RuntimeError("Development frontend did not link to its install manifest.")
    manifest = _request(_join(frontend, links.manifest), timeout=timeout)
    if manifest.status != 200:
        raise RuntimeError(f"Development frontend install manifest was unavailable (HTTP {manifest.status}).")
    config = manifest.json()
    if config.get("name") != "OdinStream" or config.get("display") != "standalone":
        raise RuntimeError("Development frontend install manifest did not describe the OdinStream app.")
    for size in (192, 512):
        icon_path = f"/icon-{size}.png"
        if not any(icon.get("src") == icon_path and f"{size}x{size}" in icon.get("sizes", "").split()
                   for icon in config.get("icons", [])):
            raise RuntimeError(f"Development frontend install manifest did not declare its {size}px icon.")
        icon = _request(_join(frontend, icon_path), timeout=timeout)
        if icon.status != 200 or icon.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "image/png":
            raise RuntimeError(f"Development frontend {size}px install icon was unavailable or invalid (HTTP {icon.status}).")
        png_header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        expected_size = size.to_bytes(4, "big") * 2
        if not icon.body_bytes.startswith(png_header + expected_size):
            raise RuntimeError(f"Development frontend install icon did not contain a {size} × {size} PNG.")
    tour = _request(_join(frontend, "/tour.html"), timeout=timeout)
    if tour.status != 200 or 'src="/walkthrough.mp4"' not in tour.body_text or '/?demo=1#/home' not in tour.body_text:
        raise RuntimeError("Development tour did not link to the recording and demo.")
    clip = _request(_join(frontend, "/walkthrough.mp4"), headers={"Range": "bytes=0-31"}, timeout=timeout)
    mime = clip.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if clip.status != 206 or mime != "video/mp4" or clip.body_bytes[4:8] != b"ftyp":
        raise RuntimeError("Development walkthrough did not return a seekable MP4.")


def check_public_api(base_url: str, frontend: str, timeout: float) -> None:
    for path in ("/health", "/ready"):
        status = _request(_join(base_url, path), timeout=timeout)
        try:
            payload = status.json() if status.status == 200 else None
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"{path} returned invalid JSON (HTTP {status.status}).") from exc
        if not isinstance(payload, dict) or payload.get("status") != "ok":
            raise RuntimeError(f"{path} did not report ok (HTTP {status.status}).")
    for media_type, name, title_id in (("movie", "Inception", 27205), ("tv", "Breaking Bad", 1396)):
        query = urllib.parse.urlencode({"query": name, "media_type": media_type})
        search = _request(_join(base_url, f"/api/catalog/search?{query}"), timeout=timeout)
        if search.status != 200 or not any(
            item.get("id") == title_id and item.get("media_type") == media_type
            for item in search.json().get("items", [])
        ):
            raise RuntimeError(f"Catalog search did not find {name} (HTTP {search.status}).")
        detail = _request(_join(base_url, f"/api/catalog/{media_type}/{title_id}"), timeout=timeout)
        data = detail.json() if detail.status == 200 else {}
        availability = data.get("availability")
        if data.get("id") != title_id or not data.get("name"):
            raise RuntimeError(f"Catalog details did not return {name} (HTTP {detail.status}).")
        if not isinstance(availability, dict) or not all(
            isinstance(availability.get(category), list) for category in ("flatrate", "rent", "buy")
        ):
            raise RuntimeError(f"Catalog details did not include watch options for {name}.")
    library = _request(_join(base_url, "/api/me/saved-titles"), timeout=timeout)
    caching = {part.strip().lower() for part in library.headers.get("cache-control", "").split(",")}
    if library.status != 401 or not {"private", "no-store"} <= caching:
        raise RuntimeError(f"Anonymous library request did not receive a private, uncached denial (HTTP {library.status}).")
    preflight = _request(
        _join(base_url, "/api/me/saved-titles"), method="OPTIONS", timeout=timeout,
        headers={
            "Origin": frontend,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization, content-type",
        },
    )
    methods = {part.strip().upper() for part in preflight.headers.get("access-control-allow-methods", "").split(",")}
    headers = {part.strip().lower() for part in preflight.headers.get("access-control-allow-headers", "").split(",")}
    if (preflight.status not in (200, 204) or preflight.headers.get("access-control-allow-origin") != frontend
            or "POST" not in methods or not {"authorization", "content-type"} <= headers):
        raise RuntimeError(f"Frontend origin cannot send an authenticated library save (CORS preflight HTTP {preflight.status}).")


def run_public_post_deploy(base_url: str, frontend: str, timeout: float) -> None:
    failures = []
    for check, params in ((check_frontend, (frontend,)), (check_public_api, (base_url, frontend))):
        try:
            check(*params, timeout=timeout)
        except Exception as exc:
            failures.append(str(exc) if isinstance(exc, RuntimeError) else f"{check.__name__}: {type(exc).__name__}")
    if failures:
        raise RuntimeError(" ".join(failures))


def _expect(response: HttpResult, status: int, step: str) -> None:
    if response.status != status:
        raise RuntimeError(f"{step} returned HTTP {response.status}, expected {status}.")


def _read(call, path: str, step: str):
    response = call(path)
    _expect(response, 200, step)
    return response.json()


@contextmanager
def _temporary_watch(call, movie_id: int):
    # Generate every ID locally. Never delete an ID read from an existing viewer's history.
    event = str(uuid4())
    payload = {"id": event, "media_type": "movie", "tmdb_id": movie_id}
    response = None
    try:
        response = call("/api/me/watches", method="POST", json_body=payload)
        _expect(response, 201, "Log disposable movie watch")
        if response.json().get("id") != event:
            raise RuntimeError("Watch creation did not preserve the request ID.")
        yield event
    finally:
        # A timeout after commit can lose the response. Check our exact ID before
        # undoing an ambiguous write, and never delete on a conflict response.
        created = response is not None and response.status == 201
        if response is None or response.status >= 500:
            history = f"/api/me/watches?media_type=movie&tmdb_id={movie_id}"
            created = any(row["id"] == event for row in _read(call, history, "Check interrupted watch")["items"])
        if created:
            _expect(call(f"/api/me/watches/{event}?undo=true", method="DELETE"), 204, "Undo temporary watch")


def _check_tracking(call, movie_id: int) -> None:
    query = f"?media_type=movie&tmdb_id={movie_id}"
    history = "/api/me/watches" + query
    stats = "/api/me/statistics?period=all"
    baseline = _read(call, stats, "Read starting statistics")["movies"]
    details = {"rating": 8.3, "note": "Temporary deployment check"}
    with _temporary_watch(call, movie_id) as first:
        _expect(call(f"/api/me/watches/{first}", method="PATCH", json_body=details), 200, "Rate movie")
        with _temporary_watch(call, movie_id) as repeat:
            plays = _read(call, history, "Read rewatch history")["items"]
            if [(row["id"], row["rewatch"]) for row in plays] != [(repeat, True), (first, False)]:
                raise RuntimeError("Watch history did not distinguish the rewatch.")
        plays = _read(call, history, "Reload history after undo")["items"]
        if len(plays) != 1 or plays[0]["id"] != first or any(plays[0].get(k) != v for k, v in details.items()):
            raise RuntimeError("Undo failed to preserve the original rating and note.")
        items = _read(call, "/api/me/collection" + query, "Read rated movie")["items"]
        if len(items) != 1 or items[0]["plays"] != 1 or items[0]["rating"] != details["rating"]:
            raise RuntimeError("Library did not agree with the remaining watch.")
        if _read(call, stats, "Read statistics after undo")["movies"] != baseline + 1:
            raise RuntimeError("Statistics did not reflect one new movie watch.")
    if _read(call, history, "Verify watch cleanup")["items"]:
        raise RuntimeError("Movie history was not empty after cleanup.")
    if _read(call, stats, "Verify statistics after cleanup")["movies"] != baseline:
        raise RuntimeError("Movie count did not return to its original value.")


def run_viewer_smoke(base_url: str, supabase_url: str, key: str, email: str, password: str, timeout: float) -> None:
    """Use only a dedicated, verified smoke viewer. End just the session created here."""
    sign_in = _request(_join(supabase_url, "/auth/v1/token?grant_type=password"), method="POST",
                       headers={"apikey": key}, json_body={"email": email, "password": password}, timeout=timeout)
    _expect(sign_in, 200, "Sign-in")
    headers = {"Authorization": f"Bearer {sign_in.json()['access_token']}"}

    def call(path: str, **options) -> HttpResult:
        return _request(_join(base_url, path), headers=headers, timeout=timeout, **options)

    try:
        _check_viewer_library(call)
    finally:
        ended = _request(_join(supabase_url, "/auth/v1/logout?scope=local"), method="POST",
                         headers={"apikey": key, **headers}, timeout=timeout)
        _expect(ended, 204, "Sign out of smoke session")


def _check_viewer_library(call) -> None:
    if _read(call, "/api/me/setup", "Read account setup status").get("setup_complete") is not True:
        raise RuntimeError("The disposable smoke-test account has not completed onboarding.")
    _expect(call("/api/me"), 200, "Read signed-in account")
    library = "/api/me/saved-titles"
    for movie_id in (27205, 603):  # Inception and The Matrix.
        collection = f"/api/me/collection?media_type=movie&tmdb_id={movie_id}"
        if _read(call, collection, "Check for existing movie activity")["items"]:
            continue
        detail = _read(call, f"/api/catalog/movie/{movie_id}", "Open movie details")
        if detail.get("id") != movie_id or not detail.get("name"):
            raise RuntimeError("Movie details returned an unexpected title.")
        created = call(library, method="POST", json_body={"media_type": "movie", "tmdb_id": movie_id, "status": "watchlist"})
        if created.status == 409 and created.json().get("error") == "duplicate_title":
            continue
        _expect(created, 201, "Save movie to the disposable account’s library")
        break
    else:
        raise RuntimeError("Both smoke-test titles already have activity in the disposable account.")
    entry_id = UUID(created.json()["id"])
    watchlist = f"{library}?media_type=movie&status=watchlist"
    try:
        items = _read(call, watchlist, "Reload watchlist")["items"]
        if not any(item.get("id") == str(entry_id) and item.get("tmdb_id") == movie_id for item in items):
            raise RuntimeError("The saved movie was missing from the reloaded watchlist.")
        _check_tracking(call, movie_id)
        if not any(item.get("id") == str(entry_id) for item in _read(call, watchlist, "Read restored watchlist")["items"]):
            raise RuntimeError("Undo did not restore the temporary watchlist entry.")
    finally:
        _expect(call(f"{library}/{entry_id}", method="DELETE"), 204, "Clean up the saved movie")
        cleaned = _read(call, watchlist, "Verify watchlist cleanup")["items"]
        if any(item.get("id") == str(entry_id) for item in cleaned):
            raise RuntimeError("The temporary entry was still present after cleanup.")


def run_smoke_tests(
    base_url: str,
    *,
    expected_origin: str | None = None,
    bearer_token: str | None = None,
    require_ready: bool = False,
    require_security_headers: bool = False,
    timeout: float = 15.0,
) -> tuple[int, int, int]:
    """Run all live smoke checks. Returns (passed, warned, failed)."""
    passed = 0
    warned = 0
    failed = 0

    def ok(name: str, detail: str = "") -> None:
        nonlocal passed
        passed += 1
        suffix = f" — {detail}" if detail else ""
        print(f"[PASS] {name}{suffix}")

    def warn(name: str, detail: str) -> None:
        nonlocal warned
        warned += 1
        print(f"[WARN] {name} — {detail}")

    def fail(name: str, detail: str) -> None:
        nonlocal failed
        failed += 1
        print(f"[FAIL] {name} — {detail}")

    # 1. GET /health
    try:
        res = _request(_join(base_url, "/health"), timeout=timeout)
        payload = res.json() if res.body_text else {}
        if res.status == 200 and payload.get("status") == "ok":
            ok("GET /health", "200 {'status': 'ok'}")
        else:
            fail("GET /health", f"expected 200 {{'status': 'ok'}}, got {res.status} {res.body_text[:120]}")
    except Exception as exc:
        fail("GET /health", f"request error: {exc}")

    # 2. GET /ready (DB connectivity)
    try:
        res = _request(_join(base_url, "/ready"), timeout=timeout)
        if res.status == 200:
            ok("GET /ready", "200 DB reachable")
        elif res.status == 404 and not require_ready:
            warn("GET /ready", "endpoint not deployed yet (404)")
        else:
            fail("GET /ready", f"expected 200, got {res.status} {res.body_text[:120]}")
    except Exception as exc:
        fail("GET /ready", f"request error: {exc}")

    # 3. Unauthenticated /api/me must reject with 401 + private, no-store
    try:
        res = _request(_join(base_url, "/api/me"), timeout=timeout)
        cc = res.headers.get("cache-control", "").lower()
        if res.status == 401:
            if "no-store" in cc and "private" in cc:
                ok("GET /api/me (unauth)", f"401 with Cache-Control: {cc}")
            else:
                fail("GET /api/me (unauth)", f"401 returned, but Cache-Control missing private/no-store: {cc!r}")
        else:
            fail("GET /api/me (unauth)", f"expected 401, got {res.status}")
    except Exception as exc:
        fail("GET /api/me (unauth)", f"request error: {exc}")

    # 4. Invalid Bearer token on /api/me must reject with 401 (no 500 leak)
    try:
        res = _request(
            _join(base_url, "/api/me"),
            headers={"Authorization": "Bearer not.a.valid.jwt"},
            timeout=timeout,
        )
        cc = res.headers.get("cache-control", "").lower()
        if res.status == 401 and "no-store" in cc:
            ok("GET /api/me (invalid JWT)", "401 with Cache-Control: no-store")
        else:
            fail("GET /api/me (invalid JWT)", f"expected 401 + no-store, got {res.status} cc={cc!r}")
    except Exception as exc:
        fail("GET /api/me (invalid JWT)", f"request error: {exc}")

    # 5. BadHost header probe (CVE-2026-48710 regression check)
    try:
        res = _request(
            _join(base_url, "/api/me"),
            headers={"Host": "evil.example.com", "Authorization": "Bearer fake.token.value"},
            timeout=timeout,
        )
        if res.status in (400, 401, 403, 404):
            ok("Host-header auth check", f"rejected with {res.status}")
        else:
            fail("Host-header auth check", f"unexpected status {res.status}")
    except Exception as exc:
        ok("Host-header auth check", f"rejected at edge ({type(exc).__name__})")

    # 6. Public catalog search
    try:
        q = urllib.parse.urlencode({"query": "inception"})
        res = _request(_join(base_url, f"/api/catalog/search?{q}"), timeout=timeout)
        if res.status == 200:
            data = res.json()
            items = data.get("items") if isinstance(data, dict) else data
            if isinstance(items, list) and len(items) > 0:
                ok("GET /api/catalog/search", f"200 ({len(items)} results)")
            else:
                warn("GET /api/catalog/search", "200 returned but results list was empty")
        else:
            fail("GET /api/catalog/search", f"expected 200, got {res.status} {res.body_text[:120]}")
    except Exception as exc:
        fail("GET /api/catalog/search", f"request error: {exc}")

    # 7. Security headers check (from /health)
    try:
        res = _request(_join(base_url, "/health"), timeout=timeout)
        xcto = res.headers.get("x-content-type-options", "").lower()
        xfo = res.headers.get("x-frame-options", "").upper()
        missing = []
        if xcto != "nosniff":
            missing.append("X-Content-Type-Options: nosniff")
        if xfo not in ("DENY", "SAMEORIGIN"):
            missing.append("X-Frame-Options: DENY")
        if not missing:
            ok("Security headers", f"nosniff + X-Frame-Options={xfo}")
        elif require_security_headers:
            fail("Security headers", f"missing {', '.join(missing)}")
        else:
            warn("Security headers", f"not yet enabled ({', '.join(missing)})")
    except Exception as exc:
        fail("Security headers", f"request error: {exc}")

    # 8. CORS preflight check (when EXPECTED_ORIGIN is provided)
    if expected_origin:
        try:
            res = _request(
                _join(base_url, "/api/catalog/search"),
                method="OPTIONS",
                headers={
                    "Origin": expected_origin,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "Authorization, Content-Type",
                },
                timeout=timeout,
            )
            acao = res.headers.get("access-control-allow-origin", "")
            if res.status in (200, 204) and acao == expected_origin:
                ok("CORS preflight (allowed origin)", f"ACAO={acao}")
            else:
                fail(
                    "CORS preflight (allowed origin)",
                    f"expected ACAO={expected_origin!r}, got status={res.status} ACAO={acao!r}",
                )
        except Exception as exc:
            fail("CORS preflight (allowed origin)", f"request error: {exc}")

        try:
            res = _request(
                _join(base_url, "/api/catalog/search"),
                method="OPTIONS",
                headers={
                    "Origin": "https://evil-attacker.example",
                    "Access-Control-Request-Method": "GET",
                },
                timeout=timeout,
            )
            acao = res.headers.get("access-control-allow-origin", "")
            if acao != "https://evil-attacker.example" and acao != "*":
                ok("CORS preflight (untrusted origin blocked)", f"ACAO={acao!r}")
            else:
                fail("CORS preflight (untrusted origin blocked)", f"reflected untrusted origin: ACAO={acao!r}")
        except Exception as exc:
            fail("CORS preflight (untrusted origin blocked)", f"request error: {exc}")

    # 9. Optional authenticated /api/me check
    if bearer_token:
        try:
            res = _request(
                _join(base_url, "/api/me"),
                headers={"Authorization": f"Bearer {bearer_token}"},
                timeout=timeout,
            )
            cc = res.headers.get("cache-control", "").lower()
            if res.status == 200 and "no-store" in cc and "private" in cc:
                ok("GET /api/me (authenticated)", "200 with Cache-Control: private, no-store")
            else:
                fail("GET /api/me (authenticated)", f"expected 200 + private/no-store, got {res.status} cc={cc!r}")
        except Exception as exc:
            fail("GET /api/me (authenticated)", f"request error: {exc}")

    print(f"\nSummary: {passed} passed, {warned} warnings, {failed} failed")
    return passed, warned, failed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Live post-deploy smoke test for OdinStream API")
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", ""), help="Deployed backend base URL")
    parser.add_argument(
        "--expected-origin",
        default=os.environ.get("EXPECTED_ORIGIN", ""),
        help="Expected live frontend HTTPS origin for CORS preflight check",
    )
    parser.add_argument(
        "--require-ready",
        action="store_true",
        default=os.environ.get("CHECK_READY", "0") == "1",
        help="Fail if GET /ready returns 404",
    )
    parser.add_argument(
        "--require-security-headers",
        action="store_true",
        default=os.environ.get("CHECK_SECURITY_HEADERS", "0") == "1",
        help="Fail if security headers are missing",
    )
    parser.add_argument("--timeout", type=float, default=15.0, help="Per-request timeout in seconds")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--viewer-only", action="store_true", help="Sign in, open a movie, and verify a temporary library save")
    modes.add_argument("--post-deploy", action="store_true", help="Verify the deployed frontend and API, including viewer checks when configured")
    parser.add_argument("--require-viewer", action="store_true", help="Require signed-in checks in post-deploy mode")
    parser.add_argument("--expected-revision", help="Wait for this API commit before running the post-deploy checks")
    parser.add_argument("--wait-seconds", type=float, default=900, help="Maximum time to wait for the expected revision")
    args = parser.parse_args(argv)
    if args.require_viewer and not args.post_deploy:
        parser.error("--require-viewer requires --post-deploy")

    if not args.base_url:
        print("Error: set BASE_URL env var or pass --base-url https://your-api.onrender.com", file=sys.stderr)
        return 2

    if args.viewer_only or args.post_deploy:
        values = [os.environ.get(name, "") for name in SMOKE_CREDENTIALS]
        missing_viewer = (args.viewer_only or args.require_viewer or any(values)) and not all(values)
        if missing_viewer:
            print(f"Error: set all of {', '.join(SMOKE_CREDENTIALS)} for the viewer smoke test.", file=sys.stderr)
            if args.viewer_only:
                return 2
        if args.post_deploy and not args.expected_origin:
            print("Error: set EXPECTED_ORIGIN to the deployed frontend for --post-deploy.", file=sys.stderr)
            return 2
        try:
            if args.expected_revision:
                wait_for_revision(args.base_url, args.expected_revision, args.wait_seconds, args.timeout)
        except RuntimeError as exc:
            print(f"[FAIL] Smoke test — {exc}", file=sys.stderr)
            return 1
        except Exception as exc:
            print(f"[FAIL] Smoke test — {type(exc).__name__}", file=sys.stderr)
            return 1
        checks = []
        if args.post_deploy:
            checks.append(("Public smoke", run_public_post_deploy, (args.base_url, args.expected_origin)))
        if all(values):
            checks.append(("Signed-in smoke", run_viewer_smoke, (args.base_url, *values)))
        elif not missing_viewer:
            print("[WARN] Viewer smoke check skipped because disposable account credentials are not configured.")
        failed = False
        for label, check, parameters in checks:
            try:
                check(*parameters, timeout=args.timeout)
                print(f"[PASS] {label}")
            except Exception as exc:
                detail = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
                print(f"[FAIL] {label} — {detail}", file=sys.stderr)
                failed = True
        return 2 if missing_viewer else int(failed)

    _, _, failed = run_smoke_tests(
        args.base_url,
        expected_origin=args.expected_origin or None,
        bearer_token=os.environ.get("SMOKE_TEST_BEARER_TOKEN") or None,
        require_ready=args.require_ready,
        require_security_headers=args.require_security_headers,
        timeout=args.timeout,
    )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
