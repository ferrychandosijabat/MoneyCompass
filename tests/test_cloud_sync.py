"""Tests for Turso HRANA v2 cloud sync (ephemeral container recovery) and JSON snapshot restore."""

from __future__ import annotations

import base64
import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.main import app
from app.cloud_sync import (
    get_cloud_sync_status,
    pull_from_turso,
    reset_sync_state,
    set_custom_transport,
)
from app.core.analytics import get_wallet_balances
from app.core.bills_service import create_recurring_bill, list_recurring_bills
from app.core.budgets_service import (
    copy_previous_month_budgets,
    get_monthly_budget_status,
    reorder_category_budgets,
    upsert_category_budget,
)
from app.core.debts_service import create_debt, list_debts, record_debt_payment
from app.database import (
    delete_transaction,
    fetch_category_styles,
    fetch_transactions,
    init_db,
    insert_transactions,
    upsert_category,
    upsert_wallet,
)
from app.parsers.csv_handler import export_transactions_to_csv, parse_csv_content

REFERENCE_CSV_PATH = Path(__file__).resolve().parent.parent / "CSV_2026_12_18_09_00_15.csv"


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


def _make_mock_turso_transport(expected_token: str) -> tuple[httpx.MockTransport, sqlite3.Connection]:
    """Create an offline HRANA v2 /v2/pipeline mock server backed by an in-memory SQLite DB."""
    cloud_conn = sqlite3.connect(":memory:", check_same_thread=False)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v2/pipeline"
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


def test_turso_cloud_push_and_ephemeral_container_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    transport, cloud_conn = _make_mock_turso_transport("test-turso-jwt")
    set_custom_transport(transport)
    reset_sync_state()
    monkeypatch.setenv("TURSO_DATABASE_URL", "libsql://lokafin-test.turso.io")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "test-turso-jwt")

    try:
        db1 = tmp_path / "container_1.db"
        # Bootstrap empty cloud with seeded schema/data (pull_from_turso runs init_db safely)
        boot = pull_from_turso(db1)
        assert boot["enabled"] is True
        assert boot["action"] == "bootstrapped_cloud"

        # Mutate wallets, categories, transactions, budgets, bills, and debts
        upsert_wallet("BCA", initial_balance=500000.0, color="#1D4ED8", icon="landmark", db_path=db1)
        upsert_category("Gaming", color="#9333EA", icon="gamepad", db_path=db1)
        parsed = parse_csv_content(REFERENCE_CSV_PATH.read_bytes(), source_name=REFERENCE_CSV_PATH.name, db_path=db1)
        insert_transactions(parsed, source_file=REFERENCE_CSV_PATH.name, source_type="csv", db_path=db1)

        # Delete 1 transaction and verify deletion also syncs to Turso
        txs_before_del = fetch_transactions(db_path=db1)
        assert len(txs_before_del) == 90
        assert delete_transaction(txs_before_del[0]["id"], db_path=db1) is True

        upsert_category_budget("Makan", "2026-12", 1500000.0, rollover_enabled=False, db_path=db1)
        create_recurring_bill(
            title="Kos Bulanan",
            category="Kos",
            wallet="GoPay",
            amount=1400000.0,
            frequency="MONTHLY",
            due_day=1,
            next_due_date="2027-01-01",
            db_path=db1,
        )
        debt = create_debt(
            title="Talangan Testing",
            debt_type="RECEIVABLE",
            principal_amount=500000.0,
            counterparty="Kantor",
            db_path=db1,
        )
        record_debt_payment(
            debt_id=debt["id"],
            amount=200000.0,
            wallet="Uang Testing",
            link_to_transactions=False,
            db_path=db1,
        )

        # Verify status metadata hides secret token
        status = get_cloud_sync_status()
        assert status["enabled"] is True
        assert status["provider"] == "turso"
        assert status["host"] == "lokafin-test.turso.io"
        assert status["last_error"] is None
        assert status["pushed_batches"] >= 1

        # Simulate ephemeral cloud container wipe: new empty SQLite path + reset sync cache
        reset_sync_state()
        db2 = tmp_path / "container_2_after_sleep.db"
        pulled = pull_from_turso(db2)
        assert pulled["enabled"] is True
        assert pulled["action"] == "pulled"

        # Verify 100% recovery of all data, custom colors/icons, and deletion
        assert len(fetch_transactions(db_path=db2)) == 89
        wallets2, _ = get_wallet_balances(db_path=db2, active_only=False)
        bca2 = next(w for w in wallets2 if w["name"] == "BCA")
        assert bca2["initial_balance"] == 500000.0
        assert bca2["color"] == "#1D4ED8"
        assert bca2["icon"] == "landmark"

        styles2 = fetch_category_styles(db_path=db2)
        assert styles2["Gaming"] == {"color": "#9333EA", "icon": "gamepad"}

        budget2 = get_monthly_budget_status("2026-12", db_path=db2)
        assert any(it["category"] == "Makan" and it["limit_amount"] == 1500000.0 for it in budget2["items"])

        bills2 = list_recurring_bills(db_path=db2)
        assert len(bills2) == 1 and bills2[0]["title"] == "Kos Bulanan"

        debts2 = list_debts(db_path=db2)
        assert len(debts2) == 1
        assert debts2[0]["remaining_amount"] == 300000.0
        assert debts2[0]["status"] == "PARTIAL"
        assert len(debts2[0]["payments"]) == 1
    finally:
        set_custom_transport(None)
        reset_sync_state()
        cloud_conn.close()


