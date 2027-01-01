"""Tests for all 5 platform upgrades: warm Turso sync rev, invite codes & self-service profile,
wallet-linked goal deposits, user-scoped bulk transaction mutations, and Indonesian bank/e-wallet parsers."""

from __future__ import annotations

import base64
import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import auth as auth_mod
from app.api.main import app
from app.cloud_sync import (
    ensure_fresh_from_turso,
    pull_from_turso,
    reset_sync_state,
    set_custom_transport,
)
from app.core.analytics import get_wallet_balances
from app.database import fetch_transactions, init_db, insert_transactions, upsert_wallet
from app.parsers.id_bank_statement_parsers import try_parse_indonesian_statement
from app.parsers.pdf_parser import _dispatch_statement_text


def _decode_arg(arg: dict[str, Any]) -> Any:
    t = arg.get("type")
    if t == "null":
        return None
    if t == "integer":
        return int(arg["value"])
    if t == "float":
        return float(arg["value"])
    if t == "blob":
        return base64.b64decode(arg["base64"])
    return arg.get("value")


def _encode_cell(val: Any) -> dict[str, Any]:
    if val is None:
        return {"type": "null"}
    if isinstance(val, int) and not isinstance(val, bool):
        return {"type": "integer", "value": str(val)}
    if isinstance(val, float):
        return {"type": "float", "value": val}
    if isinstance(val, (bytes, bytearray)):
        return {"type": "blob", "base64": base64.b64encode(bytes(val)).decode("ascii")}
    return {"type": "text", "value": str(val)}


def _make_mock_turso(expected_token: str) -> tuple[httpx.MockTransport, sqlite3.Connection]:
    cloud_conn = sqlite3.connect(":memory:", check_same_thread=False)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("authorization") == f"Bearer {expected_token}"
        payload = json.loads(request.content.decode("utf-8"))
        results: list[dict[str, Any]] = []
        for req in payload.get("requests", []):
            if req.get("type") == "close":
                results.append({"type": "ok", "response": {"type": "close"}})
                continue
            stmt = req.get("stmt", {})
            sql = str(stmt.get("sql", ""))
            args = [_decode_arg(a) for a in stmt.get("args", [])]
            try:
                cur = cloud_conn.execute(sql, args)
                cols = [{"name": d[0]} for d in (cur.description or [])]
                rows = [[_encode_cell(v) for v in r] for r in cur.fetchall()] if cols else []
                cloud_conn.commit()
                results.append(
                    {
                        "type": "ok",
                        "response": {
                            "type": "execute",
                            "result": {
                                "cols": cols,
                                "rows": rows,
                                "affected_row_count": max(0, cur.rowcount),
                            },
                        },
                    }
                )
            except Exception as exc:
                results.append({"type": "error", "error": {"message": str(exc)}})
        return httpx.Response(200, json={"results": results})

    return httpx.MockTransport(handler), cloud_conn


def test_warm_turso_instances_sync_via_remote_rev(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport, cloud_conn = _make_mock_turso("sync-rev-token")
    set_custom_transport(transport)
    reset_sync_state()
    monkeypatch.setenv("TURSO_DATABASE_URL", "libsql://mc-warm-test.turso.io")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "sync-rev-token")

    try:
        db_a = tmp_path / "warm_a.db"
        db_b = tmp_path / "warm_b.db"
        pull_from_turso(db_a)
        pull_from_turso(db_b)

        # Instance A writes a transaction -> bumps _mc_sync_meta rev in Turso
        insert_transactions(
            [
                {
                    "timestamp": "2026-12-31 09:00:00",
                    "type": "Expense",
                    "category": "Makan",
                    "amount": 25000.0,
                    "memo": "Dari A",
                    "wallet_raw": "BCA",
                }
            ],
            db_path=db_a,
        )

        # Instance B checks remote revision BEFORE writing its own transaction
        fresh = ensure_fresh_from_turso(db_b, force_check=True)
        assert fresh["enabled"] is True
        assert fresh["action"] == "pulled"
        assert len(fetch_transactions(db_path=db_b)) == 1

        insert_transactions(
            [
                {
                    "timestamp": "2026-12-31 10:00:00",
                    "type": "Expense",
                    "category": "Makan",
                    "amount": 35000.0,
                    "memo": "Dari B",
                    "wallet_raw": "BCA",
                }
            ],
            db_path=db_b,
        )

        # Instance A refreshes and must see BOTH transactions with distinct IDs
        ensure_fresh_from_turso(db_a, force_check=True)
        txs_a = fetch_transactions(db_path=db_a)
        assert len(txs_a) == 2
        assert {t["memo"] for t in txs_a} == {"Dari A", "Dari B"}
        assert len({t["id"] for t in txs_a}) == 2
    finally:
        set_custom_transport(None)
        reset_sync_state()
        cloud_conn.close()


