import io
import json
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient
from app.main import app
from app.settings import Settings, get_settings


class FakeResponse:
    def __init__(self, payload):
        self.payload = json.dumps(payload).encode()
    def __enter__(self):
        return io.BytesIO(self.payload)
    def __exit__(self, *args):
        pass


class AccountDeletionTest(unittest.TestCase):
    def setUp(self):
        self.id = str(uuid4())
        self.signing = "a-test-secret-that-is-longer-than-32-bytes"
        self.settings = Settings("https://example.supabase.co", self.signing, "", ())
        app.dependency_overrides[get_settings] = lambda: self.settings
        self.client = TestClient(app, client=(unittest.TestCase.id(self), 50000))
        token = jwt.encode({"sub": self.id, "email": "viewer@example.test", "aud": "authenticated",
                            "iss": self.settings.issuer, "exp": int(time.time()) + 600,
                            "role": "authenticated"}, self.signing, algorithm="HS256")
        self.headers = {"Authorization": "Bearer " + token}
        self.environment = {"SUPABASE_PUBLISHABLE_KEY": "public-test-key", "SUPABASE_SECRET_KEY": "secret-test-key"}

    def tearDown(self):
        app.dependency_overrides.clear()

    def call(self, password="correct"):
        return self.client.request("DELETE", "/api/me", headers=self.headers, json={"password": password})

    def test_success_targets_only_session_user(self):
        responses = [FakeResponse({"user": {"id": self.id}}), FakeResponse({})]
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open", side_effect=responses) as call:
            self.assertEqual(self.call().status_code, 204)
        self.assertEqual(call.call_count, 2)
        self.assertEqual(call.call_args_list[1].args[0].full_url, self.settings.issuer + "/admin/users/" + self.id)

    def test_wrong_password_or_different_user_never_deletes(self):
        error = HTTPError("https://example.supabase.co", 400, "bad", {}, None)
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open", side_effect=error) as call:
            self.assertEqual(self.call("wrong").status_code, 401)
            self.assertEqual(call.call_count, 1)
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open", return_value=FakeResponse({"user": {"id": str(uuid4())}})) as call:
            self.assertEqual(self.call().status_code, 401)
            self.assertEqual(call.call_count, 1)

    def test_unavailable_delete_does_not_report_success(self):
        error = HTTPError("https://example.supabase.co", 500, "error", {}, None)
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open", side_effect=[FakeResponse({"user": {"id": self.id}}), error]):
            self.assertEqual(self.call().status_code, 503)

    def test_missing_config_and_unauthenticated_fail_closed(self):
        with patch.dict("os.environ", {}, clear=True), patch("app.account_deletion._opener.open") as call:
            self.assertEqual(self.call().status_code, 503)
            call.assert_not_called()
        self.assertEqual(self.client.request("DELETE", "/api/me", json={"password": "x"}).status_code, 401)


class OAuthAccountDeletionTest(AccountDeletionTest):
    """Accounts that only sign in with Google confirm by signing in again."""

    def token(self, providers, oauth_at=None, **extra):
        claims = {"sub": self.id, "email": "viewer@example.test", "aud": "authenticated",
                  "iss": self.settings.issuer, "exp": int(time.time()) + 600, "role": "authenticated",
                  "app_metadata": {"provider": providers[0] if providers else "email", "providers": providers}}
        if oauth_at is not None:
            claims["amr"] = [{"method": "oauth", "timestamp": oauth_at}]
        claims.update(extra)
        return {"Authorization": "Bearer " + jwt.encode(claims, self.signing, algorithm="HS256")}

    def delete(self, headers, body=None):
        return self.client.request("DELETE", "/api/me", headers=headers, json={} if body is None else body)

    def test_recent_google_sign_in_deletes_without_password(self):
        headers = self.token(["google"], int(time.time()) - 60)
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open", return_value=FakeResponse({})) as call:
            self.assertEqual(self.delete(headers).status_code, 204)
        self.assertEqual(call.call_count, 1, "no password grant is attempted")
        request = call.call_args.args[0]
        self.assertEqual((request.get_method(), request.full_url), ("DELETE", self.settings.issuer + "/admin/users/" + self.id))

    def test_stale_missing_or_future_google_sign_in_requires_reauthentication(self):
        now = int(time.time())
        for oauth_at in (None, now - 601, now + 120):
            with self.subTest(oauth_at=oauth_at), patch.dict("os.environ", self.environment), \
                    patch("app.account_deletion._opener.open") as call:
                response = self.delete(self.token(["google"], oauth_at))
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json()["error"], "reauthentication_required")
                call.assert_not_called()

    def test_password_accounts_and_unknown_providers_still_need_a_password(self):
        now = int(time.time())
        for providers in (["email"], ["email", "google"], []):
            with self.subTest(providers=providers), patch.dict("os.environ", self.environment), \
                    patch("app.account_deletion._opener.open") as call:
                response = self.delete(self.token(providers, now))
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["error"], "password_required")
                call.assert_not_called()

    def test_malformed_claims_are_ignored(self):
        bad = self.token(["google"], amr="oauth", app_metadata={"providers": "google"})
        with patch.dict("os.environ", self.environment), patch("app.account_deletion._opener.open") as call:
            response = self.delete(bad)
        self.assertEqual(response.json()["error"], "password_required")
        call.assert_not_called()

    def test_oauth_deletion_fails_closed_without_configuration(self):
        with patch.dict("os.environ", {}, clear=True), patch("app.account_deletion._opener.open") as call:
            self.assertEqual(self.delete(self.token(["google"], int(time.time()))).status_code, 503)
            call.assert_not_called()
