"""Local regression checks for the deployed viewer smoke test."""

import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest.mock import patch

from test_deploy_smoke import HttpResult, SMOKE_CREDENTIALS, main, run_public_post_deploy, run_viewer_smoke, wait_for_revision


class SmokeCommandChecks(unittest.TestCase):
    def run_post_deploy(self, credentials):
        stdout, stderr = StringIO(), StringIO()
        with patch.dict(os.environ, dict.fromkeys(SMOKE_CREDENTIALS, credentials)), redirect_stdout(stdout), redirect_stderr(stderr):
            code = main([
                "--post-deploy", "--require-viewer", "--base-url", "https://api.example.invalid",
                "--expected-origin", "https://app.example.invalid",
            ])
        return code, stdout.getvalue(), stderr.getvalue()

    @patch("test_deploy_smoke.run_public_post_deploy")
    @patch("test_deploy_smoke.run_viewer_smoke")
    def test_required_credentials_are_reported_without_suppressing_public_check(self, viewer, public):
        code, stdout, stderr = self.run_post_deploy("")
        self.assertEqual(code, 2)
        self.assertIn("[PASS] Public smoke", stdout)
        self.assertIn("SMOKE_TEST_PASSWORD", stderr)
        public.assert_called_once()
        viewer.assert_not_called()

    @patch("test_deploy_smoke.run_public_post_deploy", side_effect=RuntimeError("Missing manifest"))
    @patch("test_deploy_smoke.run_viewer_smoke")
    def test_viewer_check_still_runs_when_public_check_fails(self, viewer, public):
        code, stdout, stderr = self.run_post_deploy("fixture")
        self.assertEqual(code, 1)
        self.assertIn("[PASS] Signed-in smoke", stdout)
        self.assertIn("[FAIL] Public smoke", stderr)
        self.assertIn("Missing manifest", stderr)
        public.assert_called_once()
        viewer.assert_called_once()


class RevisionWaitChecks(unittest.TestCase):
    @patch("test_deploy_smoke.sleep")
    @patch("test_deploy_smoke.monotonic", side_effect=[0, 0, 5, 5])
    @patch("test_deploy_smoke._request")
    def test_timeout_identifies_the_last_observed_revision(self, request, _monotonic, _sleep):
        request.return_value = HttpResult(200, {"x-odinstream-revision": "b" * 40}, '{"status":"ok"}')
        with self.assertRaisesRegex(RuntimeError, "revision aaaaaaaaaaaa.*Last reported revision was bbbbbbbbbbbb"):
            wait_for_revision("https://api.example.invalid", "a" * 40, 5, 5)

    @patch("test_deploy_smoke.sleep")
    @patch("test_deploy_smoke._request")
    def test_waits_for_matching_revision_and_healthy_response(self, request, sleep):
        revision = "a" * 40
        request.side_effect = [
            HttpResult(200, {"x-odinstream-revision": "b" * 40}, '{"status":"ok"}'),
            HttpResult(200, {"x-odinstream-revision": revision}, '{"status":"starting"}'),
            HttpResult(200, {"x-odinstream-revision": revision}, '{"status":"ok"}'),
        ]
        wait_for_revision("https://api.example.invalid", revision, 60, 5)
        self.assertEqual(request.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        self.assertEqual(request.call_args.kwargs["headers"], {"Cache-Control": "no-cache"})


class PublicSmokeChecks(unittest.TestCase):
    origin = "https://app.example.invalid"

    @staticmethod
    def frontend_responses():
        page = HttpResult(200, {}, (
            '<title>OdinStream</title><script src="/assets/index-test.js"></script>'
            '<link rel="manifest" href="/manifest.webmanifest">'
        ))
        bundle = HttpResult(200, {"content-type": "text/javascript"}, "const app = true;")
        manifest = HttpResult(200, {}, json.dumps({
            "name": "OdinStream", "display": "standalone",
            "icons": [{"src": f"/icon-{size}.png", "sizes": f"{size}x{size}"} for size in (192, 512)],
        }))
        return [page, bundle, manifest]

    @staticmethod
    def icon(size):
        header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + size.to_bytes(4, "big") * 2
        return HttpResult(200, {"content-type": "image/png"}, "", header)

    def api_responses(self, allowed_headers):
        health = HttpResult(200, {}, '{"status":"ok"}')
        movie = HttpResult(200, {}, '{"id":27205}')
        preflight = HttpResult(204, {
            "access-control-allow-origin": self.origin,
            "access-control-allow-methods": "GET, POST",
            "access-control-allow-headers": allowed_headers,
        }, "")
        return [health, health, movie, preflight]

    @patch("test_deploy_smoke._request")
    def test_accepts_valid_frontend_assets_and_api_responses(self, request):
        request.side_effect = [
            *self.frontend_responses(), self.icon(192), self.icon(512),
            *self.api_responses("Authorization, Content-Type"),
        ]
        run_public_post_deploy("https://api.example.invalid", self.origin, 1)
        self.assertEqual(request.call_count, 9)
        self.assertEqual(request.call_args.kwargs["headers"]["Origin"], self.origin)

    @patch("test_deploy_smoke._request")
    def test_rejects_wrong_size_icon(self, request):
        request.side_effect = [*self.frontend_responses(), self.icon(512), HttpResult(503, {}, "")]
        with self.assertRaisesRegex(RuntimeError, r"192 × 192 PNG.*\/health did not report ok"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)

    @patch("test_deploy_smoke._request")
    def test_rejects_preflight_without_authorization_header(self, request):
        request.side_effect = [
            *self.frontend_responses(), self.icon(192), self.icon(512),
            *self.api_responses("Content-Type"),
        ]
        with self.assertRaisesRegex(RuntimeError, "cannot send an authenticated library save"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)
        self.assertEqual(request.call_args.kwargs["method"], "OPTIONS")


class ViewerSmokeChecks(unittest.TestCase):
    def run_viewer_check(self):
        run_viewer_smoke(
            "https://api.example.invalid", "https://auth.example.invalid",
            "fixture-key", "viewer@example.invalid", "fixture-password", 1,
        )

    @staticmethod
    def response(status, **body):
        return HttpResult(status, {}, json.dumps(body))

    @patch("test_deploy_smoke._request")
    def test_duplicate_title_falls_back_and_only_cleans_up_new_entry(self, request):
        entry = {"id": "11111111-1111-4111-8111-111111111111", "tmdb_id": 603}
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=True),
            self.response(200),
            self.response(200, id=27205, name="Inception"),
            self.response(409, error="duplicate_title"),
            self.response(200, id=603, name="The Matrix"),
            self.response(201, **entry),
            self.response(200, items=[entry]),
            self.response(204),
            self.response(200, items=[]),
        ]
        self.run_viewer_check()
        deletes = [call.args[0] for call in request.call_args_list if call.kwargs.get("method") == "DELETE"]
        self.assertEqual(deletes, [f"https://api.example.invalid/api/me/saved-titles/{entry['id']}"])
        self.assertTrue(request.call_args.args[0].endswith("?media_type=movie&status=watchlist"))

    @patch("test_deploy_smoke._request")
    def test_unfinished_onboarding_stops_before_library_write(self, request):
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=False),
        ]
        with self.assertRaisesRegex(RuntimeError, "has not completed onboarding"):
            self.run_viewer_check()
        self.assertEqual(request.call_count, 2)
        self.assertTrue(request.call_args.args[0].endswith("/api/me/setup"))
