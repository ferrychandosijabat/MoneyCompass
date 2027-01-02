"""Monthly category budget calculations, rollover support, and non-truncated status badges."""

from __future__ import annotations

import json
import re
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.database import (
    DEFAULT_DB_PATH,
    get_connection,
    get_current_account_id,
    get_current_user_id,
    init_db,
    round_money,
    to_decimal,
)


def _normalize_targets(
    category: str,
    subcategory: str = "",
    targets: list[dict[str, Any]] | None = None,
) -> list[dict[str, str]]:
    """Normalize and deduplicate budget target pairs (category, subcategory)."""
    raw_list: list[dict[str, str]] = []
    if targets:
        for t in targets:
            if not isinstance(t, dict):
                continue
            c = str(t.get("category") or "").strip()
            s = str(t.get("subcategory") or "").strip()
            if c:
                raw_list.append({"category": c, "subcategory": s})
    if not raw_list:
        c = (category or "").strip()
        s = (subcategory or "").strip()
        if c:
            raw_list.append({"category": c, "subcategory": s})
    seen: set[tuple[str, str]] = set()
    out: list[dict[str, str]] = []
    for item in raw_list:
        key = (item["category"], item["subcategory"])
        if key not in seen:
            seen.add(key)
            out.append(item)
    return out


def _parse_targets_row(row: Any) -> list[dict[str, str]]:
    raw_json = str(row["targets_json"] or "").strip() if "targets_json" in row.keys() else ""
    if raw_json:
        try:
            loaded = json.loads(raw_json)
            if isinstance(loaded, list):
                norm = _normalize_targets("", "", loaded)
                if norm:
                    return norm
        except (ValueError, TypeError):
            pass
    return _normalize_targets(
        str(row["category"] or ""),
        str(row["subcategory"] or "") if "subcategory" in row.keys() else "",
    )

MONTH_KEY_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def validate_month_key(month_key: str) -> str:
    clean = (month_key or "").strip()
    if not MONTH_KEY_RE.fullmatch(clean):
        raise ValueError(f"month_key must match YYYY-MM, got: {month_key!r}")
    return clean


def _previous_month_key(month_key: str) -> str:
    year_s, month_s = month_key.split("-")
    year, month = int(year_s), int(month_s)
    if month == 1:
        return f"{year - 1:04d}-12"
    return f"{year:04d}-{month - 1:02d}"


def compute_budget_status_label(
    utilization_pct: float,
    spent_amount: float | None = None,
    effective_limit: float | None = None,
) -> str:
    """Return non-truncated status label; exact 100% (pas) is NEAR LIMIT, not OVER BUDGET."""
    if spent_amount is not None and effective_limit is not None:
        if spent_amount > effective_limit + 0.005:
            return "OVER BUDGET"
    elif utilization_pct > 100.0:
        return "OVER BUDGET"

    if utilization_pct >= 75.0:
        return "NEAR LIMIT"
    return "SAFE"


