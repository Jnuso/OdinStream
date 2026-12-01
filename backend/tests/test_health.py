import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app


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


if __name__ == '__main__':
    unittest.main()