def test_invite_code_and_self_service_profile_and_delete(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "invite_profile.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin_client:
        assert admin_client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        r_pol = admin_client.post(
            "/api/auth/registration-policy",
            json={"allow_register": True, "invite_code": "RAHASIA2027"},
        )
        assert r_pol.status_code == 200
        assert r_pol.json()["invite_code_required"] is True
        # Admin cannot delete self
        assert admin_client.post("/api/auth/delete-self", json={"current_secret": "123456"}).status_code == 400

    with TestClient(app) as anon:
        st = anon.get("/api/auth/status").json()
        assert st["invite_code_required"] is True
        assert "invite_code" not in st
        # Wrong invite code blocked
        assert (
            anon.post(
                "/api/auth/register",
                json={
                    "username": "guest_a",
                    "display_name": "Guest A",
                    "mode": "pin",
                    "secret": "445566",
                    "invite_code": "SALAH",
                },
            ).status_code
            == 403
        )
        # Valid invite code allowed
        r_ok = anon.post(
            "/api/auth/register",
            json={
                "username": "guest_a",
                "display_name": "Guest A",
                "mode": "pin",
                "secret": "445566",
                "invite_code": "RAHASIA2027",
            },
        )
        assert r_ok.status_code == 200

        # Self-service display name update
        r_prof = anon.put("/api/auth/profile", json={"display_name": "Guest Updated"})
        assert r_prof.status_code == 200
        assert r_prof.json()["current_user"]["display_name"] == "Guest Updated"

        # Wrong secret fails delete-self
        assert anon.post("/api/auth/delete-self", json={"current_secret": "000000"}).status_code == 401
        # Correct secret deletes own account and clears session
        r_del = anon.post("/api/auth/delete-self", json={"current_secret": "445566"})
        assert r_del.status_code == 200
        assert r_del.json()["deleted"] is True
        assert anon.get("/api/transactions").status_code == 401


def test_wallet_linked_goal_deposit_and_bulk_transactions(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "goals_bulk.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    upsert_wallet("BCA", initial_balance=1000000.0, db_path=db_path)

    with TestClient(app) as client:
        assert client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200

        # Wallet-linked goal deposit
        g = client.post(
            "/api/goals",
            json={"name": "Dana Darurat", "target_amount": 1000000.0},
        ).json()["item"]
        r_contrib = client.post(
            f"/api/goals/{g['id']}/contribute",
            json={"amount": 250000.0, "wallet_name": "BCA", "record_transaction": True},
        )
        assert r_contrib.status_code == 200
        assert r_contrib.json()["item"]["current_amount"] == 250000.0
        assert r_contrib.json()["item"]["transaction_recorded"] is True

        balances, _ = get_wallet_balances(db_path=db_path)
        bca = next(b for b in balances if b["name"] == "BCA")
        assert bca["balance"] == 750000.0

        # Create 1 more expense and 1 transfer for bulk action test
        client.post(
            "/api/transactions",
            json={
                "timestamp": "2026-12-31 11:00:00",
                "type": "Expense",
                "category": "Others",
                "amount": 15000.0,
                "memo": "Kopi",
                "wallet_raw": "BCA",
            },
        )
        client.post(
            "/api/transactions",
            json={
                "timestamp": "2026-12-31 12:00:00",
                "type": "Transfer",
                "category": "Transfer",
                "amount": 50000.0,
                "memo": "Pindah",
                "wallet_raw": "BCA -> Cash",
            },
        )
        all_txs = client.get("/api/transactions").json()["items"]
        tx_ids = [t["id"] for t in all_txs]

        # Bulk set_category skips Transfer safely
        r_cat = client.post(
            "/api/transactions/bulk",
            json={"tx_ids": tx_ids, "action": "set_category", "category": "Makan"},
        )
        assert r_cat.status_code == 200
        assert r_cat.json() == {"affected": 2, "skipped": 1}

        # Bulk set_wallet moves non-Transfer rows to Cash
        r_wal = client.post(
            "/api/transactions/bulk",
            json={"tx_ids": tx_ids, "action": "set_wallet", "wallet_raw": "Cash"},
        )
        assert r_wal.status_code == 200
        assert r_wal.json() == {"affected": 2, "skipped": 1}

    # Another user MUST NOT be able to bulk-delete admin's transaction IDs
    with TestClient(app) as user2:
        assert (
            user2.post(
                "/api/auth/register",
                json={"username": "other_u", "display_name": "Other", "mode": "pin", "secret": "987654"},
            ).status_code
            == 200
        )
        r_sec = user2.post(
            "/api/transactions/bulk",
            json={"tx_ids": tx_ids, "action": "delete"},
        )
        assert r_sec.status_code == 200
        assert r_sec.json()["affected"] == 0
        assert r_sec.json()["skipped"] == len(tx_ids)

    assert len(fetch_transactions(db_path=db_path)) == 3


def test_expanded_indonesian_bank_and_ewallet_parsers() -> None:
    samples = [
        (
            "BANK MANDIRI\nLivin' by Mandiri\n12/12/2026 Kopi Kenangan -25.000,00 DB\n13/12/2026 Gaji Bulanan 5.000.000,00 CR",
            "Mandiri",
            "Mandiri e-Statement",
        ),
        (
            "BANK JAGO\nKantong Utama\n2026-12-10 Makan Siang -Rp 45.000\n2026-12-11 Transfer dari Teman +Rp 100.000",
            "Bank Jago",
            "Bank Jago e-Statement",
        ),
        (
            "BANK RAKYAT INDONESIA\nBRImo\n14/12/2026 PLN Token 100.000 DB\n15/12/2026 Refund Belanja 20.000 CR",
            "BRI",
            "BRI e-Statement",
        ),
        (
            "DOMPET ANAK BANGSA\nLaporan Transaksi GoPay\n16 Des 2026 GoFood Ayam -Rp 32.000\n17 Des 2026 Top Up GoPay +Rp 200.000",
            "GoPay",
            "GoPay Statement",
        ),
        (
            "SHOPEEPAY\nAirPay International\n18/12/2026 14:20 Pembayaran QRIS Warung -Rp 18.000\n19/12/2026 09:00 Isi Saldo +Rp 150.000",
            "ShopeePay",
            "ShopeePay Statement",
        ),
    ]

    for text, expected_wallet, expected_label in samples:
        res = try_parse_indonesian_statement(text)
        assert res is not None, f"Failed to detect {expected_label}"
        rows, label = res
        assert label == expected_label
        assert len(rows) == 2
        assert all(r["wallet_raw"] == expected_wallet for r in rows)
        assert rows[0]["type"] == "Expense" and rows[0]["amount"] < 0
        assert rows[1]["type"] == "Income" and rows[1]["amount"] > 0

        dispatched_rows, dispatched_label = _dispatch_statement_text(text, [], "BCA")
        assert dispatched_label == expected_label
        assert len(dispatched_rows) == 2


def test_astro_receipt_uses_total_wallet_and_belanja_bulanan() -> None:
    from app.parsers.ocr_engine import parse_receipt_text

    sample = """
    Pesanan
    Metode Pembayaran BCA Virtual Account
    INV/AS/20270101/591/2852850/70431578
    Pengiriman 20 - 35 menit
    1x Setra Ramos Beras Premium Astro Goods 5kg Rp74.500
    1x ABC Saus Sambal Asli Botol 270ml Rp16.500
    Total Harga Barang Rp91.000
    Total Biaya Layanan Rp4.000
    Total Ongkir Rp15.000 Rp5.000
    Total Rp100.000
    """
    rows, _ = parse_receipt_text(sample, source_name="astro.jpg", default_wallet="Cash")
    assert len(rows) == 1
    row = rows[0]
    assert row["type"] == "Expense"
    assert row["amount"] == -100000.0
    assert row["wallet_raw"] == "BCA"
    assert row["category"] == "Belanja Bulanan"


def test_transaction_templates_crud_and_isolation(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "templates.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin:
        assert admin.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        r_add = admin.post(
            "/api/transaction-templates",
            json={
                "name": "Kopi Pagi",
                "type": "Expense",
                "category": "Makan",
                "subcategory": "Jajan",
                "amount": 25000,
                "memo": "Kopi Kenangan",
                "wallet_raw": "SeaBank",
            },
        )
        assert r_add.status_code == 200
        tpl_id = r_add.json()["item"]["id"]
        assert len(admin.get("/api/transaction-templates").json()["items"]) == 1

        # Templates must not leak into /api/settings/preferences
        assert "tx_templates" not in admin.get("/api/settings/preferences").json()

    with TestClient(app) as user2:
        assert (
            user2.post(
                "/api/auth/register",
                json={"username": "tpl_u2", "display_name": "Tpl User 2", "mode": "pin", "secret": "654321"},
            ).status_code
            == 200
        )
        assert user2.get("/api/transaction-templates").json()["items"] == []
        assert user2.delete(f"/api/transaction-templates/{tpl_id}").status_code == 404


def test_monthly_trend_and_fix_spending_and_bill_goal_updates(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "trend_crud.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as client:
        assert client.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        # Account 2 wallet
        acc2 = client.post("/api/accounts", json={"name": "Bisnis"}).json()["item"]
        client.post(
            "/api/wallets",
            json={"name": "Kas Bisnis", "initial_balance": 0.0, "account_id": acc2["id"]},
        )
        # Seed Nov & Dec 2026 transactions (Transfer must be excluded from trend)
        client.post(
            "/api/transactions",
            json={"timestamp": "2026-11-10 09:00:00", "type": "Income", "category": "Gaji", "amount": 5000000, "memo": "Gaji Nov", "wallet_raw": "BCA"},
        )
        client.post(
            "/api/transactions",
            json={"timestamp": "2026-11-12 12:00:00", "type": "Expense", "category": "Makan", "amount": 200000, "memo": "Makan Nov", "wallet_raw": "BCA"},
        )
        client.post(
            "/api/transactions",
            json={"timestamp": "2026-12-05 10:00:00", "type": "Transfer", "category": "Transfer", "amount": 900000, "memo": "TF", "wallet_raw": "BCA -> Cash"},
        )
        client.post(
            "/api/transactions",
            json={"timestamp": "2026-12-08 10:00:00", "type": "Expense", "category": "Belanja", "amount": 300000, "memo": "Biz Exp", "wallet_raw": "Kas Bisnis"},
        )

        # Trend scoped to account 1 excludes Kas Bisnis & Transfer
        tr = client.get("/api/monthly-trend?end_month=2026-12&months=6&account_id=1").json()["items"]
        assert len(tr) == 6
        nov = next(x for x in tr if x["month_key"] == "2026-11")
        dec = next(x for x in tr if x["month_key"] == "2026-12")
        assert nov["income"] == 5000000.0
        assert nov["expense"] == 200000.0
        assert nov["net"] == 4800000.0
        assert dec["expense"] == 0.0

        # Recurring bill update with future_preview_enabled
        bill = client.post(
            "/api/bills",
            json={
                "title": "Internet",
                "category": "IndiHome",
                "wallet": "BCA",
                "amount": 350000,
                "frequency": "MONTHLY",
                "due_day": 5,
                "next_due_date": "2027-01-05",
                "future_preview_enabled": True,
            },
        ).json()["item"]
        r_bup = client.put(
            f"/api/bills/{bill['id']}",
            json={"amount": 400000, "future_preview_enabled": False},
        )
        assert r_bup.status_code == 200
        assert r_bup.json()["item"]["amount"] == 400000.0
        assert r_bup.json()["item"]["future_preview_enabled"] is False

        # Budget Fix Spending flag
        r_bud = client.post(
            "/api/budgets",
            json={
                "category": "Kos",
                "month_key": "2026-12",
                "limit_amount": 1400000,
                "is_fix_spending": True,
                "name": "Sewa Kos",
            },
        )
        assert r_bud.status_code == 200
        assert r_bud.json()["item"]["is_fix_spending"] is True

        # Goal update
        g = client.post("/api/goals", json={"name": "Laptop", "target_amount": 10000000}).json()["item"]
        r_gup = client.put(f"/api/goals/{g['id']}", json={"name": "MacBook", "target_amount": 15000000})
        assert r_gup.status_code == 200
        assert r_gup.json()["item"]["name"] == "MacBook"
        assert r_gup.json()["item"]["target_amount"] == 15000000.0


def test_reset_financial_data_scopes_and_pin_guard(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "reset_data.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin:
        assert admin.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        acc2 = admin.post("/api/accounts", json={"name": "Side"}).json()["item"]
        admin.post("/api/wallets", json={"name": "Kas Side", "initial_balance": 200000.0, "account_id": acc2["id"]})
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-10 10:00:00", "type": "Expense", "category": "Makan", "amount": 50000, "memo": "Main Tx", "wallet_raw": "BCA"},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-11 10:00:00", "type": "Expense", "category": "Makan", "amount": 25000, "memo": "Side Tx", "wallet_raw": "Kas Side"},
        )

        # Wrong PIN rejected
        assert (
            admin.post(
                "/api/settings/reset-data",
                json={"scope": "account", "account_id": acc2["id"], "current_secret": "000000"},
            ).status_code
            == 401
        )

        # Account-scoped reset deletes only Side Tx, leaving Main Tx intact
        r_acc = admin.post(
            "/api/settings/reset-data",
            json={"scope": "account", "account_id": acc2["id"], "reset_wallet_balances": True, "current_secret": "123456"},
        )
        assert r_acc.status_code == 200
        assert r_acc.json()["counts"]["deleted_transactions"] == 1
        rem_txs = admin.get("/api/transactions").json()["items"]
        assert len(rem_txs) == 1
        assert rem_txs[0]["memo"] == "Main Tx"

    # Second user registers and adds their own tx
    with TestClient(app) as user2:
        assert (
            user2.post(
                "/api/auth/register",
                json={"username": "keepme", "display_name": "Keep Me", "mode": "pin", "secret": "654321"},
            ).status_code
            == 200
        )
        user2.post(
            "/api/transactions",
            json={"timestamp": "2026-12-12 10:00:00", "type": "Expense", "category": "Makan", "amount": 10000, "memo": "User2 Tx", "wallet_raw": "Cash"},
        )

    # Admin resets ALL of admin's own data -> must NOT delete User2's tx
    with TestClient(app) as admin2:
        assert admin2.post("/api/auth/login", json={"username": "admin", "token": "123456"}).status_code == 200
        r_all = admin2.post(
            "/api/settings/reset-data",
            json={"scope": "all", "reset_wallet_balances": True, "current_secret": "123456"},
        )
        assert r_all.status_code == 200
        assert admin2.get("/api/transactions").json()["items"] == []

    with TestClient(app) as user2_check:
        assert user2_check.post("/api/auth/login", json={"username": "keepme", "token": "654321"}).status_code == 200
        u2_txs = user2_check.get("/api/transactions").json()["items"]
        assert len(u2_txs) == 1
        assert u2_txs[0]["memo"] == "User2 Tx"


def test_monthly_overview_income_structure_and_memo_suggestions(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "overview_memo.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin:
        assert admin.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        acc2 = admin.post("/api/accounts", json={"name": "Sampingan"}).json()["item"]
        admin.post(
            "/api/wallets",
            json={"name": "Kas Sampingan", "initial_balance": 0.0, "account_id": acc2["id"]},
        )
        admin.post("/api/categories", json={"name": "Gaji", "type": "INCOME"})
        admin.post("/api/categories", json={"name": "Bonus", "type": "INCOME"})
        admin.post("/api/categories", json={"name": "Makan", "type": "EXPENSE"})

        # Income categories + Transfer (Transfer must NOT appear in income_structure)
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-02 09:00:00", "type": "Income", "category": "Gaji", "amount": 6000000, "memo": "Gaji Des", "wallet_raw": "BCA"},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-04 10:00:00", "type": "Income", "category": "Bonus", "amount": 2000000, "memo": "Bonus Proyek", "wallet_raw": "BCA"},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-05 11:00:00", "type": "Transfer", "category": "Transfer", "amount": 500000, "memo": "Pindah Dana", "wallet_raw": "BCA -> Cash", "fee_amount": 2500},
        )
        # Repeated memo in account 1 and distinct memo in account 2
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-06 08:00:00", "type": "Expense", "category": "Makan", "subcategory": "Jajan", "amount": 24000, "memo": "Kopi Pagi", "wallet_raw": "BCA"},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-07 08:00:00", "type": "Expense", "category": "Makan", "subcategory": "Jajan", "amount": 26000, "memo": "Kopi Pagi", "wallet_raw": "Cash"},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-08 08:00:00", "type": "Expense", "category": "Belanja", "amount": 50000, "memo": "Kopi Rapat", "wallet_raw": "Kas Sampingan"},
        )

        ov = admin.get("/api/monthly-overview?month_key=2026-12&account_id=1").json()
        inc_struct = ov.get("income_structure", [])
        assert len(inc_struct) == 2
        assert inc_struct[0]["category"] == "Gaji" and inc_struct[0]["amount"] == 6000000.0
        assert inc_struct[0]["pct"] == 75.0
        assert inc_struct[1]["category"] == "Bonus" and inc_struct[1]["amount"] == 2000000.0
        assert inc_struct[1]["pct"] == 25.0
        assert all(it["category"] != "Transfer" for it in inc_struct)

        # Memo suggestions scoped to account 1 and deduplicated
        s_acc1 = admin.get("/api/transactions/memo-suggestions?q=kop&tx_type=Expense&account_id=1").json()["items"]
        assert len(s_acc1) == 1
        assert s_acc1[0]["memo"] == "Kopi Pagi"
        assert s_acc1[0]["category"] == "Makan"
        assert s_acc1[0]["subcategory"] == "Jajan"
        assert s_acc1[0]["source_wallet"] == "Cash"
        assert s_acc1[0]["use_count"] == 2

        # Memo suggestions scoped to account 2
        s_acc2 = admin.get(
            f"/api/transactions/memo-suggestions?q=kop&tx_type=Expense&account_id={acc2['id']}"
        ).json()["items"]
        assert len(s_acc2) == 1
        assert s_acc2[0]["memo"] == "Kopi Rapat"

        # Transfer fee without explicit fee_category was recorded
        txs = admin.get("/api/transactions").json()["items"]
        assert any(str(t["memo"]).startswith("Transfer Fee (BCA -> Cash)") for t in txs)

    # Another user must not see admin's memo suggestions
    with TestClient(app) as user2:
        assert (
            user2.post(
                "/api/auth/register",
                json={"username": "memo_u2", "display_name": "Memo U2", "mode": "pin", "secret": "654321"},
            ).status_code
            == 200
        )
        assert user2.get("/api/transactions/memo-suggestions?q=kop").json()["items"] == []


