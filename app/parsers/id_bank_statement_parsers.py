"""Modular Indonesian bank & e-wallet PDF e-statement parsers.

Supports:
- Bank Mandiri (Livin' by Mandiri)
- Bank Jago
- BRI (BRImo)
- GoPay
- ShopeePay
"""

from __future__ import annotations

import re
from typing import Any

from app.parsers.receipt_regex import MONTH_MAP, extract_datetime_id, parse_rupiah_amount

_MONTH_PAT = "|".join(sorted(MONTH_MAP.keys(), key=len, reverse=True))
_DATE_PAT = (
    rf"(?:\d{{4}}-\d{{2}}-\d{{2}}"
    rf"|\d{{1,2}}\s+(?:{_MONTH_PAT})\s+\d{{2,4}}"
    rf"|\d{{1,2}}[-/]\d{{1,2}}[-/]\d{{2,4}})"
)
_TIME_PAT = r"(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?"

_LINE_RE = re.compile(
    rf"^\s*({_DATE_PAT}{_TIME_PAT})\s+(.+?)\s+"
    r"([+-]?(?:Rp\.?\s*)?[\d.,]+)"
    r"(?:\s*(DB|CR|DEBIT|KREDIT|CREDIT|D|K))?"
    r"(?:\s+(?:Rp\.?\s*)?[\d.,]+)?\s*$",
    flags=re.IGNORECASE,
)

_SKIP_KEYWORDS = (
    "SALDO AWAL",
    "SALDO AKHIR",
    "OPENING BALANCE",
    "CLOSING BALANCE",
    "TANGGAL",
    "KETERANGAN",
    "DESCRIPTION",
    "HALAMAN",
    "PAGE ",
    "MUTASI DEBIT",
    "MUTASI KREDIT",
    "RINGKASAN",
)

_INCOME_HINTS = (
    "masuk",
    "kredit",
    "credit",
    "terima",
    "received",
    "top up",
    "topup",
    "isi saldo",
    "cashback",
    "refund",
    "pengembalian",
    "bunga",
    "interest",
    "gaji",
    "salary",
    "transfer dari",
)

_EXPENSE_HINTS = (
    "keluar",
    "debit",
    "bayar",
    "pembayaran",
    "payment",
    "qris",
    "belanja",
    "beli",
    "tarik",
    "biaya",
    "admin",
    "fee",
    "transfer ke",
    "kirim",
    "gopay",
    "shopeepay",
    "tokopedia",
    "shopee",
    "grab",
    "gojek",
)


def detect_provider(text: str) -> tuple[str, str] | None:
    """Return (wallet_raw, parser_label) if text matches a supported Indonesian provider."""
    upper = (text or "").upper()
    if "BANK MANDIRI" in upper or "LIVIN' BY MANDIRI" in upper or "LIVIN BY MANDIRI" in upper:
        return ("Mandiri", "Mandiri e-Statement")
    if "BANK JAGO" in upper or ("JAGO" in upper and "KANTONG" in upper):
        return ("Bank Jago", "Bank Jago e-Statement")
    if "BANK RAKYAT INDONESIA" in upper or "BRIMO" in upper or "MUTASI REKENING BRI" in upper:
        return ("BRI", "BRI e-Statement")
    if any(
        k in upper
        for k in (
            "DOMPET ANAK BANGSA",
            "RIWAYAT GOPAY",
            "LAPORAN TRANSAKSI GOPAY",
            "GOPAY STATEMENT",
        )
    ):
        return ("GoPay", "GoPay Statement")
    if "SHOPEEPAY" in upper or "AIRPAY INTERNATIONAL" in upper:
        return ("ShopeePay", "ShopeePay Statement")
    return None


def _classify_direction(amt_token: str, dc_marker: str, desc: str, wallet_raw: str) -> str:
    clean_tok = (amt_token or "").strip()
    dc = (dc_marker or "").strip().upper()
    if dc in ("DB", "DEBIT", "D"):
        return "Expense"
    if dc in ("CR", "KREDIT", "CREDIT", "K"):
        return "Income"
    if clean_tok.startswith("-"):
        return "Expense"
    if clean_tok.startswith("+"):
        return "Income"
    lower_desc = (desc or "").lower()
    if any(k in lower_desc for k in _INCOME_HINTS):
        return "Income"
    if any(k in lower_desc for k in _EXPENSE_HINTS):
        # Avoid falsely treating "Top Up GoPay" or "Refund ShopeePay" (already matched above)
        return "Expense"
    return "Expense" if wallet_raw in ("GoPay", "ShopeePay") else "Expense"


