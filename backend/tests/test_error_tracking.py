import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sentry_sdk import Client
from sentry_sdk.transport import Transport

from app.error_tracking import APP_DIRECTORY, capture_api_exception, create_error_tracker
from app.main import handle_unexpected_error


class CapturingTransport(Transport):
    def __init__(self):
        super().__init__()
        self.events = []

    def capture_envelope(self, envelope):
        self.events.append(envelope.get_event())


class ErrorTrackingTest(unittest.TestCase):
    def test_telemetry_failure_preserves_the_api_error_response(self):
        app = FastAPI()
        app.add_exception_handler(Exception, handle_unexpected_error)
        tracker = Mock(spec=Client)
        tracker.capture_event.side_effect = ConnectionError("telemetry unavailable")
        app.state.error_tracker = tracker

        @app.get("/fixture")
        def broken_route():
            raise RuntimeError("request failed")

        with (
            self.assertLogs("app.main", "ERROR"),
            self.assertLogs("app.error_tracking", "WARNING") as logs,
            TestClient(app, raise_server_exceptions=False) as client,
        ):
            response = client.get("/fixture")

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"error": "internal_error", "message": "An unexpected error occurred."})
        self.assertEqual(tracker.capture_event.call_count, 1)
        self.assertIn("Could not report the API exception to Sentry", logs.output[0])

    def test_unexpected_http_failure_is_reported_and_returns_generic_error(self):
        app = FastAPI()
        app.add_exception_handler(Exception, handle_unexpected_error)
        app.state.error_tracker = tracker = object()
        failure = RuntimeError("fixture-private-message")

        @app.get("/fixture")
        def broken_route():
            raise failure

        with (
            patch("app.main.capture_api_exception") as capture,
            self.assertLogs("app.main", "ERROR"),
            TestClient(app, raise_server_exceptions=False) as client,
        ):
            response = client.get("/fixture")
        capture.assert_called_once_with(tracker, failure)
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"error": "internal_error", "message": "An unexpected error occurred."})

    def test_an_empty_dsn_does_not_start_the_sdk(self):
        with patch.dict("os.environ", {"SENTRY_DSN": ""}):
            self.assertIsNone(create_error_tracker())

    def test_an_invalid_dsn_does_not_break_startup(self):
        with patch.dict("os.environ", {"SENTRY_DSN": "invalid"}), self.assertLogs("app.error_tracking", "WARNING"):
            self.assertIsNone(create_error_tracker())

    def test_sdk_envelope_contains_safe_stack_data_without_exception_details(self):
        transport = CapturingTransport()
        with (patch.dict("os.environ", {"SENTRY_DSN": "https://public@example.test/1", "SENTRY_ENVIRONMENT": "test"}),
              patch("app.error_tracking.Client", side_effect=lambda **options: Client(transport=transport, **options))):
            tracker = create_error_tracker()
        self.assertIsNotNone(tracker)
        self.addCleanup(tracker.close)
        source = compile("raise ValueError('fixture-private-message')", str(APP_DIRECTORY / "fixture.py"), "exec")
        try:
            exec(source)
        except ValueError as error:
            capture_api_exception(tracker, error)

        event, = transport.events
        self.assertEqual(event["tags"], {"source": "api"})
        self.assertEqual(event["environment"], "test")
        failure, = event["exception"]["values"]
        self.assertEqual(failure["type"], "ValueError")
        frame, = failure["stacktrace"]["frames"]
        self.assertEqual(frame["filename"], "app/fixture.py")
        self.assertEqual(frame["lineno"], 1)
        self.assertNotIn("fixture-private-message", str(event))
        self.assertNotIn("request", event)
        self.assertNotIn("user", event)