def test_json_snapshot_export_and_restore_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    set_custom_transport(None)
    reset_sync_state()
    monkeypatch.delenv("TURSO_DATABASE_URL", raising=False)
    monkeypatch.delenv("TURSO_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("LOKAFIN_AUTH_TOKEN", raising=False)

    src_db = tmp_path / "laptop_source.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(src_db))
    init_db(src_db)

    original_csv = REFERENCE_CSV_PATH.read_text(encoding="utf-8")
    parsed = parse_csv_content(original_csv, source_name=REFERENCE_CSV_PATH.name, db_path=src_db)
    insert_transactions(parsed, source_file=REFERENCE_CSV_PATH.name, source_type="csv", db_path=src_db)
    upsert_wallet("SeaBank", initial_balance=250000.0, color="#FF5733", icon="piggy-bank", db_path=src_db)
    upsert_category("Kopi", color="#78350F", icon="coffee", db_path=src_db)
    upsert_category_budget("Makan", "2026-12", 1200000.0, rollover_enabled=True, db_path=src_db)

    with TestClient(app) as client:
        snap_res = client.get("/api/exports/json")
        assert snap_res.status_code == 200
        snapshot_bytes = snap_res.content
        snapshot_json = snap_res.json()
        assert len(snapshot_json["transactions"]) == 90
        assert any(c["name"] == "Kopi" and c["icon"] == "coffee" for c in snapshot_json["categories"])

    # Restore into brand-new cloud DB via POST /api/exports/restore
    dst_db = tmp_path / "cloud_target.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(dst_db))
    init_db(dst_db)

    with TestClient(app) as client:
        health = client.get("/api/health").json()
        assert health["cloud_sync"]["enabled"] is False

        restore_res = client.post(
            "/api/exports/restore?replace_all=true",
            files={"file": ("lokafin_snapshot.json", snapshot_bytes, "application/json")},
        )
        assert restore_res.status_code == 200
        body = restore_res.json()
        assert body["restored"] is True
        assert body["counts"]["transactions"] == 90
        assert body["counts"]["budgets"] == 1
        assert body["counts"]["categories"] >= 1

    # Verify byte-identical CSV & custom styles after restore
    restored_txs = fetch_transactions(db_path=dst_db)
    assert export_transactions_to_csv(restored_txs) == original_csv
    wallets_dst, _ = get_wallet_balances(db_path=dst_db, active_only=False)
    seabank = next(w for w in wallets_dst if w["name"] == "SeaBank")
    assert seabank["initial_balance"] == 250000.0
    assert seabank["color"] == "#FF5733"
    assert fetch_category_styles(db_path=dst_db)["Kopi"] == {"color": "#78350F", "icon": "coffee"}


def test_turso_budget_subcategories_multitarget_and_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Legacy Turso category_budgets migration keeps sort_order, subcategory, targets_json, and distinct sibling budgets."""
    transport, cloud_conn = _make_mock_turso_transport("test-turso-budget")
    set_custom_transport(transport)
    reset_sync_state()
    monkeypatch.setenv("TURSO_DATABASE_URL", "libsql://mc-budget-test.turso.io")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "test-turso-budget")

    try:
        # Simulate legacy Turso schema before subcategory/targets_json/sort_order
        cloud_conn.execute(
            """
            CREATE TABLE category_budgets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL DEFAULT 1,
                category TEXT NOT NULL,
                month_key TEXT NOT NULL,
                limit_amount REAL NOT NULL,
                rollover_enabled BOOLEAN DEFAULT 0,
                name TEXT DEFAULT '',
                color TEXT DEFAULT '#0F766E',
                period TEXT DEFAULT 'MONTHLY',
                day_of_month INTEGER DEFAULT 1,
                is_fix_spending BOOLEAN DEFAULT 0,
                UNIQUE(user_id, category, month_key)
            )
            """
        )
        cloud_conn.execute(
            """
            INSERT INTO category_budgets (user_id, category, month_key, limit_amount, name)
            VALUES (1, 'Kos', '2027-01', 1400000, 'Kos')
            """
        )
        cloud_conn.commit()

        db1 = tmp_path / "container_a.db"
        res_pull = pull_from_turso(db1)
        assert res_pull["enabled"] is True
        assert get_cloud_sync_status()["last_error"] is None

        # Verify remote schema has all required columns and updated UNIQUE constraint
        cols = {str(r[1]) for r in cloud_conn.execute("PRAGMA table_info(category_budgets)").fetchall()}
        assert {"subcategory", "targets_json", "sort_order"}.issubset(cols)
        ddl = str(
            cloud_conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='category_budgets'"
            ).fetchone()[0]
        )
        assert "UNIQUE(user_id, account_id, category, subcategory, month_key)" in ddl

        # Create Im3 (single subcategory), Makan (2 subcategories), Jajan (1 sibling subcategory)
        b_im3 = upsert_category_budget(
            category="Subscription",
            subcategory="Im3",
            targets=[{"category": "Subscription", "subcategory": "Im3"}],
            month_key="2027-01",
            limit_amount=85000.0,
            name="Im3",
            db_path=db1,
        )
        b_makan = upsert_category_budget(
            category="Makan",
            subcategory="",
            targets=[
                {"category": "Makan", "subcategory": "Lauk Pauk"},
                {"category": "Makan", "subcategory": "Online Food"},
            ],
            month_key="2027-01",
            limit_amount=750000.0,
            name="Makan",
            db_path=db1,
        )
        b_jajan = upsert_category_budget(
            category="Makan",
            subcategory="Jajan",
            targets=[{"category": "Makan", "subcategory": "Jajan"}],
            month_key="2027-01",
            limit_amount=250000.0,
            name="Jajan",
            db_path=db1,
        )

        # Edit Budget Makan — must NOT overwrite or drop Budget Jajan
        upsert_category_budget(
            category="Makan",
            subcategory="",
            targets=[
                {"category": "Makan", "subcategory": "Lauk Pauk"},
                {"category": "Makan", "subcategory": "Online Food"},
            ],
            budget_id=b_makan["id"],
            month_key="2027-01",
            limit_amount=800000.0,
            name="Makan",
            db_path=db1,
        )
        reorder_category_budgets([b_jajan["id"], b_makan["id"], b_im3["id"]], db_path=db1)
        assert get_cloud_sync_status()["last_error"] is None

        # Copy to next month — must preserve targets & subcategories
        copy_res = copy_previous_month_budgets("2027-02", db_path=db1)
        assert copy_res["copied_count"] >= 3

        # Fresh container pull
        reset_sync_state()
        db2 = tmp_path / "container_b.db"
        pull_from_turso(db2)
        assert get_cloud_sync_status()["last_error"] is None

        status_jan = get_monthly_budget_status("2027-01", db_path=db2)
        by_name = {it["name"]: it for it in status_jan["items"]}
        assert by_name["Im3"]["subcategory"] == "Im3"
        assert by_name["Im3"]["targets"] == [{"category": "Subscription", "subcategory": "Im3"}]
        assert by_name["Makan"]["limit_amount"] == 800000.0
        assert by_name["Makan"]["targets"] == [
            {"category": "Makan", "subcategory": "Lauk Pauk"},
            {"category": "Makan", "subcategory": "Online Food"},
        ]
        assert by_name["Jajan"]["subcategory"] == "Jajan"
        assert by_name["Jajan"]["targets"] == [{"category": "Makan", "subcategory": "Jajan"}]
        ordered_names = [it["name"] for it in status_jan["items"] if it["name"] != "Kos"]
        assert ordered_names == ["Jajan", "Makan", "Im3"]

        status_feb = get_monthly_budget_status("2027-02", db_path=db2)
        feb_by_name = {it["name"]: it for it in status_feb["items"]}
        assert feb_by_name["Im3"]["targets"] == [{"category": "Subscription", "subcategory": "Im3"}]
        assert feb_by_name["Makan"]["targets"] == [
            {"category": "Makan", "subcategory": "Lauk Pauk"},
            {"category": "Makan", "subcategory": "Online Food"},
        ]
        assert feb_by_name["Jajan"]["targets"] == [{"category": "Makan", "subcategory": "Jajan"}]
    finally:
        set_custom_transport(None)
        reset_sync_state()
        cloud_conn.close()
