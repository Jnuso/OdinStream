import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.settings import Settings


class HealthTest(unittest.TestCase):
    def test_health_returns_ok(self):
        with TestClient(app) as client:
            response = client.get('/health')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'status': 'ok'})

    def test_health_exposes_only_a_valid_render_revision(self):
        with TestClient(app) as client:
            with patch.dict("os.environ", {"RENDER_GIT_COMMIT": "a" * 40}):
                response = client.get("/health")
                self.assertEqual(response.headers["X-OdinStream-Revision"], "a" * 40)
                self.assertEqual(response.headers["Cache-Control"], "no-store")
            with patch.dict("os.environ", {"RENDER_GIT_COMMIT": "invalid"}):
                self.assertNotIn("X-OdinStream-Revision", client.get("/health").headers)

    def test_readiness_does_not_expose_database_connection_details(self):
        settings = Settings(
            supabase_url="https://example.test", jwt_secret="", cors_origins=(),
            database_url="postgresql://example.test/db",
        )
        failure = ConnectionError("database connection details: fixture-password")
        with (
            patch("app.main.get_settings", return_value=settings),
            patch("app.main._ready_until", 0),
            patch("app.main._ready_result", (False, "database_unavailable")),
            patch("app.main.get_pool", side_effect=failure) as pool,
            TestClient(app, client=("readiness-redaction", 50000)) as client,
            self.assertLogs("odinstream.resilience", level="WARNING") as logs,
        ):
            response = client.get("/ready")
            cached = client.get("/ready")
        pool.assert_called_once_with(settings.database_url)
        for result in (response, cached):
            self.assertEqual(result.status_code, 503)
            self.assertEqual(result.json(), {"status": "database_unavailable"})
        self.assertIn("ConnectionError", "\n".join(logs.output))
        self.assertNotIn("fixture-password", "\n".join(logs.output))


if __name__ == '__main__':
    unittest.main()
