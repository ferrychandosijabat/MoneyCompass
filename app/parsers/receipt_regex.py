"""Indonesian receipt, QRIS, and bank transfer regex extractors (100% offline)."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

MONTH_MAP: dict[str, int] = {
    "jan": 1, "januari": 1, "january": 1,
    "feb": 2, "februari": 2, "february": 2,
    "mar": 3, "maret": 3, "march": 3,
    "apr": 4, "april": 4,
    "mei": 5, "may": 5,
    "jun": 6, "juni": 6, "june": 6,
    "jul": 7, "juli": 7, "july": 7,
    "agu": 8, "ags": 8, "agustus": 8, "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "okt": 10, "oktober": 10, "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "des": 12, "desember": 12, "dec": 12, "december": 12,
}

WALLET_PATTERNS: list[tuple[str, str]] = [
    (
        "BCA",
        r"(?:mybca|bca\s*mobile|bca\s*virtual|qris\s*(?:cpm\s*)?bca|bank\s*central\s*asia|\bbca\b)",
    ),
    ("SeaBank", r"\bseabank\b"),
    ("GoPay", r"\b(?:gopay|go-pay|gojek)\b"),
    ("Cash", r"\b(?:tunai|cash)\b"),
]

PROMO_EXPIRY_LINE_RE = re.compile(
    r"(?i)\b(?:expired|berlaku|voucher)\b|sblm|gnkan"
)

NON_FINAL_TOTAL_RE = re.compile(
    r"(?i)(?:sub\s*total|total\s*(?:item|qty|kuantitas|produk|barang|harga|disc|diskon|hemat|potongan|ongkir|ongkos|biaya|pajak|tax|ppn|dpp|poin))"
)

PROMO_OR_NON_TOTAL_LINE_RE = re.compile(
    r"(?i)(?:biaya\s*admin|admin\s*fee|biaya\s*layanan|delivery\s*fee|platform\s*fee|partner\s*fee|"
    r"^\s*incl\.?\s*tax\b|\bppn\b|\bdpp\b|kembalian|diskon|discount|\bdisc\.?\b|cashback|saldo|poin|"
    r"voucher|belanja\s*min|off\s*delivery|%\s*off|up\s*to\s*rp|gratis\s*ongkir)"
)

GRAND_TOTAL_RE = re.compile(
    r"(?i)(?:grand\s*total|total\s*(?:belanja|pembayaran|bayar|transaksi|tagihan|pesanan|akhir)|"
    r"total\s*\(\s*incl\.?\s*tax\s*\)|total\s*termasuk\s*pajak|"
    r"^\s*total\s*[:\-]?(?:\s*(?:rp|idr)?\.?\s*[\d.,]+(?:,-)?)?\s*$|"
    r"jumlah\s*(?:transfer|bayar|pembayaran|tagihan)|"
    r"nominal(?:\s*(?:transaksi|transfer|bayar|pembayaran|tagihan))?)"
)

MONEY_TOKEN_RE = re.compile(
    r"(?:(?:Rp|IDR)\.?\s*)?[-+]?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?(?:,-)?|"
    r"(?:Rp|IDR)\.?\s*[-+]?\d+(?:[.,]\d{1,2})?",
    flags=re.IGNORECASE,
)

ORDER_ITEMS_HEADER_RE = re.compile(
    r"(?i)^(pesanan|order\s*summary|rincian\s*pesanan)$"
)

SUMMARY_BOUNDARY_RE = re.compile(
    r"(?i)^(sub\s*total|total\s*item|total\s*harga|total\s*belanja|total\s*bayar|total\s*pembayaran|total\s*\(|total$)"
)

BOILERPLATE_PATTERNS = (
    r"^transaksi\s*berhasil",
    r"^pembayaran\s*berhasil",
    r"^transfer\s*berhasil",
    r"^bukti\s*(?:transaksi|transfer|pembayaran)",
    r"^struk",
    r"^qris$",
    r"^detail\s*transaksi",
    r"^rincian\s*transaksi",
    r"^biaya\s*admin",
    r"^no\.?\s*ref",
    r"^id\s*transaksi",
    r"^referensi",
    r"^total",
    r"^nominal",
    r"^jumlah",
    r"^status",
    r"^berhasil$",
    r"^sukses$",
    r"^tanggal",
    r"^waktu",
    r"^metode",
    r"^sumber\s*dana",
)


def parse_rupiah_amount(raw: str) -> float | None:
    """Parse Indonesian/English numeric amount strings into a positive float."""
    if not raw:
        return None
    text = raw.strip()
    # Strip currency tokens, trailing ,- and non-numeric decorators
    text = re.sub(r"(?i)\b(?:rp|idr)\b\.?", "", text)
    text = re.sub(r",-\s*$", "", text)
    text = text.replace(" ", "")
    match = re.search(r"[-+]?\d[\d.,]*", text)
    if not match:
        return None
    num = match.group(0).lstrip("+-")

    if "." in num and "," in num:
        # Whichever separator appears last is the decimal separator
        if num.rfind(",") > num.rfind("."):
            num = num.replace(".", "").replace(",", ".")
        else:
            num = num.replace(",", "")
    elif "." in num:
        if re.fullmatch(r"\d{1,3}(?:\.\d{3})+", num):
            num = num.replace(".", "")
        elif re.fullmatch(r"\d+\.\d{1,2}", num):
            pass
        elif re.search(r"\.\d{3}$", num):
            num = num.replace(".", "")
    elif "," in num:
        if re.fullmatch(r"\d{1,3}(?:,\d{3})+", num) and not num.startswith("0,"):
            num = num.replace(",", "")
        elif re.fullmatch(r"\d+,\d{1,2}", num):
            num = num.replace(",", ".")
        elif re.search(r",\d{3}$", num):
            num = num.replace(",", "")

    try:
        val = float(num)
        return val if val > 0 else None
    except ValueError:
        return None


def _extract_datetime_from_text(text: str) -> str | None:
    clean = " ".join((text or "").split())
    if not clean:
        return None

    # 1. DD MMM YYYY[,] [HH[:.]MM[:SS]] [AM/PM] [WIB/WITA/WIT] (tolerate OCR missing spaces / hyphens)
    month_pat = "|".join(sorted(MONTH_MAP.keys(), key=len, reverse=True))
    m_named = re.search(
        rf"\b(\d{{1,2}})[-\s/]*({month_pat})[-\s/]*(\d{{4}})(?:[,\s]*(\d{{1,2}})[:.](\d{{2}})(?:[:.](\d{{2}}))?(?:\s*(AM|PM))?)?",
        clean,
        flags=re.IGNORECASE,
    )
    if m_named:
        day = int(m_named.group(1))
        month = MONTH_MAP[m_named.group(2).lower()]
        year = int(m_named.group(3))
        hour = int(m_named.group(4) or 0)
        minute = int(m_named.group(5) or 0)
        second = int(m_named.group(6) or 0)
        ampm = (m_named.group(7) or "").upper()
        if ampm == "PM" and hour < 12:
            hour += 12
        elif ampm == "AM" and hour == 12:
            hour = 0
        try:
            return datetime(year, month, day, hour, minute, second).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass

    # 2. YYYY-MM-DD HH:MM[:SS]
    m_iso = re.search(
        r"\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T,\s]*(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?",
        clean,
    )
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        h = int(m_iso.group(4) or 0)
        mi = int(m_iso.group(5) or 0)
        s = int(m_iso.group(6) or 0)
        try:
            return datetime(y, mo, d, h, mi, s).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass

    # 3. DD/MM/YYYY or DD-MM-YYYY with optional HH:MM[:SS] (allow missing space after year)
    m_dmy = re.search(
        r"\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[,\s]*(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(AM|PM))?)?",
        clean,
        flags=re.IGNORECASE,
    )
    if m_dmy:
        first, second, year = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        # Prefer DD/MM/YYYY for Indonesian receipts unless second > 12
        day, month = (second, first) if second > 12 and first <= 12 else (first, second)
        hour = int(m_dmy.group(4) or 0)
        minute = int(m_dmy.group(5) or 0)
        sec = int(m_dmy.group(6) or 0)
        ampm = (m_dmy.group(7) or "").upper()
        if ampm == "PM" and hour < 12:
            hour += 12
        elif ampm == "AM" and hour == 12:
            hour = 0
        try:
            return datetime(year, month, day, hour, minute, sec).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass

    # 4. E-commerce invoice date (e.g. INV/AS/20260906/591/...)
    m_inv = re.search(
        r"\bINV/[A-Z0-9]+/(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b",
        clean,
        flags=re.IGNORECASE,
    )
    if m_inv:
        y, mo, d = int(m_inv.group(1)), int(m_inv.group(2)), int(m_inv.group(3))
        try:
            return datetime(y, mo, d, 0, 0, 0).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass

    return None


def extract_datetime_id(text: str, fallback_dt: datetime | None = None) -> str:
    """Extract Indonesian or numeric date/time from receipt text as 'YYYY-MM-DD HH:MM:SS'."""
    raw_lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    primary_lines: list[str] = []
    skip_next = False
    for ln in raw_lines:
        if PROMO_EXPIRY_LINE_RE.search(ln):
            skip_next = True
            continue
        if skip_next:
            skip_next = False
            continue
        primary_lines.append(ln)
    primary_text = "\n".join(primary_lines)

    # First prefer explicit "Tgl." / "Tanggal" lines with timestamp
    for ln in primary_lines:
        if re.search(r"(?i)\b(?:tgl|tanggal)\b", ln):
            matched = _extract_datetime_from_text(ln)
            if matched:
                return matched

    if primary_text:
        matched = _extract_datetime_from_text(primary_text)
        if matched:
            return matched

    matched = _extract_datetime_from_text(text or "")
    if matched:
        return matched

    dt = fallback_dt or datetime.now().replace(second=0, microsecond=0)
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _match_wallet_name(text: str) -> str | None:
    for wallet_name, pattern in WALLET_PATTERNS:
        if re.search(pattern, text, flags=re.IGNORECASE):
            return wallet_name
    return None


def detect_wallet_and_type(text: str, default_wallet: str = "BCA") -> tuple[str, str]:
    """Detect transaction Type ('Expense'/'Income'/'Transfer') and Wallet string."""
    full_text = text or ""

    # Check explicit source -> target transfer lines
    src_match = re.search(
        r"(?im)^(?:dari|sumber(?:\s+dana)?|from|source)\s*[:\-]\s*(.+)$",
        full_text,
    )
    dst_match = re.search(
        r"(?im)^(?:ke|tujuan|bank\s+tujuan|penerima|to|target)\s*[:\-]\s*(.+)$",
        full_text,
    )
    if src_match and dst_match:
        src_w = _match_wallet_name(src_match.group(1))
        dst_w = _match_wallet_name(dst_match.group(1))
        if src_w and dst_w and src_w != dst_w:
            return "Transfer", f"{src_w} -> {dst_w}"

    # Check Income signals
    income_pat = r"\b(?:dana\s+masuk|uang\s+masuk|terima\s+uang|transfer\s+masuk|bunga\s+tabungan|savings\s+interest|pengembalian)\b"
    if re.search(income_pat, full_text, flags=re.IGNORECASE) or re.search(
        r"\+\s*(?:Rp|IDR)", full_text, flags=re.IGNORECASE
    ):
        wallet = _match_wallet_name(full_text) or default_wallet
        return "Income", wallet

    wallet = _match_wallet_name(full_text) or default_wallet
    return "Expense", wallet


def _is_boilerplate_or_noise(line: str) -> bool:
    s = line.strip()
    if len(s) < 3:
        return True
    if not re.search(r"[A-Za-z]", s):
        return True
    if any(re.search(pat, s, flags=re.IGNORECASE) for pat in BOILERPLATE_PATTERNS):
        return True
    # Phone status bar, temperature pill, UI headers/footers, receipt metadata
    if re.fullmatch(r"\d{1,2}:\d{2}\s*[A-Z\-•.]*", s):
        return True
    if re.fullmatch(r"\d{2}(?:[.,]\d)?\s*°?\s*C", s, flags=re.IGNORECASE):
        return True
    if re.fullmatch(
        r"(?:pesanan|order\s*summary|rincian\s*pesanan|detail\s*pesanan|ringkasan\s*pesanan|"
        r"pengiriman|profile|\d*personal|contact\s*grab|no\s*cutlery.*|thanks\s*for\s*reducing.*)",
        s,
        flags=re.IGNORECASE,
    ):
        return True
    if re.match(
        r"^(?:metode\s*pembayaran|salin\s*invoice|inv/|tgl\.?\s*\d|bon\s*[a-z0-9\-]+|"
        r"kasir\s*:|npwp\s*:|jl\.?\s*|member\s*:)",
        s,
        flags=re.IGNORECASE,
    ):
        return True
    if re.match(r"^\d+\s*(?:menit|jam)\b", s, flags=re.IGNORECASE):
        return True
    if re.fullmatch(r"\d+\s*x", s, flags=re.IGNORECASE):
        return True
    if re.fullmatch(r"(?i)\(?rp\.?\s*[-+]?[\d.,]+(?:\s*,-)?\)?", s):
        return True
    if re.fullmatch(r"(?i)(?:rp|idr)?\.?\s*[-+]?[\d.,]+(?:\s*,-)?", s):
        return True
    month_pat = "|".join(sorted(MONTH_MAP.keys(), key=len, reverse=True))
    if re.fullmatch(
        rf"\d{{1,2}}[-\s/]*(?:{month_pat})[-\s/]*\d{{4}}(?:[,\s]*\d{{1,2}}[:.]\d{{2}}(?:[:.]\d{{2}})?(?:\s*(?:AM|PM))?)?",
        s,
        flags=re.IGNORECASE,
    ):
        return True
    if re.fullmatch(r"[\d/:.\-\s]+(?:WIB|WITA|WIT|AM|PM)?", s, flags=re.IGNORECASE):
        return True
    if _match_wallet_name(s) and len(s.split()) <= 2:
        return True
    return False


def extract_merchant_memo(lines: list[str]) -> str:
    """Extract clean merchant, recipient, or ordered-item summary for Memo."""
    cleaned = [ln.strip() for ln in lines if ln and ln.strip()]

    label_re = re.compile(
        r"^(?:nama\s+merchant|merchant|penerima|tujuan|kepada|toko|outlet|catatan|berita|keterangan)\s*[:\-]\s*(.*)$",
        flags=re.IGNORECASE,
    )
    for idx, line in enumerate(cleaned):
        m = label_re.match(line)
        if m:
            val = m.group(1).strip()
            if val and not _is_boilerplate_or_noise(val):
                return val
            if idx + 1 < len(cleaned) and not _is_boilerplate_or_noise(cleaned[idx + 1]):
                return cleaned[idx + 1]

    is_order_receipt = any(ORDER_ITEMS_HEADER_RE.match(ln) for ln in cleaned)

    candidates: list[str] = []
    for line in cleaned:
        if SUMMARY_BOUNDARY_RE.search(line):
            break
        if _is_boilerplate_or_noise(line):
            continue
        candidates.append(line)

    if not candidates:
        for line in cleaned:
            if not _is_boilerplate_or_noise(line):
                return line
        return ""

    if is_order_receipt:
        items: list[str] = []
        for cand in candidates:
            # Skip short packaging continuations like "Botol390ml" once we have main item names
            if items and re.fullmatch(r"(?i)(?:botol|pack|kaleng|sachet|box|pouch)\s*\d*\s*(?:ml|l|g|gr|kg)?", cand):
                continue
            items.append(cand)
            if len(items) >= 3:
                break
        summary = ", ".join(items)
        if len(summary) > 100:
            summary = summary[:97].rstrip() + "..."
        return summary

    return candidates[0]


def _positive_amounts_on_line(line: str) -> list[float]:
    """Return positive monetary amounts on a line, ignoring negative discount values."""
    vals: list[float] = []
    for m in MONEY_TOKEN_RE.finditer(line):
        raw = m.group(0)
        start = m.start()
        stripped = re.sub(r"(?i)\b(?:rp|idr)\b\.?", "", raw).replace(" ", "")
        if stripped.startswith("-"):
            continue
        if start > 0 and line[start - 1] == "-":
            continue
        val = parse_rupiah_amount(raw)
        if val is not None:
            vals.append(val)
    return vals


def _is_standalone_amount_line(line: str) -> bool:
    s = line.strip()
    if not s or s.startswith("-"):
        return False
    # Ignore crossed-out original prices wrapped in parentheses like "(Rp80.800)"
    if s.startswith("(") and s.endswith(")"):
        return False
    if not re.fullmatch(r"(?i)(?:(?:rp|idr)\.?\s*)?[\d.,]+(?:\s*,-)?", s):
        return False
    return bool(_positive_amounts_on_line(s))


def _extract_primary_amount(lines: list[str]) -> float:
    """Extract the final transaction total, ignoring subtotals, fees, promos, and discounts."""
    # Pass 1: Look at lines containing Grand Total / Total Belanja / Total (incl. tax) / Total
    grand_matches: list[float] = []
    for idx, line in enumerate(lines):
        if NON_FINAL_TOTAL_RE.search(line) or PROMO_OR_NON_TOTAL_LINE_RE.search(line):
            continue
        if not GRAND_TOTAL_RE.search(line):
            continue

        same_line_vals = _positive_amounts_on_line(line)
        if same_line_vals:
            grand_matches.append(same_line_vals[-1])
            continue

        # Check next line first (e.g. "Total\nRp111.300" or "TotalBelanja\n55,100")
        if idx + 1 < len(lines) and _is_standalone_amount_line(lines[idx + 1]):
            next_vals = _positive_amounts_on_line(lines[idx + 1])
            if next_vals:
                grand_matches.append(next_vals[-1])
                continue

        # Check previous line for 2-column OCR where value precedes label (e.g. "Rp68.000\nTotal (incl.tax)")
        if idx - 1 >= 0 and _is_standalone_amount_line(lines[idx - 1]):
            prev_vals = _positive_amounts_on_line(lines[idx - 1])
            if prev_vals:
                grand_matches.append(prev_vals[-1])

    if grand_matches:
        return grand_matches[-1]

    # Pass 2: Largest explicit positive Rp/IDR amount across non-promo/non-subtotal lines
    explicit_vals: list[float] = []
    rp_re = re.compile(r"(?:Rp|IDR)\.?\s*[-+]?[\d.,]+(?:,-)?", flags=re.IGNORECASE)
    for line in lines:
        s = line.strip()
        if s.startswith("(") and s.endswith(")"):
            continue
        if NON_FINAL_TOTAL_RE.search(line) or PROMO_OR_NON_TOTAL_LINE_RE.search(line):
            continue
        for m in rp_re.finditer(line):
            raw = m.group(0)
            stripped = re.sub(r"(?i)\b(?:rp|idr)\b\.?", "", raw).replace(" ", "")
            if stripped.startswith("-") or (m.start() > 0 and line[m.start() - 1] == "-"):
                continue
            val = parse_rupiah_amount(raw)
            if val is not None:
                explicit_vals.append(val)
    if explicit_vals:
        return max(explicit_vals)

    # Pass 3: Any positive formatted thousand-separated number on non-promo/non-subtotal lines
    fallback_vals: list[float] = []
    for line in lines:
        s = line.strip()
        if s.startswith("(") and s.endswith(")"):
            continue
        if NON_FINAL_TOTAL_RE.search(line) or PROMO_OR_NON_TOTAL_LINE_RE.search(line):
            continue
        for val in _positive_amounts_on_line(line):
            if val >= 100:
                fallback_vals.append(val)
    return max(fallback_vals) if fallback_vals else 0.0


def is_astro_receipt(text: str) -> bool:
    """Detect whether OCR text originates from an Astro order receipt."""
    t = text or ""
    return bool(re.search(r"(?i)(?:\binv/as/|\bastro\s+goods\b|\bastro\b)", t))


def _extract_astro_total(lines: list[str]) -> float:
    """Strictly extract the standalone 'Total' line on Astro receipts."""
    for idx, line in enumerate(lines):
        if NON_FINAL_TOTAL_RE.search(line):
            continue
        if re.match(r"(?i)^\s*total\b", line):
            vals = _positive_amounts_on_line(line)
            if vals:
                return vals[-1]
            if idx + 1 < len(lines) and _is_standalone_amount_line(lines[idx + 1]):
                next_vals = _positive_amounts_on_line(lines[idx + 1])
                if next_vals:
                    return next_vals[-1]
    return _extract_primary_amount(lines)


def _extract_payment_method_wallet(text: str, default_wallet: str = "BCA") -> str:
    """Match wallet from explicit 'Metode Pembayaran' line before falling back to full text."""
    for line in (text or "").splitlines():
        if re.search(r"(?i)metode\s*pembayaran", line):
            w = _match_wallet_name(line)
            if w:
                return w
    return _match_wallet_name(text or "") or default_wallet


def extract_receipt_fields(
    lines: list[str],
    default_wallet: str = "BCA",
    fallback_dt: datetime | None = None,
) -> dict[str, Any]:
    """Extract structured transaction fields from OCR text lines of a receipt/transfer screenshot."""
    full_text = "\n".join(lines)
    if is_astro_receipt(full_text):
        tx_type = "Expense"
        wallet_raw = _extract_payment_method_wallet(full_text, default_wallet="BCA")
        ts_iso = extract_datetime_id(full_text, fallback_dt=fallback_dt)
        amount_abs = _extract_astro_total(lines)
        memo = extract_merchant_memo(lines) or "Astro"
        signed_amount = -abs(amount_abs) if amount_abs > 0 else 0.0
        return {
            "timestamp": ts_iso,
            "type": tx_type,
            "amount": signed_amount,
            "currency": "IDR",
            "memo": memo,
            "wallet_raw": wallet_raw,
            "default_category": "Belanja Bulanan",
        }

    tx_type, wallet_raw = detect_wallet_and_type(full_text, default_wallet=default_wallet)
    ts_iso = extract_datetime_id(full_text, fallback_dt=fallback_dt)
    amount_abs = _extract_primary_amount(lines)
    memo = extract_merchant_memo(lines)
    signed_amount = -abs(amount_abs) if tx_type == "Expense" and amount_abs > 0 else abs(amount_abs)

    return {
        "timestamp": ts_iso,
        "type": tx_type,
        "amount": signed_amount,
        "currency": "IDR",
        "memo": memo,
        "wallet_raw": wallet_raw,
    }
