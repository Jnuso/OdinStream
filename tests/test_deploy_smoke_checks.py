"""Local regression checks for the deployed viewer smoke test."""

import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import BytesIO, StringIO
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.response import addinfourl
from urllib.request import HTTPSHandler, ProxyHandler, build_opener

from test_deploy_smoke import (
    HttpResult, SMOKE_CREDENTIALS, _check_tracking, _request, check_public_api, main, run_public_post_deploy, run_viewer_smoke,
    wait_for_revision,
)


class SmokeTransportChecks(unittest.TestCase):
    @patch("test_deploy_smoke.urllib.request.build_opener")
    def test_failed_probe_releases_response_stream(self, opener):
        url = "https://api.example.invalid/ready"
        stream = BytesIO(b'{"status":"database_unavailable"}')
        opener.return_value.open.side_effect = HTTPError(url, 503, "Unavailable", {"Retry-After": "3"}, stream)

        result = _request(url)

        self.assertEqual(result.status, 503)
        self.assertEqual(result.headers["retry-after"], "3")
        self.assertEqual(result.json(), {"status": "database_unavailable"})
        self.assertTrue(stream.closed)

    @patch("test_deploy_smoke.urllib.request.build_opener")
    def test_signed_request_rejects_plain_http_before_opening_a_connection(self, opener):
        for name in ("authorization", "ApiKey"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "require HTTPS"):
                _request("http://api.example.invalid/api/me", headers={name: "fixture"})
        opener.assert_not_called()

    @patch("test_deploy_smoke.urllib.request.build_opener")
    def test_signed_request_does_not_forward_credentials_on_redirect(self, opener):
        visited = []
        destination = "https://other.example.invalid/collect"

        class FixtureTransport(HTTPSHandler):
            def https_open(self, request):
                visited.append(request.full_url)
                response = addinfourl(BytesIO(), {"location": destination}, request.full_url, 302)
                response.msg = "Found"
                return response

        opener.side_effect = lambda *handlers: build_opener(ProxyHandler({}), FixtureTransport(), *handlers)
        original = "https://api.example.invalid/api/me"
        response = _request(original, headers={"Authorization": "Bearer fixture"})
        self.assertEqual(response.status, 302)
        self.assertEqual(visited, [original])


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
    @patch("test_deploy_smoke.monotonic", side_effect=[0, 0, 1, 16, 17, 32])
    @patch("test_deploy_smoke._request")
    def test_rollout_recovers_from_timeout_and_invalid_health_body(self, request, _monotonic, sleep):
        revision = "a" * 40
        headers = {"x-odinstream-revision": revision}
        request.side_effect = [
            TimeoutError("deployment has not started serving"),
            HttpResult(200, headers, "<html>gateway starting</html>"),
            HttpResult(200, headers, '{"status":"ok"}'),
        ]

        wait_for_revision("https://api.example.invalid", revision, 35, 10)

        self.assertEqual([probe.kwargs["timeout"] for probe in request.call_args_list], [10, 10, 3])
        self.assertEqual([pause.args for pause in sleep.call_args_list], [(15,), (15,)])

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

    @patch("test_deploy_smoke._request")
    def test_ready_http_200_with_malformed_body_identifies_the_probe(self, request):
        for body, reason in (("<html>gateway</html>", "returned invalid JSON"), ("[]", "did not report ok")):
            with self.subTest(body=body):
                request.side_effect = [HttpResult(200, {}, '{"status":"ok"}'), HttpResult(200, {}, body)]
                with self.assertRaisesRegex(RuntimeError, rf"/ready {reason} \(HTTP 200\)"):
                    check_public_api("https://api.example.invalid", self.origin, timeout=5)

    @patch("test_deploy_smoke._request")
    def test_api_liveness_does_not_hide_database_readiness_failure(self, request):
        base = "https://api.example.invalid"
        for status in (200, 503):
            with self.subTest(status=status):
                request.reset_mock()
                request.side_effect = [
                    HttpResult(200, {}, '{"status":"ok"}'),
                    HttpResult(status, {}, '{"status":"database_unavailable"}'),
                ]

                with self.assertRaisesRegex(RuntimeError, rf"/ready did not report ok \(HTTP {status}\)"):
                    check_public_api(base, self.origin, timeout=5)

                self.assertEqual([probe.args[0] for probe in request.call_args_list],
                                 [f"{base}/health", f"{base}/ready"])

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

    @staticmethod
    def tour_responses():
        return [
            HttpResult(200, {}, '<a href="/?demo=1#/home">Demo</a><video src="/walkthrough.mp4"></video>'),
            HttpResult(206, {"content-type": "video/mp4"}, "", b"\0\0\0\x20ftyp"),
        ]

    def api_responses(self, allowed_headers):
        health = HttpResult(200, {}, '{"status":"ok"}')
        catalog = []
        for media_type, name, title_id in (("movie", "Inception", 27205), ("tv", "Breaking Bad", 1396)):
            catalog.append(HttpResult(200, {}, json.dumps({"items": [{"id": title_id, "media_type": media_type}]})))
            catalog.append(HttpResult(200, {}, json.dumps({
                "id": title_id, "name": name, "availability": {"flatrate": [], "rent": [], "buy": []},
            })))
        preflight = HttpResult(204, {
            "access-control-allow-origin": self.origin,
            "access-control-allow-methods": "GET, POST",
            "access-control-allow-headers": allowed_headers,
        }, "")
        unauthorized = HttpResult(401, {"cache-control": "private, no-store"}, "")
        return [health, health, *catalog, unauthorized, preflight]

    @patch("test_deploy_smoke._request")
    def test_accepts_valid_frontend_assets_and_api_responses(self, request):
        request.side_effect = [
            *self.frontend_responses(), self.icon(192), self.icon(512), *self.tour_responses(),
            *self.api_responses("Authorization, Content-Type"),
        ]
        run_public_post_deploy("https://api.example.invalid", self.origin, 1)
        self.assertEqual(request.call_count, 15)
        self.assertEqual(request.call_args.kwargs["headers"]["Origin"], self.origin)

    @patch("test_deploy_smoke._request")
    def test_rejects_html_fallback_instead_of_recording(self, request):
        request.side_effect = [
            *self.frontend_responses(), self.icon(192), self.icon(512), self.tour_responses()[0],
            HttpResult(200, {"content-type": "text/html"}, "<html></html>"),
            *self.api_responses("Authorization, Content-Type"),
        ]
        with self.assertRaisesRegex(RuntimeError, "seekable MP4"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)
        self.assertEqual(request.call_args_list[6].kwargs["headers"], {"Range": "bytes=0-31"})

    @patch("test_deploy_smoke._request")
    def test_rejects_tv_details_without_watch_options(self, request):
        responses = self.api_responses("Authorization, Content-Type")
        responses[-3] = HttpResult(200, {}, '{"id":1396,"name":"Breaking Bad"}')
        request.side_effect = [*self.frontend_responses(), self.icon(192), self.icon(512), *self.tour_responses(), *responses]
        with self.assertRaisesRegex(RuntimeError, "did not include watch options for Breaking Bad"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)

    @patch("test_deploy_smoke._request")
    def test_rejects_library_response_without_private_cache_controls(self, request):
        responses = self.api_responses("Authorization, Content-Type")
        responses[-2] = HttpResult(401, {"cache-control": "public"}, "")
        request.side_effect = [*self.frontend_responses(), self.icon(192), self.icon(512), *self.tour_responses(), *responses]
        with self.assertRaisesRegex(RuntimeError, "did not receive a private, uncached denial"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)

    @patch("test_deploy_smoke._request")
    def test_rejects_wrong_size_icon(self, request):
        request.side_effect = [*self.frontend_responses(), self.icon(512), HttpResult(503, {}, "")]
        with self.assertRaisesRegex(RuntimeError, r"192 × 192 PNG.*\/health did not report ok"):
            run_public_post_deploy("https://api.example.invalid", self.origin, 1)

    @patch("test_deploy_smoke._request")
    def test_rejects_preflight_without_authorization_header(self, request):
        request.side_effect = [
            *self.frontend_responses(), self.icon(192), self.icon(512), *self.tour_responses(),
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
    @patch("test_deploy_smoke._check_tracking")
    def test_duplicate_title_falls_back_and_only_cleans_up_new_entry(self, tracking, request):
        entry = {"id": "11111111-1111-4111-8111-111111111111", "tmdb_id": 603}
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=True),
            self.response(200),
            self.response(200, items=[]),
            self.response(200, id=27205, name="Inception"),
            self.response(409, error="duplicate_title"),
            self.response(200, items=[]),
            self.response(200, id=603, name="The Matrix"),
            self.response(201, **entry),
            self.response(200, items=[entry]),
            self.response(200, items=[entry]),
            self.response(204),
            self.response(200, items=[]),
            self.response(204),
        ]
        self.run_viewer_check()
        self.assertEqual(tracking.call_args.args[1], 603)
        deletes = [call.args[0] for call in request.call_args_list if call.kwargs.get("method") == "DELETE"]
        self.assertEqual(deletes, [f"https://api.example.invalid/api/me/saved-titles/{entry['id']}"])
        self.assertTrue(request.call_args_list[-2].args[0].endswith("?media_type=movie&status=watchlist"))

    @patch("test_deploy_smoke._request")
    def test_failed_library_reload_still_removes_the_temporary_entry(self, request):
        entry = {"id": "11111111-1111-4111-8111-111111111111", "tmdb_id": 27205}
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=True),
            self.response(200),
            self.response(200, items=[]),
            self.response(200, id=27205, name="Inception"),
            self.response(201, **entry),
            self.response(503),
            self.response(204),
            self.response(200, items=[]),
            self.response(204),
        ]
        with self.assertRaisesRegex(RuntimeError, "Reload watchlist returned HTTP 503"):
            self.run_viewer_check()
        self.assertEqual(request.call_args_list[-3].kwargs["method"], "DELETE")
        self.assertTrue(request.call_args_list[-3].args[0].endswith(entry["id"]))

    @patch("test_deploy_smoke._request")
    def test_unfinished_onboarding_stops_before_library_write(self, request):
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=False),
            self.response(204),
        ]
        with self.assertRaisesRegex(RuntimeError, "has not completed onboarding"):
            self.run_viewer_check()
        self.assertEqual(request.call_count, 3)
        self.assertTrue(request.call_args_list[1].args[0].endswith("/api/me/setup"))
        self.assertTrue(request.call_args.args[0].endswith("/auth/v1/logout?scope=local"))

    @patch("test_deploy_smoke._request")
    def test_skip_existing_activity_and_end_only_this_session(self, request):
        request.side_effect = [
            self.response(200, access_token="fixture-token"),
            self.response(200, setup_complete=True),
            self.response(200),
            self.response(200, items=[{"plays": 1, "rating": 9}]),
            self.response(200, items=[{"favorite_at": "today"}]),
            self.response(204),
        ]
        with self.assertRaisesRegex(RuntimeError, "already have activity"):
            self.run_viewer_check()
        self.assertFalse(any(c.kwargs.get("method") for c in request.call_args_list[1:-1]))
        self.assertTrue(request.call_args.args[0].endswith("/auth/v1/logout?scope=local"))

    @patch("test_deploy_smoke.uuid4", side_effect=["first", "second"])
    @patch("test_deploy_smoke._request")
    def test_tracking_probe_preserves_first_play_and_restores_baseline(self, request, _ids):
        first = {"id": "first", "rewatch": False, "rating": 8.3, "note": "Temporary deployment check"}
        repeat = {"id": "second", "rewatch": True}
        request.side_effect = [
            self.response(200, movies=4),
            self.response(201, id="first"),
            self.response(200),
            self.response(201, id="second"),
            self.response(200, items=[repeat, first]),
            self.response(204),
            self.response(200, items=[first]),
            self.response(200, items=[{"plays": 1, "rating": 8.3}]),
            self.response(200, movies=5),
            self.response(204),
            self.response(200, items=[]),
            self.response(200, movies=4),
        ]
        _check_tracking(request, 603)
        self.assertEqual(request.call_args_list[2].kwargs["json_body"]["rating"], 8.3)
        self.assertEqual(request.call_args_list[5].args[0], "/api/me/watches/second?undo=true")
        self.assertEqual(request.call_args_list[9].args[0], "/api/me/watches/first?undo=true")

    @patch("test_deploy_smoke.uuid4", side_effect=["first", "second"])
    @patch("test_deploy_smoke._request")
    def test_rewatch_read_failure_undoes_both_temporary_plays(self, request, _ids):
        request.side_effect = [
            self.response(200, movies=0),
            self.response(201, id="first"),
            self.response(200),
            self.response(201, id="second"),
            self.response(503),
            self.response(204),
            self.response(204),
        ]
        with self.assertRaisesRegex(RuntimeError, "Read rewatch history returned HTTP 503"):
            _check_tracking(request, 603)
        undos = [c.args[0] for c in request.call_args_list if c.kwargs.get("method") == "DELETE"]
        self.assertEqual(undos, ["/api/me/watches/second?undo=true", "/api/me/watches/first?undo=true"])

    @patch("test_deploy_smoke.uuid4", return_value="temporary")
    @patch("test_deploy_smoke._request")
    def test_interrupted_create_only_undoes_a_confirmed_matching_id(self, request, _id):
        for response, rows, expected in (
            (TimeoutError(), [{"id": "temporary"}, {"id": "unrelated"}], 1),
            (self.response(503), [{"id": "unrelated"}], 0),
            (self.response(409), [], 0),
        ):
            with self.subTest(result=type(response).__name__):
                request.reset_mock()
                request.side_effect = [
                    self.response(200, movies=4), response, self.response(200, items=rows), self.response(204),
                ]
                with self.assertRaises((TimeoutError, RuntimeError)):
                    _check_tracking(request, 603)
                undos = [c.args[0] for c in request.call_args_list if c.kwargs.get("method") == "DELETE"]
                self.assertEqual(undos, ["/api/me/watches/temporary?undo=true"] * expected)
