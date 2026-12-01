import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch

from scripts import seed_demo


class DemoSeedTests(unittest.TestCase):
    def test_rejects_invalid_stored_credentials_for_any_viewer(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "demo.json"
            credentials = seed_demo.credentials(path)
            handle = seed_demo.VIEWERS[-1][0]
            credentials[handle]["password"] = []
            path.write_text(json.dumps(credentials), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, handle):
                seed_demo.credentials(path)

    def test_interrupted_credential_write_leaves_no_partial_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "demo.json"
            with patch.object(seed_demo.os, "fsync", side_effect=OSError("interrupted write")):
                with self.assertRaisesRegex(OSError, "interrupted write"):
                    seed_demo.credentials(path)
            self.assertEqual(list(path.parent.iterdir()), [])

    def test_concurrent_runs_share_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "demo.json"
            with ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(seed_demo.credentials, [path] * 4))
            self.assertEqual([result for result in results if result != results[0]], [])
            self.assertEqual(len(results[0]), 3)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_busy_database_stops_before_creating_viewers(self):
        settings = {
            "API_URL": "http://127.0.0.1:54321", "DB_URL": "unused",
            "PUBLISHABLE_KEY": "fixture", "SECRET_KEY": "fixture",
        }
        connection = MagicMock()
        connection.execute.return_value.fetchone.return_value = (False,)
        with (
            patch.object(seed_demo, "local_settings", return_value=settings),
            patch.object(seed_demo, "credentials", return_value={}),
            patch.object(seed_demo.psycopg, "connect") as connect,
            patch.object(seed_demo.httpx, "Client"),
            patch.object(seed_demo, "ensure_viewer") as viewer,
        ):
            connect.return_value.__enter__.return_value = connection
            with self.assertRaisesRegex(ValueError, "Another demo seed is running"):
                seed_demo.seed(Path("."), Path("unused"))
            viewer.assert_not_called()
            connection.execute.assert_called_once()
