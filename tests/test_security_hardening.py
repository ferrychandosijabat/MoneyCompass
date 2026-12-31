"""Security hardening tests for multi-user isolation, cookies, CORS, rate limiting, and upload bounds."""

from __future__ import annotations

import hashlib
import hmac
from pathlib import Path

from fastapi.testclient import TestClient

from app.api import auth as auth_mod
from app.api.main import app
from app.database import get_user_by_id, init_db


def _setup_security_env(tmp_path: Path, monkeypatch, filename: str = "sec.db") -> Path:
    db_path = tmp_path / filename
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    monkeypatch.delenv("SESSION_SECRET", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)
    return db_path


def test_admin_only_backup_sync_reference_and_hidden_settings(tmp_path: Path, monkeypatch) -> None:
    _setup_security_env(tmp_path, monkeypatch, "sec_admin.db")

    # Admin enables PIN
    with TestClient(app) as admin_client:
        assert admin_client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        # Admin can download backup.zip
        assert admin_client.get("/api/exports/backup.zip").status_code == 200

        # Internal security keys must never leak in preferences or JSON snapshot
        prefs = admin_client.get("/api/settings/preferences").json()
        snap_prefs = admin_client.get("/api/exports/json").json()["preferences"]
        for leaked_key in ("session_hmac_key", "allow_public_register", "auth_rate_limits", "auth_secret_hash"):
            assert leaked_key not in prefs
            assert leaked_key not in snap_prefs

    # Non-admin self-registers
    with TestClient(app) as user_client:
        r_reg = user_client.post(
            "/api/auth/register",
            json={"username": "member1", "display_name": "Member One", "mode": "pin", "secret": "654321"},
        )
        assert r_reg.status_code == 200
        assert user_client.get("/api/exports/backup.zip").status_code == 403
        assert user_client.post("/api/cloud/sync?mode=push").status_code == 403
        assert user_client.post("/api/ingest/reference").status_code == 403


def test_forged_legacy_cookie_rejected_and_https_sets_secure_flag(tmp_path: Path, monkeypatch) -> None:
    _setup_security_env(tmp_path, monkeypatch, "sec_cookie.db")

    with TestClient(app) as client:
        r_setup = client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"})
        assert r_setup.status_code == 200

        r_login = client.post(
            "/api/auth/login",
            json={"token": "123456"},
            headers={"X-Forwarded-Proto": "https"},
        )
        assert r_login.status_code == 200
        set_cookie = r_login.headers.get("set-cookie", "").lower()
        assert "httponly" in set_cookie
        assert "secure" in set_cookie

    # Forge cookie using the old hardcoded HMAC key "locafin-session-v1"
    u1 = get_user_by_id(1)
    assert u1 is not None
    forged_sig = hmac.new(
        str(u1["secret_hash"]).encode("utf-8"),
        b"locafin-session-v1",
        hashlib.sha256,
    ).hexdigest()

    with TestClient(app) as attacker:
        attacker.cookies.set(auth_mod.COOKIE_NAME, forged_sig)
        assert attacker.get("/api/transactions").status_code == 401


def test_cors_restriction_and_security_headers(tmp_path: Path, monkeypatch) -> None:
    _setup_security_env(tmp_path, monkeypatch, "sec_cors.db")

    with TestClient(app) as client:
        r_evil = client.get("/api/health", headers={"Origin": "https://evil.example"})
        assert r_evil.status_code == 200
        assert "access-control-allow-origin" not in {k.lower() for k in r_evil.headers.keys()}
        assert r_evil.headers.get("x-content-type-options") == "nosniff"
        assert r_evil.headers.get("x-frame-options") == "DENY"
        assert r_evil.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
        assert r_evil.headers.get("cache-control") == "no-store"

        r_local = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
        assert r_local.status_code == 200
        assert r_local.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_rate_limit_persists_in_db_and_resists_xff_spoof(tmp_path: Path, monkeypatch) -> None:
    _setup_security_env(tmp_path, monkeypatch, "sec_rl.db")

    with TestClient(app) as client:
        assert client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        client.post("/api/auth/logout")

        for i in range(auth_mod.MAX_FAILED_ATTEMPTS):
            r = client.post(
                "/api/auth/login",
                json={"token": "000000"},
                headers={"X-Forwarded-For": f"1.1.1.{i + 1}, 203.0.113.9"},
            )
            assert r.status_code == 401

        # Clear in-memory dict to simulate serverless cold start
        auth_mod._FAILED_ATTEMPTS.clear()

        r_blocked = client.post(
            "/api/auth/login",
            json={"token": "000000"},
            headers={"X-Forwarded-For": "2.2.2.2, 203.0.113.9"},
        )
        assert r_blocked.status_code == 429


def test_registration_policy_and_upload_size_limits(tmp_path: Path, monkeypatch) -> None:
    _setup_security_env(tmp_path, monkeypatch, "sec_reg_upload.db")

    with TestClient(app) as admin_client:
        assert admin_client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        r_pol = admin_client.post("/api/auth/registration-policy", json={"allow_register": False})
        assert r_pol.status_code == 200
        assert r_pol.json()["allow_register"] is False

        # Oversized restore JSON (> 25 MB) returns 413
        big_json = b" " * (25 * 1024 * 1024 + 1)
        r_big_restore = admin_client.post(
            "/api/exports/restore",
            files={"file": ("big.json", big_json, "application/json")},
        )
        assert r_big_restore.status_code == 413

        # Oversized ingest file (> 15 MB) returns 413
        big_csv = b"a" * (15 * 1024 * 1024 + 1)
        r_big_parse = admin_client.post(
            "/api/ingest/parse",
            files={"files": ("big.csv", big_csv, "text/csv")},
        )
        assert r_big_parse.status_code == 413

    with TestClient(app) as anon:
        st = anon.get("/api/auth/status").json()
        assert st["allow_register"] is False
        r_reg = anon.post(
            "/api/auth/register",
            json={"username": "blocked_user", "display_name": "Blocked", "mode": "pin", "secret": "9999"},
        )
        assert r_reg.status_code == 403