def _normalize_timestamp(date_str: str) -> str:
    clean = (date_str or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}", clean):
        if len(clean) == 10:
            return f"{clean} 00:00:00"
        parts = clean.split()
        t_part = parts[1] if len(parts) > 1 else "00:00:00"
        if len(t_part) == 5:
            t_part = f"{t_part}:00"
        return f"{parts[0]} {t_part}"
    return extract_datetime_id(clean)


def _parse_rows(
    text: str,
    tables: list[list[list[str | None]]] | None,
    wallet_raw: str,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []

    for line in (text or "").splitlines():
        clean = line.strip()
        if not clean:
            continue
        upper = clean.upper()
        if any(k in upper for k in _SKIP_KEYWORDS):
            continue
        m = _LINE_RE.match(clean)
        if not m:
            continue
        date_str = m.group(1)
        desc = " ".join(m.group(2).split())
        amt_token = m.group(3).strip()
        dc_marker = m.group(4) or ""
        amt_val = parse_rupiah_amount(amt_token)
        if amt_val is None or amt_val <= 0:
            continue
        tx_type = _classify_direction(amt_token, dc_marker, desc, wallet_raw)
        rows.append(
            {
                "timestamp": _normalize_timestamp(date_str),
                "type": tx_type,
                "amount": -abs(amt_val) if tx_type == "Expense" else abs(amt_val),
                "currency": "IDR",
                "memo": desc,
                "wallet_raw": wallet_raw,
            }
        )

    if not rows and tables:
        date_check_re = re.compile(rf"^\s*{_DATE_PAT}", flags=re.IGNORECASE)
        for table in tables:
            for row in table:
                cells = [str(c or "").strip() for c in row]
                if len(cells) < 3:
                    continue
                joined_upper = " ".join(cells).upper()
                if any(k in joined_upper for k in _SKIP_KEYWORDS):
                    continue
                if not date_check_re.match(cells[0]):
                    continue
                desc = " ".join(cells[1].split())
                if len(cells) >= 4:
                    debit_val = parse_rupiah_amount(cells[2]) if cells[2] else None
                    credit_val = parse_rupiah_amount(cells[3]) if cells[3] else None
                    if debit_val and debit_val > 0 and not (credit_val and credit_val > 0):
                        rows.append(
                            {
                                "timestamp": _normalize_timestamp(cells[0]),
                                "type": "Expense",
                                "amount": -abs(debit_val),
                                "currency": "IDR",
                                "memo": desc,
                                "wallet_raw": wallet_raw,
                            }
                        )
                        continue
                    if credit_val and credit_val > 0 and not (debit_val and debit_val > 0):
                        rows.append(
                            {
                                "timestamp": _normalize_timestamp(cells[0]),
                                "type": "Income",
                                "amount": abs(credit_val),
                                "currency": "IDR",
                                "memo": desc,
                                "wallet_raw": wallet_raw,
                            }
                        )
                        continue

                amt_cell = cells[2]
                amt_val = parse_rupiah_amount(amt_cell)
                if amt_val is None or amt_val <= 0:
                    continue
                dc_hint = "DB" if ("DB" in joined_upper or "DEBIT" in joined_upper) else (
                    "CR" if ("CR" in joined_upper or "KREDIT" in joined_upper or "CREDIT" in joined_upper) else ""
                )
                tx_type = _classify_direction(amt_cell, dc_hint, desc, wallet_raw)
                rows.append(
                    {
                        "timestamp": _normalize_timestamp(cells[0]),
                        "type": tx_type,
                        "amount": -abs(amt_val) if tx_type == "Expense" else abs(amt_val),
                        "currency": "IDR",
                        "memo": desc,
                        "wallet_raw": wallet_raw,
                    }
                )

    return rows


def try_parse_indonesian_statement(
    text: str,
    tables: list[list[list[str | None]]] | None = None,
) -> tuple[list[dict[str, Any]], str] | None:
    """Detect and parse Mandiri, Bank Jago, BRI, GoPay, or ShopeePay statements."""
    detected = detect_provider(text)
    if detected is None:
        return None
    wallet_raw, label = detected
    return _parse_rows(text, tables, wallet_raw), label