def test_reset_data_modes_transactions_only_and_full(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "reset_modes.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    auth_mod.reset_rate_limiter()
    init_db(db_path)

    with TestClient(app) as admin:
        assert admin.post("/api/auth/setup", json={"mode": "pin", "secret": "123456"}).status_code == 200
        admin.post("/api/wallets", json={"name": "Tabungan", "initial_balance": 500000.0})
        admin.post("/api/categories", json={"name": "Kopi", "type": "EXPENSE"})
        admin.post(
            "/api/goals",
            json={"name": "Liburan", "target_amount": 3000000.0, "current_amount": 100000.0},
        )
        admin.post(
            "/api/bills",
            json={
                "title": "Internet",
                "category": "Kopi",
                "wallet": "Tabungan",
                "amount": 300000.0,
                "frequency": "MONTHLY",
                "due_day": 10,
                "next_due_date": "2027-01-10",
            },
        )
        admin.post(
            "/api/debts",
            json={"title": "Cicilan HP", "counterparty": "Toko", "debt_type": "DEBT_OWED", "principal_amount": 1000000.0},
        )
        admin.post(
            "/api/transactions",
            json={"timestamp": "2026-12-10 10:00:00", "type": "Expense", "category": "Kopi", "amount": 25000, "memo": "Latte", "wallet_raw": "Tabungan"},
        )

        # 1) transactions_only (keep wallet balance) -> deletes tx only, keeps goals/wallets/categories/bills/debts & balance
        r_tx_keep = admin.post(
            "/api/settings/reset-data",
            json={"scope": "account", "account_id": 1, "mode": "transactions_only", "reset_wallet_balances": False, "current_secret": "123456"},
        )
        assert r_tx_keep.status_code == 200
        assert r_tx_keep.json()["counts"]["deleted_transactions"] == 1
        assert admin.get("/api/transactions").json()["items"] == []
        assert len(admin.get("/api/goals").json()["items"]) == 1
        wallets = admin.get("/api/wallets").json()["items"]
        tab = next(w for w in wallets if w["name"] == "Tabungan")
        assert tab["initial_balance"] == 500000.0

        # 2) transactions_only (reset wallet balance to 0)
        r_tx_zero = admin.post(
            "/api/settings/reset-data",
            json={"scope": "account", "account_id": 1, "mode": "transactions_only", "reset_wallet_balances": True, "current_secret": "123456"},
        )
        assert r_tx_zero.status_code == 200
        wallets_after = admin.get("/api/wallets").json()["items"]
        tab_after = next(w for w in wallets_after if w["name"] == "Tabungan")
        assert tab_after["initial_balance"] == 0.0
        assert len(admin.get("/api/goals").json()["items"]) == 1
        assert len(admin.get("/api/bills").json()["items"]) == 1
        assert len(admin.get("/api/debts").json()["items"]) == 1

        # 3) full reset (scope="all") -> deletes wallets, categories, bills, goals, debts
        r_full = admin.post(
            "/api/settings/reset-data",
            json={"scope": "all", "mode": "full", "current_secret": "123456"},
        )
        assert r_full.status_code == 200
        assert r_full.json()["counts"]["deleted_wallets"] >= 1
        assert r_full.json()["counts"]["deleted_goals"] == 1
        assert r_full.json()["counts"]["deleted_bills"] == 1
        assert r_full.json()["counts"]["deleted_debts"] == 1
        assert admin.get("/api/wallets").json()["items"] == []
        assert admin.get("/api/goals").json()["items"] == []
        assert admin.get("/api/bills").json()["items"] == []
        assert admin.get("/api/debts").json()["items"] == []
        assert admin.get("/api/categories").json()["custom_items"] == []
