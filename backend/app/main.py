"""API entry point for the Odin Stream backend."""

from contextlib import asynccontextmanager
from threading import Lock
from time import monotonic
import logging
import os
import re

from fastapi import FastAPI, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.account_deletion import router as account_deletion_router
from app.accounts import router as accounts_router
from app.collection import router as collection_router
from app.catalog import (
    close_tmdb_client,
    filtered_router as filtered_catalog_router,
    router as catalog_router,
)
from app.db import close_pools, get_pool
from app.error_tracking import capture_api_exception, create_error_tracker
from app.errors import APIError
from app.favorite_people import router as favorite_people_router
from app.favorite_titles import router as favorite_titles_router
from app.imports import router as imports_router
from app.library import router as library_router
from app.messages import router as messages_router
from app.recommendations import router as recommendations_router
from app.recommendation_cache import recommendation_cache
from app.security_middleware import (
    MaxBodySizeMiddleware,
    RateLimitMiddleware,
    RequestLoggingMiddleware,
    SecurityHeadersMiddleware,
)
from app.settings import get_settings
from app.social import router as social_router
from app.statistics import router as statistics_router
from app.tracking import router as tracking_router
from app.title_shares import router as title_shares_router
from app.viewing_stats import router as viewing_stats_router
from app.tmdb_resilience import check_database_ready, shutdown_catalog_executor

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(api: FastAPI):
    tracker = create_error_tracker()
    api.state.error_tracker = tracker
    try:
        yield
    finally:
        if tracker is not None:
            tracker.close(timeout=2)
        shutdown_catalog_executor()
        close_tmdb_client()
        close_pools()


app = FastAPI(title="Odin Stream API", lifespan=lifespan)
settings = get_settings()

# Starlette applies middlewares in reverse registration order (last added = outermost).
# Keeping CORSMiddleware outermost ensures 413/429 responses still include CORS headers.
_rate_limit_enabled = os.environ.get("RATE_LIMIT_ENABLED", "true").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
app.add_middleware(RateLimitMiddleware, enabled=_rate_limit_enabled)
app.add_middleware(GZipMiddleware, minimum_size=1400, compresslevel=4)
app.add_middleware(MaxBodySizeMiddleware, max_bytes=64 * 1024)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestLoggingMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=["Retry-After"],
)

app.include_router(accounts_router)
app.include_router(account_deletion_router)
app.include_router(catalog_router)
app.include_router(filtered_catalog_router)
app.include_router(library_router)
app.include_router(tracking_router)
app.include_router(collection_router)
app.include_router(statistics_router)
app.include_router(imports_router)
app.include_router(favorite_people_router)
app.include_router(favorite_titles_router)
app.include_router(social_router)
app.include_router(recommendations_router)
app.include_router(title_shares_router)
app.include_router(messages_router)
app.include_router(viewing_stats_router)


# Only anonymous, read-only catalog routes are reusable in an HTTP cache.
# Search text, private filters, errors and incomplete recommendation pages stay out.
PUBLIC_CATALOG = {
    "/api/catalog/trending": set(),
    "/api/catalog/{media_type}/{tmdb_id}": {"region"},
    "/api/catalog/tv/{tmdb_id}/seasons/{season_number}": set(),
    "/api/catalog/people/{person_id}": set(),
    "/api/catalog/people/{person_id}/credits": {"role"},
    "/api/catalog/streaming-services": {"view"},
    "/api/catalog/streaming-services/popular": set(),
}


@app.middleware("http")
async def response_cache_policy(request, call_next):
    response = await call_next(request)
    raw_path = request.scope.get("path", "")
    if (200 <= response.status_code < 300 and request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and raw_path != "/api/me/collection/metadata"):
        viewer_id = getattr(request.state, "authenticated_user_id", None)
        if viewer_id is not None:
            recommendation_cache.invalidate(viewer_id)
    if (
        raw_path == "/api/me"
        or raw_path.startswith("/api/me/")
        or request.headers.get("authorization")
    ):
        response.headers["Cache-Control"] = "private, no-store"
    elif raw_path.startswith("/api/catalog/"):
        route = getattr(request.scope.get("route"), "path", None)
        if (request.method == "GET" and response.status_code == 200 and route in PUBLIC_CATALOG
                and set(request.query_params) <= PUBLIC_CATALOG[route]):
            response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=300"
        else:
            response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(StarletteHTTPException)
def handle_http_error(_request, exc: StarletteHTTPException) -> JSONResponse:
    message = exc.detail if isinstance(exc.detail, str) else "The request could not be completed."
    return JSONResponse(
        status_code=exc.status_code,
        headers=exc.headers,
        content={"error": "http_error", "message": message},
    )


@app.exception_handler(RequestValidationError)
def handle_validation_error(_request, exc: RequestValidationError) -> JSONResponse:
    details = [
        {
            "field": ".".join(str(part) for part in error["loc"] if part != "body"),
            "message": error["msg"],
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={
            "error": "validation_error",
            "message": "Check the submitted information.",
            "details": details,
        },
    )


@app.exception_handler(APIError)
def handle_api_error(_request, exc: APIError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.error, "message": exc.message},
    )


@app.exception_handler(Exception)
def handle_unexpected_error(request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled application error", exc_info=exc)
    capture_api_exception(getattr(request.app.state, "error_tracker", None), exc)
    return JSONResponse(
        status_code=500,
        content={"error": "internal_error", "message": "An unexpected error occurred."},
    )


@app.get("/health")
def health(response: Response) -> dict[str, str]:
    """Report that the API process can respond to requests."""
    revision = os.environ.get("RENDER_GIT_COMMIT", "")
    if re.fullmatch(r"[0-9a-f]{40}", revision):
        response.headers["X-OdinStream-Revision"] = revision
    response.headers["Cache-Control"] = "no-store"
    return {"status": "ok"}


_ready_lock = Lock()
_ready_until = 0.0
_ready_result = (False, "starting")


@app.get("/ready")
def ready() -> JSONResponse:
    """Verify PostgreSQL pool connectivity for post-deploy readiness checks."""
    current = get_settings()
    if not current.database_url:
        return JSONResponse(status_code=503, content={"status": "not_configured"})
    global _ready_until, _ready_result
    with _ready_lock:
        if monotonic() >= _ready_until:
            _ready_result = check_database_ready(lambda: get_pool(current.database_url))
            _ready_until = monotonic() + 3
        ok, status = _ready_result
    if not ok:
        return JSONResponse(status_code=503, content={"status": status})
    return JSONResponse(status_code=200, content={"status": "ok"})
