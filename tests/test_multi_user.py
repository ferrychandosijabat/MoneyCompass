"""Integration tests for multi-user authentication and strict per-user data isolation."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.auth import reset_rate_limiter
from app.api.main import app
from app.database import init_db


def test_multi_user_strict_data_isolation_and_admin_management(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "multi_user.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin_client:
        # 1. Admin sets up PIN and creates a wallet + transaction + debt
        r_setup = admin_client.post(
            "/api/auth/setup",
            json={"mode": "pin", "secret": "1234", "current_secret": ""},
        )
        assert r_setup.status_code == 200

        r_w1 = admin_client.post(
            "/api/wallets",
            json={"name": "SeaBank", "initial_balance": 500000.0, "is_active": True},
        )
        assert r_w1.status_code == 200

        r_tx1 = admin_client.post(
            "/api/transactions",
            json={
                "timestamp": "2026-12-31 10:00:00",
                "type": "Expense",
                "category": "Makan",
                "amount": 25000,
                "memo": "Sarapan Ferry",
                "wallet_raw": "SeaBank",
            },
        )
        assert r_tx1.status_code == 200

        r_debt1 = admin_client.post(
            "/api/debts",
            json={
                "title": "Cicilan Ferry",
                "debt_type": "DEBT_OWED",
                "principal_amount": 100000,
                "installment_months": 2,
            },
        )
        assert r_debt1.status_code == 200

        # 2. Admin creates User 2 (budi)
        r_create_u2 = admin_client.post(
            "/api/auth/users",
            json={
                "username": "budi",
                "display_name": "Budi",
                "mode": "pin",
                "secret": "5678",
                "role": "user",
            },
        )
        assert r_create_u2.status_code == 200
        u2_id = r_create_u2.json()["item"]["id"]
        assert u2_id > 1

    # 3. Separate client logs in as Budi -> must NOT see Ferry's data
    with TestClient(app) as budi_client:
        # Unauthenticated request must be rejected once multi-user is active
        assert budi_client.get("/api/transactions").status_code == 401

        r_login = budi_client.post(
            "/api/auth/login",
            json={"username": "budi", "token": "5678"},
        )
        assert r_login.status_code == 200
        assert r_login.json()["current_user"]["username"] == "budi"

        budi_txs = budi_client.get("/api/transactions").json()["items"]
        assert budi_txs == []

        budi_debts = budi_client.get("/api/debts").json()["items"]
        assert budi_debts == []

        # Budi can create his own "SeaBank" wallet without colliding with Ferry's "SeaBank"
        r_bw = budi_client.post(
            "/api/wallets",
            json={"name": "SeaBank", "initial_balance": 100000.0, "is_active": True},
        )
        assert r_bw.status_code == 200

        r_btx = budi_client.post(
            "/api/transactions",
            json={
                "timestamp": "2026-12-31 11:00:00",
                "type": "Expense",
                "category": "Transportasi",
                "amount": 15000,
                "memo": "Ojek Budi",
                "wallet_raw": "SeaBank",
            },
        )
        assert r_btx.status_code == 200
        assert len(budi_client.get("/api/transactions").json()["items"]) == 1

        # Non-admin Budi cannot access admin user-management endpoints
        assert budi_client.get("/api/auth/users").status_code == 403
        assert (
            budi_client.post(
                "/api/auth/users",
                json={"username": "hacker", "mode": "pin", "secret": "9999"},
            ).status_code
            == 403
        )

    # 4. Admin logs back in -> still sees only Ferry's 1 transaction, and can delete Budi cleanly
    with TestClient(app) as admin_client2:
        r_adm_login = admin_client2.post(
            "/api/auth/login",
            json={"username": "ferry", "token": "1234"},
        )
        assert r_adm_login.status_code == 200
        ferry_txs = admin_client2.get("/api/transactions").json()["items"]
        assert len(ferry_txs) == 1
        assert ferry_txs[0]["memo"] == "Sarapan Ferry"

        r_del = admin_client2.delete(f"/api/auth/users/{u2_id}")
        assert r_del.status_code == 200
        assert len(admin_client2.get("/api/transactions").json()["items"]) == 1


def test_public_self_registration_creates_empty_isolated_workspace(tmp_path, monkeypatch) -> None:
    db_path = tmp_path / "register_test.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)

    init_db(db_path)

    # Registration is blocked until admin sets their own PIN/Password
    with TestClient(app) as anon:
        r_blocked = anon.post(
            "/api/auth/register",
            json={"username": "sari", "display_name": "Sari", "mode": "pin", "secret": "4321"},
        )
        assert r_blocked.status_code == 400

    # Admin enables PIN
    with TestClient(app) as admin_client:
        assert admin_client.post("/api/auth/setup", json={"mode": "pin", "secret": "1234"}).status_code == 200
        assert (
            admin_client.post(
                "/api/transactions",
                json={
                    "timestamp": "2026-12-31 09:00:00",
                    "type": "Expense",
                    "category": "Makan",
                    "amount": 30000,
                    "memo": "Data Admin",
                    "wallet_raw": "Cash",
                },
            ).status_code
            == 200
        )

    # New user self-registers -> automatically gets HttpOnly cookie & empty workspace
    with TestClient(app) as sari_client:
        r_reg = sari_client.post(
            "/api/auth/register",
            json={"username": "sari", "display_name": "Sari", "mode": "pin", "secret": "4321"},
        )
        assert r_reg.status_code == 200
        body = r_reg.json()
        assert body["authenticated"] is True
        assert body["current_user"]["username"] == "sari"
        assert body["current_user"]["role"] == "user"
        assert sari_client.get("/api/transactions").json()["items"] == []
        assert sari_client.get("/api/auth/users").status_code == 403