def upsert_category_budget(
    category: str,
    month_key: str,
    limit_amount: float,
    rollover_enabled: bool = False,
    name: str = "",
    color: str = "#0F766E",
    period: str = "MONTHLY",
    day_of_month: int = 1,
    is_fix_spending: bool = False,
    subcategory: str = "",
    targets: list[dict[str, Any]] | None = None,
    budget_id: int | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Create or update a monthly budget limit (variable or fix spending) for 1 or more category/subcategory targets."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    norm_targets = _normalize_targets(category, subcategory, targets)
    if not norm_targets:
        raise ValueError("Category cannot be empty.")
    clean_cat = norm_targets[0]["category"]
    clean_sub = norm_targets[0]["subcategory"] if len(norm_targets) == 1 else ""
    targets_json = json.dumps(norm_targets, ensure_ascii=False)
    mk = validate_month_key(month_key)
    limit_val = float(limit_amount)
    if limit_val <= 0:
        raise ValueError("limit_amount must be greater than 0.")
    clean_period = (period or "MONTHLY").strip().upper()
    if clean_period not in ("WEEKLY", "MONTHLY", "YEARLY"):
        clean_period = "MONTHLY"
    dom = min(31, max(1, int(day_of_month or 1)))
    clean_name = (name or "").strip()
    clean_color = (color or "#0F766E").strip() or "#0F766E"

    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    with get_connection(resolved) as conn:
        if budget_id is not None:
            existing = conn.execute(
                "SELECT id FROM category_budgets WHERE id = ? AND user_id = ? AND COALESCE(account_id, 1) = ?",
                (int(budget_id), uid, acc_id),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """
                    UPDATE category_budgets
                    SET category = ?, subcategory = ?, targets_json = ?, month_key = ?,
                        limit_amount = ?, rollover_enabled = ?, name = ?, color = ?,
                        period = ?, day_of_month = ?, is_fix_spending = ?
                    WHERE id = ? AND user_id = ? AND COALESCE(account_id, 1) = ?
                    """,
                    (
                        clean_cat,
                        clean_sub,
                        targets_json,
                        mk,
                        limit_val,
                        int(bool(rollover_enabled)),
                        clean_name,
                        clean_color,
                        clean_period,
                        dom,
                        int(bool(is_fix_spending)),
                        int(budget_id),
                        uid,
                        acc_id,
                    ),
                )
                row = conn.execute(
                    """
                    SELECT id, category, COALESCE(subcategory, '') AS subcategory,
                           COALESCE(targets_json, '') AS targets_json,
                           month_key, limit_amount, rollover_enabled,
                           COALESCE(name, '') AS name, COALESCE(color, '#0F766E') AS color,
                           COALESCE(period, 'MONTHLY') AS period,
                           COALESCE(day_of_month, 1) AS day_of_month,
                           COALESCE(is_fix_spending, 0) AS is_fix_spending
                    FROM category_budgets
                    WHERE id = ? AND user_id = ?
                    """,
                    (int(budget_id), uid),
                ).fetchone()
                return {
                    "id": row["id"],
                    "category": row["category"],
                    "subcategory": str(row["subcategory"] or ""),
                    "targets": _parse_targets_row(row),
                    "month_key": row["month_key"],
                    "limit_amount": float(row["limit_amount"]),
                    "rollover_enabled": bool(row["rollover_enabled"]),
                    "name": str(row["name"] or ""),
                    "color": str(row["color"] or "#0F766E"),
                    "period": str(row["period"] or "MONTHLY"),
                    "day_of_month": int(row["day_of_month"] or 1),
                    "is_fix_spending": bool(row["is_fix_spending"]),
                }

        conn.execute(
            """
            INSERT INTO category_budgets (
                user_id, account_id, category, subcategory, targets_json, month_key, limit_amount, rollover_enabled,
                name, color, period, day_of_month, is_fix_spending
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, account_id, category, subcategory, month_key) DO UPDATE SET
                targets_json = excluded.targets_json,
                limit_amount = excluded.limit_amount,
                rollover_enabled = excluded.rollover_enabled,
                name = excluded.name,
                color = excluded.color,
                period = excluded.period,
                day_of_month = excluded.day_of_month,
                is_fix_spending = excluded.is_fix_spending
            """,
            (
                uid,
                acc_id,
                clean_cat,
                clean_sub,
                targets_json,
                mk,
                limit_val,
                int(bool(rollover_enabled)),
                clean_name,
                clean_color,
                clean_period,
                dom,
                int(bool(is_fix_spending)),
            ),
        )
        row = conn.execute(
            """
            SELECT id, category, COALESCE(subcategory, '') AS subcategory,
                   COALESCE(targets_json, '') AS targets_json,
                   month_key, limit_amount, rollover_enabled,
                   COALESCE(name, '') AS name, COALESCE(color, '#0F766E') AS color,
                   COALESCE(period, 'MONTHLY') AS period,
                   COALESCE(day_of_month, 1) AS day_of_month,
                   COALESCE(is_fix_spending, 0) AS is_fix_spending
            FROM category_budgets
            WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND category = ? AND COALESCE(subcategory, '') = ? AND month_key = ?
            """,
            (uid, acc_id, clean_cat, clean_sub, mk),
        ).fetchone()
    return {
        "id": row["id"],
        "category": row["category"],
        "subcategory": str(row["subcategory"] or ""),
        "targets": _parse_targets_row(row),
        "month_key": row["month_key"],
        "limit_amount": float(row["limit_amount"]),
        "rollover_enabled": bool(row["rollover_enabled"]),
        "name": str(row["name"] or ""),
        "color": str(row["color"] or "#0F766E"),
        "period": str(row["period"] or "MONTHLY"),
        "day_of_month": int(row["day_of_month"] or 1),
        "is_fix_spending": bool(row["is_fix_spending"]),
    }


def delete_category_budget(budget_id: int, db_path: Path | str | None = None) -> bool:
    """Delete a category budget entry by ID."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        cur = conn.execute(
            "DELETE FROM category_budgets WHERE id = ? AND user_id = ?", (budget_id, uid)
        )
        return cur.rowcount > 0


def reorder_category_budgets(
    ordered_ids: list[int], db_path: Path | str | None = None
) -> None:
    """Persist display sort_order for category budgets."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        for idx, bid in enumerate(ordered_ids):
            conn.execute(
                "UPDATE category_budgets SET sort_order = ? WHERE id = ? AND user_id = ?",
                (idx, int(bid), uid),
            )


def list_category_budgets(
    month_key: str, db_path: Path | str | None = None
) -> list[dict[str, Any]]:
    """List raw budget rows for a month_key."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    mk = validate_month_key(month_key)
    uid = get_current_user_id()
    with get_connection(resolved) as conn:
        rows = conn.execute(
            """
            SELECT id, category, month_key, limit_amount, rollover_enabled,
                   COALESCE(name, '') AS name, COALESCE(color, '#0F766E') AS color,
                   COALESCE(period, 'MONTHLY') AS period,
                   COALESCE(day_of_month, 1) AS day_of_month,
                   COALESCE(is_fix_spending, 0) AS is_fix_spending
            FROM category_budgets
            WHERE user_id = ? AND month_key = ?
            ORDER BY COALESCE(is_fix_spending, 0) ASC, category ASC
            """,
            (uid, mk),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "category": r["category"],
            "month_key": r["month_key"],
            "limit_amount": float(r["limit_amount"]),
            "rollover_enabled": bool(r["rollover_enabled"]),
            "name": str(r["name"] or ""),
            "color": str(r["color"] or "#0F766E"),
            "period": str(r["period"] or "MONTHLY"),
            "day_of_month": int(r["day_of_month"] or 1),
            "is_fix_spending": bool(r["is_fix_spending"]),
        }
        for r in rows
    ]


def get_monthly_budget_status(
    month_key: str, db_path: Path | str | None = None
) -> dict[str, Any]:
    """Compute monthly category budget realization strictly from Expense rows (excluding Transfer)."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    mk = validate_month_key(month_key)
    prev_mk = _previous_month_key(mk)

    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    with get_connection(resolved) as conn:
        budget_rows = conn.execute(
            """
            SELECT id, category, COALESCE(subcategory, '') AS subcategory,
                   COALESCE(targets_json, '') AS targets_json,
                   month_key, limit_amount, rollover_enabled,
                   COALESCE(name, '') AS name, COALESCE(color, '#0F766E') AS color,
                   COALESCE(period, 'MONTHLY') AS period,
                   COALESCE(day_of_month, 1) AS day_of_month,
                   COALESCE(is_fix_spending, 0) AS is_fix_spending,
                   COALESCE(sort_order, 0) AS sort_order
            FROM category_budgets
            WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND month_key = ?
            ORDER BY COALESCE(sort_order, 0) ASC, COALESCE(is_fix_spending, 0) ASC, category ASC, subcategory ASC
            """,
            (uid, acc_id, mk),
        ).fetchall()

        prev_budget_rows = conn.execute(
            """
            SELECT category, COALESCE(subcategory, '') AS subcategory, limit_amount
            FROM category_budgets
            WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND month_key = ?
            """,
            (uid, acc_id, prev_mk),
        ).fetchall()

        curr_spend_rows = conn.execute(
            """
            SELECT category, COALESCE(subcategory, '') AS subcategory, SUM(ABS(amount)) AS total_spent
            FROM transactions
            WHERE user_id = ? AND substr(timestamp, 1, 7) = ? AND type = 'Expense'
              AND source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?)
            GROUP BY category, COALESCE(subcategory, '')
            """,
            (uid, mk, uid, acc_id),
        ).fetchall()

        prev_spend_rows = conn.execute(
            """
            SELECT category, COALESCE(subcategory, '') AS subcategory, SUM(ABS(amount)) AS total_spent
            FROM transactions
            WHERE user_id = ? AND substr(timestamp, 1, 7) = ? AND type = 'Expense'
              AND source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?)
            GROUP BY category, COALESCE(subcategory, '')
            """,
            (uid, prev_mk, uid, acc_id),
        ).fetchall()

    curr_spend_cat: dict[str, Decimal] = {}
    curr_spend_sub: dict[tuple[str, str], Decimal] = {}
    for r in curr_spend_rows:
        c = str(r["category"])
        s = str(r["subcategory"] or "")
        amt = to_decimal(r["total_spent"])
        curr_spend_cat[c] = curr_spend_cat.get(c, Decimal("0")) + amt
        if s:
            curr_spend_sub[(c, s)] = amt

    prev_spend_cat: dict[str, Decimal] = {}
    prev_spend_sub: dict[tuple[str, str], Decimal] = {}
    for r in prev_spend_rows:
        c = str(r["category"])
        s = str(r["subcategory"] or "")
        amt = to_decimal(r["total_spent"])
        prev_spend_cat[c] = prev_spend_cat.get(c, Decimal("0")) + amt
        if s:
            prev_spend_sub[(c, s)] = amt

    prev_limits = {
        (str(r["category"]), str(r["subcategory"] or "")): to_decimal(r["limit_amount"])
        for r in prev_budget_rows
    }

    items: list[dict[str, Any]] = []
    budgeted_categories: set[str] = set()
    total_limit = Decimal("0")
    total_effective_limit = Decimal("0")
    total_spent_budgeted = Decimal("0")

    for row in budget_rows:
        cat = str(row["category"])
        sub = str(row["subcategory"] or "")
        row_targets = _parse_targets_row(row)
        for t in row_targets:
            budgeted_categories.add(t["category"])
        base_limit = to_decimal(row["limit_amount"])
        rollover_on = bool(row["rollover_enabled"])

        rollover_amt = Decimal("0")
        key = (cat, sub)
        if rollover_on and key in prev_limits:
            prev_s = prev_spend_sub.get(key, Decimal("0")) if sub else prev_spend_cat.get(cat, Decimal("0"))
            rollover_amt = max(Decimal("0"), prev_limits[key] - prev_s)

        effective_limit = base_limit + rollover_amt
        # Sum unique (tx_cat, tx_sub) buckets matching ANY selected target
        matched_spent = Decimal("0")
        seen_buckets: set[tuple[str, str]] = set()
        for r in curr_spend_rows:
            tx_c = str(r["category"])
            tx_s = str(r["subcategory"] or "")
            if (tx_c, tx_s) in seen_buckets:
                continue
            if any(
                t["category"] == tx_c and (not t["subcategory"] or t["subcategory"] == tx_s)
                for t in row_targets
            ):
                seen_buckets.add((tx_c, tx_s))
                matched_spent += to_decimal(r["total_spent"])
        spent = matched_spent
        remaining = effective_limit - spent
        pct = (
            float((spent / effective_limit) * Decimal("100"))
            if effective_limit > Decimal("0")
            else 0.0
        )
        pct_rounded = round(pct, 1)
        status = compute_budget_status_label(pct_rounded, float(spent), float(effective_limit))

        total_limit += base_limit
        total_effective_limit += effective_limit
        total_spent_budgeted += spent

        is_fix = bool(row["is_fix_spending"])
        items.append(
            {
                "id": row["id"],
                "category": cat,
                "subcategory": sub,
                "targets": row_targets,
                "month_key": mk,
                "limit_amount": round_money(base_limit),
                "rollover_enabled": rollover_on,
                "rollover_amount": round_money(rollover_amt),
                "effective_limit": round_money(effective_limit),
                "spent_amount": round_money(spent),
                "remaining_amount": round_money(remaining),
                "utilization_pct": pct_rounded,
                "status": status,
                "name": str(row["name"] or ""),
                "color": str(row["color"] or "#0F766E"),
                "period": str(row["period"] or "MONTHLY"),
                "day_of_month": int(row["day_of_month"] or 1),
                "is_fix_spending": is_fix,
            }
        )

    variable_items = [it for it in items if not it["is_fix_spending"]]
    fix_items = [it for it in items if it["is_fix_spending"]]
    variable_limit = sum((to_decimal(it["effective_limit"]) for it in variable_items), Decimal("0"))
    variable_spent = sum((to_decimal(it["spent_amount"]) for it in variable_items), Decimal("0"))
    fix_limit = sum((to_decimal(it["effective_limit"]) for it in fix_items), Decimal("0"))
    fix_spent = sum((to_decimal(it["spent_amount"]) for it in fix_items), Decimal("0"))

    unbudgeted = [
        {"category": cat, "spent_amount": round_money(amt)}
        for cat, amt in sorted(curr_spend_cat.items(), key=lambda x: x[1], reverse=True)
        if cat not in budgeted_categories
    ]

    overall_pct = (
        round(float((total_spent_budgeted / total_effective_limit) * Decimal("100")), 1)
        if total_effective_limit > Decimal("0")
        else 0.0
    )

    return {
        "month_key": mk,
        "items": items,
        "variable_items": variable_items,
        "fix_spending_items": fix_items,
        "variable_limit": round_money(variable_limit),
        "variable_spent": round_money(variable_spent),
        "fix_spending_limit": round_money(fix_limit),
        "fix_spending_spent": round_money(fix_spent),
        "unbudgeted_expenses": unbudgeted,
        "total_limit": round_money(total_limit),
        "total_effective_limit": round_money(total_effective_limit),
        "total_spent": round_money(total_spent_budgeted),
        "total_all_expenses": round_money(sum(curr_spend_cat.values(), Decimal("0"))),
        "overall_pct": overall_pct,
        "overall_status": (
            compute_budget_status_label(
                overall_pct, float(total_spent_budgeted), float(total_effective_limit)
            )
            if total_effective_limit > Decimal("0")
            else "SAFE"
        ),
    }


def copy_previous_month_budgets(
    target_month_key: str,
    rollover_override: bool | None = None,
    overwrite: bool = False,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Copy category budgets from the previous month into target_month_key."""
    resolved = db_path or DEFAULT_DB_PATH
    init_db(resolved)
    mk = validate_month_key(target_month_key)
    prev_mk = _previous_month_key(mk)

    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    with get_connection(resolved) as conn:
        prev_rows = conn.execute(
            """
            SELECT category, COALESCE(subcategory, '') AS subcategory,
                   COALESCE(targets_json, '') AS targets_json,
                   limit_amount, rollover_enabled,
                   COALESCE(name, '') AS name, COALESCE(color, '#0F766E') AS color,
                   COALESCE(period, 'MONTHLY') AS period,
                   COALESCE(day_of_month, 1) AS day_of_month,
                   COALESCE(is_fix_spending, 0) AS is_fix_spending,
                   COALESCE(sort_order, 0) AS sort_order
            FROM category_budgets
            WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND month_key = ?
            ORDER BY COALESCE(sort_order, 0) ASC, category ASC, subcategory ASC
            """,
            (uid, acc_id, prev_mk),
        ).fetchall()

        existing_keys = {
            (str(r["category"]), str(r["subcategory"] or ""))
            for r in conn.execute(
                "SELECT category, COALESCE(subcategory, '') AS subcategory FROM category_budgets WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND month_key = ?",
                (uid, acc_id, mk),
            ).fetchall()
        }

        copied_count = 0
        skipped_count = 0
        for row in prev_rows:
            cat = str(row["category"]).strip()
            sub = str(row["subcategory"] or "").strip()
            tgt_json = str(row["targets_json"] or "").strip()
            if not cat or cat.lower() == "transfer":
                continue
            if (cat, sub) in existing_keys and not overwrite:
                skipped_count += 1
                continue
            roll_flag = (
                int(bool(rollover_override))
                if rollover_override is not None
                else int(bool(row["rollover_enabled"]))
            )
            conn.execute(
                """
                INSERT INTO category_budgets (
                    user_id, account_id, category, subcategory, targets_json, month_key, limit_amount, rollover_enabled,
                    name, color, period, day_of_month, is_fix_spending, sort_order
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, account_id, category, subcategory, month_key) DO UPDATE SET
                    targets_json = excluded.targets_json,
                    limit_amount = excluded.limit_amount,
                    rollover_enabled = excluded.rollover_enabled,
                    name = excluded.name,
                    color = excluded.color,
                    period = excluded.period,
                    day_of_month = excluded.day_of_month,
                    is_fix_spending = excluded.is_fix_spending,
                    sort_order = excluded.sort_order
                """,
                (
                    uid,
                    acc_id,
                    cat,
                    sub,
                    tgt_json,
                    mk,
                    float(row["limit_amount"]),
                    roll_flag,
                    str(row["name"] or ""),
                    str(row["color"] or "#0F766E"),
                    str(row["period"] or "MONTHLY"),
                    int(row["day_of_month"] or 1),
                    int(bool(row["is_fix_spending"])),
                    int(row["sort_order"] or 0),
                ),
            )
            copied_count += 1

    return {
        "source_month": prev_mk,
        "target_month": mk,
        "copied_count": copied_count,
        "skipped_count": skipped_count,
    }
