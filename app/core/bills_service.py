"""Recurring bills scheduler, due-date reminders, and one-tap payment posting."""

from __future__ import annotations

import calendar
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.core.debts_service import apply_debt_payment_in_tx
from app.database import (
    DEFAULT_DB_PATH,
    compute_fingerprint,
    get_connection,
    get_current_account_id,
    get_current_user_id,
    init_db,
)

VALID_FREQUENCIES = ("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
VALID_BILL_TYPES = ("EXPENSE", "INCOME")


def _to_iso_date(val: Any) -> str:
    if hasattr(val, "isoformat"):
        return str(val.isoformat())[:10]
    return str(val)[:10]


def advance_due_date(current_due: date, frequency: str, due_day: int) -> date:
    """Advance next_due_date according to frequency while clamping month-end days."""
    freq = frequency.upper()
    if freq == "DAILY":
        return current_due + timedelta(days=1)
    if freq == "WEEKLY":
        return current_due + timedelta(days=7)
    if freq == "MONTHLY":
        year = current_due.year + (current_due.month // 12)
        month = (current_due.month % 12) + 1
        max_day = calendar.monthrange(year, month)[1]
        day = min(max(1, int(due_day)), max_day)
        return date(year, month, day)
    if freq == "YEARLY":
        year = current_due.year + 1
        month = current_due.month
        max_day = calendar.monthrange(year, month)[1]
        day = min(max(1, int(due_day)), max_day)
        return date(year, month, day)
    raise ValueError(f"Unsupported frequency: {frequency!r}")


def _annotate_bill(row: Any, ref_date: date) -> dict[str, Any]:
    due_str = _to_iso_date(row["next_due_date"])
    due_dt = date.fromisoformat(due_str)
    days_until = (due_dt - ref_date).days
    remind_days = int(row["auto_remind_days"])

    if days_until < 0:
        due_status = "OVERDUE"
    elif days_until == 0:
        due_status = "DUE TODAY"
    elif days_until <= remind_days:
        due_status = "UPCOMING"
    else:
        due_status = "SCHEDULED"

    return {
        "id": row["id"],
        "title": row["title"],
        "category": row["category"],
        "subcategory": str(row["subcategory"] or "") if "subcategory" in row.keys() else "",
        "bill_type": str(row["bill_type"] or "EXPENSE").upper() if "bill_type" in row.keys() else "EXPENSE",
        "wallet": row["wallet"],
        "amount": float(row["amount"]),
        "frequency": row["frequency"],
        "due_day": int(row["due_day"]),
        "next_due_date": due_str,
        "auto_remind_days": remind_days,
        "is_active": bool(row["is_active"]),
        "future_preview_enabled": bool(row["future_preview_enabled"]) if "future_preview_enabled" in row.keys() else True,
        "days_until_due": days_until,
        "due_status": due_status,
    }


def create_recurring_bill(
    title: str,
    category: str,
    wallet: str,
    amount: float,
    frequency: str,
    due_day: int,
    next_due_date: str | date,
    auto_remind_days: int = 3,
    is_active: bool = True,
    future_preview_enabled: bool = True,
    subcategory: str = "",
    bill_type: str = "EXPENSE",
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Create a recurring bill or recurring income schedule."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    freq = frequency.strip().upper()
    if freq not in VALID_FREQUENCIES:
        raise ValueError(f"frequency must be one of {VALID_FREQUENCIES}")
    btype = (bill_type or "EXPENSE").strip().upper()
    if btype not in VALID_BILL_TYPES:
        raise ValueError(f"bill_type must be one of {VALID_BILL_TYPES}")
    amt = float(amount)
    if amt <= 0:
        raise ValueError("amount must be greater than 0.")
    due_iso = _to_iso_date(next_due_date)
    date.fromisoformat(due_iso)

    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    with get_connection(resolved) as conn:
        cur = conn.execute(
            """
            INSERT INTO recurring_bills (
                user_id, account_id, title, category, subcategory, bill_type, wallet, amount, frequency, due_day,
                next_due_date, auto_remind_days, is_active, future_preview_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                uid,
                acc_id,
                title.strip(),
                category.strip(),
                (subcategory or "").strip(),
                btype,
                wallet.strip(),
                amt,
                freq,
                int(due_day),
                due_iso,
                int(auto_remind_days),
                int(bool(is_active)),
                int(bool(future_preview_enabled)),
            ),
        )
        row = conn.execute(
            "SELECT * FROM recurring_bills WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
    return _annotate_bill(row, date.today())


def update_recurring_bill(
    bill_id: int, fields: dict[str, Any], db_path: Path | str | None = None
) -> dict[str, Any] | None:
    """Update fields on an existing recurring bill."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        existing = conn.execute(
            "SELECT * FROM recurring_bills WHERE id = ? AND user_id = ?", (bill_id, uid)
        ).fetchone()
        if existing is None:
            return None
        merged = dict(existing)
        merged.update(fields)
        freq = str(merged["frequency"]).strip().upper()
        if freq not in VALID_FREQUENCIES:
            raise ValueError(f"frequency must be one of {VALID_FREQUENCIES}")
        btype = str(merged.get("bill_type") or "EXPENSE").strip().upper()
        if btype not in VALID_BILL_TYPES:
            raise ValueError(f"bill_type must be one of {VALID_BILL_TYPES}")
        due_iso = _to_iso_date(merged["next_due_date"])
        conn.execute(
            """
            UPDATE recurring_bills
            SET title = ?, category = ?, subcategory = ?, bill_type = ?, wallet = ?, amount = ?, frequency = ?,
                due_day = ?, next_due_date = ?, auto_remind_days = ?, is_active = ?,
                future_preview_enabled = ?
            WHERE id = ?
            """,
            (
                str(merged["title"]).strip(),
                str(merged["category"]).strip(),
                str(merged.get("subcategory") or "").strip(),
                btype,
                str(merged["wallet"]).strip(),
                float(merged["amount"]),
                freq,
                int(merged["due_day"]),
                due_iso,
                int(merged["auto_remind_days"]),
                int(bool(merged["is_active"])),
                int(bool(merged.get("future_preview_enabled", True))),
                bill_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM recurring_bills WHERE id = ?", (bill_id,)
        ).fetchone()
    return _annotate_bill(row, date.today())


def delete_recurring_bill(bill_id: int, db_path: Path | str | None = None) -> bool:
    """Delete a recurring bill by ID."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        cur = conn.execute(
            "DELETE FROM recurring_bills WHERE id = ? AND user_id = ?", (bill_id, uid)
        )
        return cur.rowcount > 0


def list_recurring_bills(
    active_only: bool = False,
    reference_date: date | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """List recurring bills annotated with days_until_due and due_status."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    ref_d = reference_date or date.today()
    sql = "SELECT * FROM recurring_bills WHERE user_id = ?"
    params: list[Any] = [uid]
    if acc_id is not None:
        sql += " AND COALESCE(account_id, 1) = ?"
        params.append(acc_id)
    if active_only:
        sql += " AND is_active = 1"
    sql += " ORDER BY next_due_date ASC, id ASC"
    with get_connection(resolved) as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_annotate_bill(r, ref_d) for r in rows]


def get_upcoming_bills(
    reference_date: date | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Return active bills that are OVERDUE, DUE TODAY, or within auto_remind_days."""
    bills = list_recurring_bills(active_only=True, reference_date=reference_date, db_path=db_path)
    return [b for b in bills if b["days_until_due"] <= b["auto_remind_days"]]


def get_bills_monthly_summary(
    month_key: str | None = None,
    reference_date: date | None = None,
    bill_type: str = "EXPENSE",
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Compute total recurring items, recorded this month, and remaining for a bill_type."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    ref_d = reference_date or date.today()
    mk = (month_key or ref_d.strftime("%Y-%m")).strip()[:7]
    btype = (bill_type or "EXPENSE").strip().upper()
    tx_type = "Income" if btype == "INCOME" else "Expense"

    active_bills = [
        b
        for b in list_recurring_bills(active_only=True, reference_date=ref_d, db_path=resolved)
        if str(b.get("bill_type") or "EXPENSE").upper() == btype
    ]
    total_amount = sum(float(b["amount"]) for b in active_bills)

    with get_connection(resolved) as conn:
        paid_sql = """
            SELECT source_file, amount, timestamp
            FROM transactions
            WHERE user_id = ?
              AND type = ?
              AND source_file LIKE 'recurring_bill:%'
              AND SUBSTR(timestamp, 1, 7) = ?
        """
        paid_params: list[Any] = [uid, tx_type, mk]
        if acc_id is not None:
            paid_sql += (
                " AND (source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?)"
                " OR target_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?))"
            )
            paid_params.extend([uid, acc_id, uid, acc_id])
        paid_rows = conn.execute(paid_sql, paid_params).fetchall()

    paid_bill_ids: set[int] = set()
    paid_at_by_bill_id: dict[str, str] = {}
    paid_amount = 0.0
    for r in paid_rows:
        paid_amount += abs(float(r["amount"] or 0.0))
        sf = str(r["source_file"] or "")
        ts = str(r["timestamp"] or "")
        if ":" in sf:
            try:
                bid = int(sf.split(":", 1)[1])
                paid_bill_ids.add(bid)
                key = str(bid)
                if key not in paid_at_by_bill_id or ts > paid_at_by_bill_id[key]:
                    paid_at_by_bill_id[key] = ts
            except ValueError:
                pass

    unpaid_bills = [b for b in active_bills if int(b["id"]) not in paid_bill_ids]
    unpaid_amount = sum(float(b["amount"]) for b in unpaid_bills)

    return {
        "month_key": mk,
        "bill_type": btype,
        "total_bills_amount": round(total_amount, 2),
        "total_bills_count": len(active_bills),
        "paid_this_month_amount": round(paid_amount, 2),
        "paid_this_month_count": len(paid_bill_ids),
        "unpaid_this_month_amount": round(unpaid_amount, 2),
        "unpaid_this_month_count": len(unpaid_bills),
        "paid_bill_ids": sorted(paid_bill_ids),
        "paid_at_by_bill_id": paid_at_by_bill_id,
    }


def auto_post_due_recurring_bills(
    reference_dt: datetime | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Auto-post active recurring bills/income whose next_due_date has reached 08:00 AM if not yet recorded."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    now = reference_dt or datetime.now()
    today = now.date()
    posted: list[dict[str, Any]] = []

    active = list_recurring_bills(active_only=True, reference_date=today, db_path=resolved)
    for b in active:
        bid = int(b["id"])
        due_str = _to_iso_date(b["next_due_date"])
        try:
            due_d = date.fromisoformat(due_str)
        except ValueError:
            continue
        if due_d > today:
            continue
        if due_d == today and now.hour < 8:
            continue

        # Check if transaction already exists for this bill on this date
        with get_connection(resolved) as conn:
            exists = conn.execute(
                """
                SELECT 1 FROM transactions
                WHERE user_id = ?
                  AND source_file = ?
                  AND SUBSTR(timestamp, 1, 10) = ?
                LIMIT 1
                """,
                (get_current_user_id(), f"recurring_bill:{bid}", due_str),
            ).fetchone()
        if exists is not None:
            continue

        try:
            res = pay_recurring_bill(
                bill_id=bid,
                paid_at=f"{due_str} 08:00:00",
                idempotency_key=f"auto-rb-{bid}-{due_str}",
                db_path=resolved,
            )
            posted.append(res)
        except Exception:
            continue
    return posted


def generate_future_bill_occurrences(
    start_date: date,
    end_date: date,
    reference_date: date | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Generate virtual future recurring occurrences without creating real transactions."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    ref_d = reference_date or date.today()
    bills = list_recurring_bills(active_only=True, reference_date=ref_d, db_path=resolved)
    occurrences: list[dict[str, Any]] = []

    for b in bills:
        if not b.get("future_preview_enabled", True):
            continue
        due_d = date.fromisoformat(str(b["next_due_date"])[:10])
        guard = 0
        while due_d <= end_date and guard < 60:
            guard += 1
            if due_d >= start_date and due_d >= ref_d:
                occurrences.append(
                    {
                        "bill_id": b["id"],
                        "title": b["title"],
                        "category": b["category"],
                        "wallet": b["wallet"],
                        "amount": float(b["amount"]),
                        "frequency": b["frequency"],
                        "due_date": due_d.isoformat(),
                        "is_virtual_preview": True,
                    }
                )
            next_d = advance_due_date(due_d, str(b["frequency"]), int(b["due_day"]))
            if next_d <= due_d:
                break
            due_d = next_d

    occurrences.sort(key=lambda x: (x["due_date"], x["bill_id"]))
    return occurrences


def pay_recurring_bill(
    bill_id: int,
    paid_at: str | None = None,
    amount_override: float | None = None,
    wallet_override: str | None = None,
    memo_override: str | None = None,
    debt_id: int | None = None,
    idempotency_key: str | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """One-tap pay: post Expense transaction, advance next_due_date, and optionally link debt payment (idempotent)."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    clean_idem = str(idempotency_key).strip() if idempotency_key and str(idempotency_key).strip() else None

    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        bill = conn.execute(
            "SELECT * FROM recurring_bills WHERE id = ? AND user_id = ?", (bill_id, uid)
        ).fetchone()
        if bill is None:
            raise ValueError(f"Recurring bill #{bill_id} not found.")

        if clean_idem:
            existing_tx = conn.execute(
                "SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?",
                (uid, clean_idem),
            ).fetchone()
            if existing_tx is not None:
                return {
                    "bill": _annotate_bill(bill, date.today()),
                    "transaction_id": int(existing_tx["id"]),
                    "debt_payment": None,
                    "idempotent_replay": True,
                }

        pay_amount = abs(
            float(amount_override if amount_override is not None else bill["amount"])
        )
        if pay_amount <= 0:
            raise ValueError("Payment amount must be greater than 0.")
        pay_wallet = (wallet_override or str(bill["wallet"])).strip()
        ts_iso = (paid_at or datetime.now().strftime("%Y-%m-%d %H:%M:%S")).strip()
        memo = memo_override if memo_override is not None else ""
        btype = str(bill["bill_type"] or "EXPENSE").upper() if "bill_type" in bill.keys() else "EXPENSE"
        is_income = btype == "INCOME"
        tx_type = "Income" if is_income else "Expense"
        signed_amount = pay_amount if is_income else -pay_amount

        conn.execute(
            "INSERT OR IGNORE INTO wallets (user_id, name, initial_balance, is_active) VALUES (?, ?, 0.0, 1)",
            (uid, pay_wallet),
        )

        fp = compute_fingerprint(ts_iso, signed_amount, pay_wallet, memo)
        exists = conn.execute(
            "SELECT 1 FROM transactions WHERE user_id = ? AND fingerprint = ?", (uid, fp)
        ).fetchone()
        if exists is not None:
            fp = compute_fingerprint(
                ts_iso,
                signed_amount,
                pay_wallet,
                f"{memo}#bill-{bill_id}-{time.time_ns()}",
            )

        cur_tx = conn.execute(
            """
            INSERT INTO transactions (
                user_id, timestamp, type, category, subcategory, amount, currency, memo,
                wallet_raw, source_wallet, target_wallet, source_file, fingerprint, idempotency_key
            ) VALUES (?, ?, ?, ?, ?, ?, 'IDR', ?, ?, ?, NULL, ?, ?, ?)
            """,
            (
                uid,
                ts_iso,
                tx_type,
                str(bill["category"]),
                str(bill["subcategory"] or "") if "subcategory" in bill.keys() else "",
                signed_amount,
                memo,
                pay_wallet,
                pay_wallet,
                f"recurring_bill:{bill_id}",
                fp,
                clean_idem,
            ),
        )
        tx_id = int(cur_tx.lastrowid)

        curr_due = date.fromisoformat(_to_iso_date(bill["next_due_date"]))
        new_due = advance_due_date(curr_due, str(bill["frequency"]), int(bill["due_day"]))
        conn.execute(
            "UPDATE recurring_bills SET next_due_date = ? WHERE id = ?",
            (new_due.isoformat(), bill_id),
        )

        debt_result = None
        if debt_id is not None:
            debt_result = apply_debt_payment_in_tx(
                conn=conn,
                debt_id=int(debt_id),
                amount=pay_amount,
                wallet=pay_wallet,
                paid_at=ts_iso,
                note=memo,
                link_to_transactions=False,  # Transaction already posted above
                existing_transaction_id=tx_id,
            )

        updated_bill = conn.execute(
            "SELECT * FROM recurring_bills WHERE id = ?", (bill_id,)
        ).fetchone()

    return {
        "bill": _annotate_bill(updated_bill, date.today()),
        "transaction_id": tx_id,
        "debt": debt_result["debt"] if debt_result else None,
    }
