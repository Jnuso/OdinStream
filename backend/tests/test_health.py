import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.main import app
from app.settings import Settings


class HealthTest(unittest.TestCase):
    def test_readiness_skips_database_access_when_unconfigured(self):
        settings = Settings(supabase_url="https://example.test", jwt_secret="", cors_origins=(), database_url="")
        with (
            patch("app.main.get_settings", return_value=settings),
            patch("app.main.get_pool") as get_pool,
            TestClient(app, client=("readiness-unconfigured", 50002)) as client,
        ):
            response = client.get("/ready")
            health = client.get("/health")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"status": "not_configured"})
        self.assertEqual(health.status_code, 200)
        get_pool.assert_not_called()

    def test_readiness_recovers_after_cached_database_failure_expires(self):
        settings = Settings(
            supabase_url="https://example.test", jwt_secret="", cors_origins=(),
            database_url="postgresql://example.test/db",
        )
        pool = MagicMock()
        cursor = pool.connection.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
        cursor.execute.side_effect = [ConnectionError("connection dropped"), None]
        cursor.fetchone.return_value = (1,)

        with (
            patch("app.main.get_settings", return_value=settings),
            patch("app.main._ready_until", 0),
            patch("app.main._ready_result", (False, "starting")),
            patch("app.main.monotonic", return_value=10) as clock,
            patch("app.main.get_pool", return_value=pool) as get_pool,
            TestClient(app, client=("readiness-recovery", 50001)) as client,
        ):
            with self.assertLogs("odinstream.resilience", level="WARNING"):
                failed = client.get("/ready")
            self.assertEqual(failed.status_code, 503)
            self.assertEqual(failed.json(), {"status": "database_unavailable"})
            self.assertEqual(client.get("/health").status_code, 200)

            clock.return_value = 12.99
            self.assertEqual(client.get("/ready").status_code, 503)
            get_pool.assert_called_once_with(settings.database_url)

            clock.return_value = 13
            recovered = client.get("/ready")
            self.assertEqual(recovered.status_code, 200)
            self.assertEqual(recovered.json(), {"status": "ok"})

        self.assertEqual(get_pool.call_count, 2)
        self.assertEqual(cursor.execute.call_count, 2)
        cursor.execute.assert_called_with("SELECT 1")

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
