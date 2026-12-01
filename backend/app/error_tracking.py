"""Send minimized exception events to Sentry when configured."""

import logging
import os
from pathlib import Path
from traceback import walk_tb

from sentry_sdk import Client

logger = logging.getLogger(__name__)
APP_DIRECTORY = Path(__file__).resolve().parent


def create_error_tracker() -> Client | None:
    dsn = os.environ.get("SENTRY_DSN", "").strip()
    if not dsn:
        return None
    try:
        return Client(
            dsn=dsn,
            environment=os.environ.get("SENTRY_ENVIRONMENT") or "production",
            release=os.environ.get("SENTRY_RELEASE") or os.environ.get("RENDER_GIT_COMMIT"),
            default_integrations=False,
            auto_enabling_integrations=False,
            send_client_reports=False,
            data_collection={"stack_frame_variables": False, "frame_context_lines": 0, "http_bodies": []},
        )
    except Exception:
        logger.warning("Could not initialize API error tracking. Check the Sentry configuration.")
        return None


def capture_api_exception(client: Client | None, error: Exception) -> None:
    if client is None:
        return
    try:
        frames = []
        for frame, line in walk_tb(error.__traceback__):
            filename = Path(frame.f_code.co_filename)
            if not filename.is_absolute():
                continue
            try:
                relative = filename.relative_to(APP_DIRECTORY)
            except ValueError:
                continue
            frames.append({"filename": f"app/{relative.as_posix()}", "function": frame.f_code.co_name,
                           "lineno": line, "in_app": True})
        client.capture_event({
            "level": "error",
            "tags": {"source": "api"},
            "exception": {"values": [{"type": type(error).__name__, "value": "Unexpected API exception",
                                      "stacktrace": {"frames": frames}}]},
        })
    except Exception:
        logger.warning("Could not report the API exception to Sentry.")
