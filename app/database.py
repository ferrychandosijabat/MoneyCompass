"""SQLite database connection, schema management, seed data, and CRUD helpers."""

from __future__ import annotations

import hashlib
import os
import re
import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar, Token
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Iterator

SCHEMA_VERSION = 5
MAX_NAME_LENGTH = 50
MAX_MEMO_LENGTH = 200


def _validate_max_len(value: str, max_len: int, label: str) -> None:
    if len(value or "") > max_len:
        raise ValueError(f"{label} maksimal {max_len} karakter.")

_CURRENT_USER_ID: ContextVar[int] = ContextVar("current_user_id", default=1)
_CURRENT_ACCOUNT_ID: ContextVar[int | None] = ContextVar("current_account_id", default=None)


def get_current_user_id() -> int:
    """Return the active user_id for the current request/context (defaults to 1)."""
    return int(_CURRENT_USER_ID.get() or 1)


def set_current_user_id(user_id: int) -> Token[int]:
    """Bind active user_id to the current request/context."""
    return _CURRENT_USER_ID.set(int(user_id))


def reset_current_user_id(token: Token[int]) -> None:
    """Restore previous user_id context."""
    _CURRENT_USER_ID.reset(token)


def get_current_account_id() -> int | None:
    """Return the active account_id for the current request/context (None = unscoped)."""
    val = _CURRENT_ACCOUNT_ID.get()
    return int(val) if val is not None else None


def set_current_account_id(account_id: int | None) -> Token[int | None]:
    """Bind active account_id to the current request/context."""
    return _CURRENT_ACCOUNT_ID.set(int(account_id) if account_id is not None else None)


def reset_current_account_id(token: Token[int | None]) -> None:
    """Restore previous account_id context."""
    _CURRENT_ACCOUNT_ID.reset(token)

DEFAULT_PREFERENCES: dict[str, str] = {
    "carry_over": "0",
    "ignore_future_balance": "0",
    "first_day_of_week": "Monday",
    "first_day_of_month": "1",
    "startup_screen": "transaction",
    "language": "id",
    "smart_reminder": "1",
    "income_color": "#059669",
    "expense_color": "#DC2626",
    "accent_color": "teal",
    "keyboard_zero_mode": "none",
    "currency": "IDR",
    "currency_format": "Rp 1.000.000",
}

_SENSITIVE_SETTING_KEYS = {
    "auth_secret_hash",
    "auth_mode",
    "session_hmac_key",
    "allow_public_register",
    "auth_rate_limits",
    "register_invite_code",
    "tx_templates",
}


def to_decimal(val: Any) -> Decimal:
    """Safely convert numeric values to Decimal without float binary drift."""
    if isinstance(val, Decimal):
        return val
    if val is None or val == "":
        return Decimal("0")
    try:
        return Decimal(str(val))
    except (InvalidOperation, ValueError):
        return Decimal("0")


def round_money(val: Any) -> float:
    """Quantize a monetary value to 2 decimal places using Decimal ROUND_HALF_UP."""
    return float(to_decimal(val).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))

_IS_VERCEL = bool(os.environ.get("VERCEL"))
DEFAULT_DB_PATH = Path("/tmp/lokafin.db") if _IS_VERCEL else Path("data/lokafin.db")
DEFAULT_UPLOADS_DIR = (
    Path("/tmp/lokafin_uploads") if _IS_VERCEL else Path("data/uploads")
)
DEFAULT_EXPORTS_DIR = (
    Path("/tmp/lokafin_exports") if _IS_VERCEL else Path("data/exports")
)

VALID_TYPES = ("Expense", "Income", "Transfer")

DEFAULT_WALLETS: list[str] = ["BCA", "SeaBank", "GoPay", "Cash"]

VALID_WALLET_ICONS: tuple[str, ...] = (
    "wallet",
    "landmark",
    "smartphone",
    "banknote",
    "credit-card",
    "piggy-bank",
    "shopping-bag",
    "briefcase",
    "trending-up",
    "shield",
    "coins",
    "gift",
    "vault",
    "globe",
    "gem",
    "layers",
    "qr-code",
    "badge-dollar-sign",
    "rocket",
    "star",
)


def default_wallet_style(name: str) -> tuple[str, str]:
    """Choose a distinctive default (hex_color, icon) template based on wallet name."""
    low = (name or "").strip().lower()
    if "bca" in low:
        return "#1D4ED8", "landmark"
    if "seabank" in low:
        return "#EA580C", "piggy-bank"
    if "gopay" in low or "gojek" in low:
        return "#059669", "smartphone"
    if "cash" in low or "tunai" in low:
        return "#B45309", "banknote"
    if "ovo" in low:
        return "#6D28D9", "smartphone"
    if "dana" in low:
        return "#0284C7", "smartphone"
    if "shopee" in low:
        return "#E11D48", "shopping-bag"
    if any(b in low for b in ("mandiri", "bni", "bri", "jago", "cimb", "permata")):
        return "#0369A1", "landmark"
    if any(b in low for b in ("ulos", "penjualan", "usaha", "toko")):
        return "#7C3AED", "shopping-bag"
    if any(b in low for b in ("testing", "kantor", "advance", "reimburse")):
        return "#0284C7", "briefcase"
    return "#0F766E", "wallet"


def normalize_wallet_color(color: str | None, fallback: str = "#0F766E") -> str:
    """Validate hex color (#RRGGBB, RRGGBB, #RGB, or RGB) or return fallback."""
    if color is None or not str(color).strip():
        return fallback
    clean = str(color).strip()
    if clean.startswith("#"):
        clean = clean[1:]
    if re.fullmatch(r"[0-9A-Fa-f]{3}", clean):
        clean = "".join(ch * 2 for ch in clean)
    if not re.fullmatch(r"[0-9A-Fa-f]{6}", clean):
        raise ValueError("Format warna harus hex #RRGGBB.")
    return f"#{clean.upper()}"


def normalize_wallet_icon(icon: str | None, fallback: str = "wallet") -> str:
    """Validate wallet icon template key or return fallback."""
    if icon is None or not str(icon).strip():
        return fallback
    clean = str(icon).strip().lower()
    if clean not in VALID_WALLET_ICONS:
        raise ValueError(f"Template icon tidak dikenal: {icon!r}")
    return clean


VALID_CATEGORY_ICONS: tuple[str, ...] = (
    # Makan & Minum (8)
    "utensils",
    "coffee",
    "pizza",
    "soup",
    "ice-cream",
    "apple",
    "wine",
    "flame",
    # Transportasi & Perjalanan (8)
    "car",
    "bike",
    "bus",
    "train",
    "plane",
    "fuel",
    "parking",
    "navigation",
    # Rumah & Tagihan (8)
    "home",
    "building",
    "zap",
    "wifi",
    "droplets",
    "smartphone",
    "phone",
    "wrench",
    # Belanja & Kebutuhan Diri (8)
    "shopping-bag",
    "shopping-cart",
    "shirt",
    "washing-machine",
    "scissors",
    "sparkles",
    "receipt",
    "percent",
    # Hiburan & Gaya Hidup (8)
    "youtube",
    "tv",
    "film",
    "music",
    "gamepad",
    "ticket",
    "gift",
    "paw-print",
    # Kesehatan, Pendidikan & Keluarga (9)
    "pill",
    "heart-pulse",
    "stethoscope",
    "dumbbell",
    "graduation-cap",
    "book-open",
    "users",
    "baby",
    "heart",
    # Kerja, Keuangan & Umum (15)
    "briefcase",
    "banknote",
    "piggy-bank",
    "trending-up",
    "landmark",
    "wallet",
    "coins",
    "calculator",
    "file-text",
    "award",
    "repeat",
    "tag",
    "folder",
    "help-circle",
    "more-horizontal",
    # Tambahan Makan, Belanja, Rumah, Gaya Hidup
    "cake",
    "cup-soda",
    "sandwich",
    "package",
    "truck",
    "compass",
    "bed",
    "key",
    "lamp",
    "laptop",
    "headphones",
    "camera",
    "crown",
    "watch",
    "shield-check",
    "heart-handshake",
)


def default_category_style(name: str) -> tuple[str, str]:
    """Choose a distinctive default (hex_color, icon) template based on category name."""
    low = (name or "").strip().lower()
    if any(k in low for k in ("kopi", "kafe", "coffee")):
        return "#92400E", "coffee"
    if any(k in low for k in ("makan", "kuliner", "jajan", "food", "snack")):
        return "#EA580C", "utensils"
    if any(k in low for k in ("transport", "grab", "gojek", "bensin", "ojek", "tol", "parkir")):
        return "#0284C7", "car"
    if any(k in low for k in ("belanja", "shopping", "mart", "grocer")):
        return "#D97706", "shopping-bag"
    if any(k in low for k in ("kos", "rumah", "sewa", "kontrak")):
        return "#7C3AED", "home"
    if any(k in low for k in ("listrik", "pln", "token")):
        return "#CA8A04", "zap"
    if any(k in low for k in ("indihome", "wifi", "internet")):
        return "#DC2626", "wifi"
    if any(k in low for k in ("pulsa", "kuota", "paket data", "telkomsel")):
        return "#2563EB", "smartphone"
    if any(k in low for k in ("obat", "apotek", "kesehatan", "dokter", "klinik")):
        return "#E11D48", "pill"
    if any(k in low for k in ("laundry", "cuci")):
        return "#0891B2", "washing-machine"
    if any(k in low for k in ("youtube", "netflix", "spotify", "streaming")):
        return "#DC2626", "youtube"
    if any(k in low for k in ("hiburan", "game", "bioskop", "nonton")):
        return "#9333EA", "gamepad"
    if any(k in low for k in ("savings interest", "bunga", "tabungan")):
        return "#059669", "piggy-bank"
    if any(k in low for k in ("admin bank", "pajak", "biaya adm")):
        return "#1D4ED8", "landmark"
    if any(k in low for k in ("ulos", "pakaian", "baju", "fashion")):
        return "#9333EA", "shirt"
    if any(k in low for k in ("testing", "cash advance", "kerja", "kantor", "reimburse")):
        return "#0369A1", "briefcase"
    if any(k in low for k in ("gaji", "salary", "bonus", "pendapatan")):
        return "#059669", "banknote"
    if any(k in low for k in ("govin", "bulanan", "keluarga")):
        return "#0D9488", "users"
    if any(k in low for k in ("adjustment", "penyesuaian", "servis", "perbaikan")):
        return "#475569", "wrench"
    if any(k in low for k in ("kuliah", "pendidikan", "sekolah", "buku", "kursus")):
        return "#4338CA", "graduation-cap"
    if any(k in low for k in ("donasi", "amal", "zakat", "sedekah")):
        return "#DB2777", "heart"
    if any(k in low for k in ("hadiah", "kado", "gift")):
        return "#C026D3", "gift"
    if any(k in low for k in ("others", "lainnya")):
        return "#64748B", "folder"
    return "#0F766E", "tag"


def normalize_category_icon(icon: str | None, fallback: str = "tag") -> str:
    """Validate category icon template key or return fallback."""
    if icon is None or not str(icon).strip():
        return fallback
    clean = str(icon).strip().lower()
    if clean not in VALID_CATEGORY_ICONS:
        raise ValueError(f"Template icon kategori tidak dikenal: {icon!r}")
    return clean

SEED_CATEGORY_RULES: list[tuple[str, str, str, str | None, int]] = [
    # (keyword, match_type, target_category, target_type, priority)
    ("bunga", "contains", "Savings Interest", "Income", 25),
    ("savings interest", "contains", "Savings Interest", "Income", 25),
    ("pengembalian uang testing", "contains", "Cash Advance Testing", "Income", 25),
    ("cash advance", "contains", "Cash Advance Testing", "Income", 25),
    ("admin bank", "contains", "Admin Bank BCA", None, 25),
    ("biaya adm", "contains", "Admin Bank BCA", None, 25),
    ("youtube", "contains", "YouTube Premium", None, 20),
    ("yt premium", "contains", "YouTube Premium", None, 20),
    ("indihome", "contains", "IndiHome", None, 20),
    ("wifi", "contains", "IndiHome", None, 20),
    ("internet", "contains", "IndiHome", None, 20),
    ("pln", "contains", "Listrik", None, 15),
    ("token listrik", "contains", "Listrik", None, 15),
    ("listrik", "contains", "Listrik", None, 15),
    ("pulsa", "contains", "Pulsa/Kuota", None, 15),
    ("kuota", "contains", "Pulsa/Kuota", None, 15),
    ("paket data", "contains", "Pulsa/Kuota", None, 15),
    ("telkomsel", "contains", "Pulsa/Kuota", None, 15),
    (r"\bxl\b", "regex", "Pulsa/Kuota", None, 15),
    ("indosat", "contains", "Pulsa/Kuota", None, 15),
    ("im3", "contains", "Pulsa/Kuota", None, 15),
    ("apotek", "contains", "Obat", None, 15),
    ("obat", "contains", "Obat", None, 15),
    ("kimia farma", "contains", "Obat", None, 15),
    ("halodoc", "contains", "Obat", None, 15),
    ("laundry", "contains", "Laundry", None, 15),
    ("cuci", "contains", "Laundry", None, 15),
    (r"\bkos\b", "regex", "Kos", None, 15),
    ("sewa kamar", "contains", "Kos", None, 15),
    ("ulos", "contains", "Penjualan Ulos Mama", "Income", 15),
    ("grab", "contains", "Transportasi", None, 10),
    ("gojek", "contains", "Transportasi", None, 10),
    ("bensin", "contains", "Transportasi", None, 10),
    (r"\btol\b", "regex", "Transportasi", None, 10),
    ("parkir", "contains", "Transportasi", None, 10),
    ("ojek", "contains", "Transportasi", None, 10),
    ("pangsit", "contains", "Makan", None, 10),
    ("mi goreng", "contains", "Makan", None, 10),
    ("nasgor", "contains", "Makan", None, 10),
    ("nasi goreng", "contains", "Makan", None, 10),
    ("tianlala", "contains", "Makan", None, 10),
    ("kantin", "contains", "Makan", None, 10),
    ("ayam", "contains", "Makan", None, 10),
    ("jus", "contains", "Makan", None, 10),
    ("kopi", "contains", "Makan", None, 10),
    ("makan", "contains", "Makan", None, 10),
    ("belanja", "contains", "Belanja", None, 10),
    ("alfamart", "contains", "Belanja", None, 10),
    ("alfagift", "contains", "Belanja", None, 10),
    ("indomaret", "contains", "Belanja", None, 10),
]

def _resolve_db_path(db_path: Path | str | None = None) -> Path:
    env_override = os.environ.get("LOKAFIN_DB_PATH")
    if env_override and (db_path is None or Path(db_path) == DEFAULT_DB_PATH):
        path = Path(env_override)
    else:
        path = Path(db_path) if db_path is not None else DEFAULT_DB_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


@contextmanager
def get_connection(db_path: Path | str | None = None) -> Iterator[sqlite3.Connection]:
    """Yield an initialized SQLite connection with WAL mode, busy_timeout, Row factory, and FK support."""
    resolved = _resolve_db_path(db_path)
    conn = sqlite3.connect(str(resolved), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    conn.execute("PRAGMA foreign_keys = ON;")
    before_changes = conn.total_changes
    committed_changes = False
    try:
        yield conn
        conn.commit()
        committed_changes = conn.total_changes > before_changes
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    if committed_changes:
        try:
            from app.cloud_sync import is_hydrating, is_turso_configured, push_to_turso

            if is_turso_configured() and not is_hydrating(resolved):
                push_to_turso(resolved)
        except Exception:
            # Error is recorded in cloud_sync._SYNC_STATUS; keep local SQLite responsive
            pass


def get_sqlite_pragmas(db_path: Path | str | None = None) -> dict[str, Any]:
    """Return active SQLite WAL, busy_timeout, and foreign_keys pragma settings."""
    with get_connection(db_path) as conn:
        jm = str(conn.execute("PRAGMA journal_mode;").fetchone()[0]).lower()
        bt = int(conn.execute("PRAGMA busy_timeout;").fetchone()[0])
        fk = int(conn.execute("PRAGMA foreign_keys;").fetchone()[0])
    return {"journal_mode": jm, "busy_timeout": bt, "foreign_keys": bool(fk)}


def _backup_db_before_migration(resolved: Path, from_version: int, to_version: int) -> Path | None:
    """Create a safe SQLite backup copy before running an incremental schema migration."""
    if not resolved.exists() or resolved.stat().st_size == 0:
        return None
    backup_dir = resolved.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_path = backup_dir / f"{resolved.stem}_pre_v{to_version}_{ts}.db"
    if backup_path.exists():
        backup_path = backup_dir / f"{resolved.stem}_pre_v{to_version}_{ts}_{from_version}.db"
    src_conn = sqlite3.connect(str(resolved), timeout=5.0)
    dst_conn = sqlite3.connect(str(backup_path))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()
    return backup_path


def init_db(db_path: Path | str | None = None) -> Path:
    """Create SQLite tables (v1 + incremental v2/v2.1), indexes, and initial seed data."""
    resolved = _resolve_db_path(db_path)
    if resolved == DEFAULT_DB_PATH:
        DEFAULT_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        DEFAULT_EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

    # Check if an existing populated database needs a pre-migration backup
    prev_version = 0
    if resolved.exists() and resolved.stat().st_size > 0:
        probe = sqlite3.connect(str(resolved), timeout=5.0)
        try:
            current_ver = int(probe.execute("PRAGMA user_version;").fetchone()[0])
            prev_version = current_ver
            has_tables = (
                probe.execute(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='transactions'"
                ).fetchone()[0]
                > 0
            )
        finally:
            probe.close()
        if has_tables and current_ver < SCHEMA_VERSION:
            _backup_db_before_migration(resolved, current_ver, SCHEMA_VERSION)

    with get_connection(resolved) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS wallets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                initial_balance REAL DEFAULT 0.0,
                is_active BOOLEAN DEFAULT 1,
                color TEXT DEFAULT '#0F766E',
                icon TEXT DEFAULT 'wallet'
            );

            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp DATETIME NOT NULL,
                type TEXT NOT NULL CHECK(type IN ('Expense', 'Income', 'Transfer')),
                category TEXT NOT NULL,
                amount REAL NOT NULL,
                currency TEXT DEFAULT 'IDR',
                memo TEXT DEFAULT '',
                wallet_raw TEXT NOT NULL,
                source_wallet TEXT NOT NULL,
                target_wallet TEXT,
                source_file TEXT,
                fingerprint TEXT UNIQUE,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_tx_timestamp ON transactions(timestamp);
            CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
            CREATE INDEX IF NOT EXISTS idx_tx_source_wallet ON transactions(source_wallet);
            CREATE INDEX IF NOT EXISTS idx_tx_target_wallet ON transactions(target_wallet);

            CREATE TABLE IF NOT EXISTS category_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                keyword TEXT NOT NULL,
                match_type TEXT DEFAULT 'contains' CHECK(match_type IN ('contains', 'regex')),
                target_category TEXT NOT NULL,
                target_type TEXT,
                priority INTEGER DEFAULT 10
            );

            CREATE TABLE IF NOT EXISTS import_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                source_type TEXT NOT NULL,
                imported_count INTEGER DEFAULT 0,
                skipped_count INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS transaction_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                transaction_id INTEGER UNIQUE NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
                filename TEXT DEFAULT 'receipt.jpg',
                mime_type TEXT DEFAULT 'image/jpeg',
                data_url TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_tx_attachments_tx_id ON transaction_attachments(transaction_id);

            -- Incremental Money Compass v2 tables (non-destructive)
            CREATE TABLE IF NOT EXISTS category_budgets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                month_key TEXT NOT NULL,
                limit_amount REAL NOT NULL CHECK(limit_amount > 0),
                rollover_enabled BOOLEAN DEFAULT 0,
                UNIQUE(category, month_key)
            );
            CREATE INDEX IF NOT EXISTS idx_budgets_month ON category_budgets(month_key);

            CREATE TABLE IF NOT EXISTS recurring_bills (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                subcategory TEXT DEFAULT '',
                bill_type TEXT DEFAULT 'EXPENSE',
                wallet TEXT NOT NULL,
                amount REAL NOT NULL CHECK(amount > 0),
                frequency TEXT NOT NULL CHECK(frequency IN ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY')),
                due_day INTEGER NOT NULL,
                next_due_date DATE NOT NULL,
                auto_remind_days INTEGER DEFAULT 3,
                is_active BOOLEAN DEFAULT 1,
                future_preview_enabled BOOLEAN DEFAULT 1
            );
            CREATE INDEX IF NOT EXISTS idx_bills_due ON recurring_bills(next_due_date, is_active);

            CREATE TABLE IF NOT EXISTS debts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                counterparty TEXT,
                debt_type TEXT NOT NULL CHECK(debt_type IN ('DEBT_OWED', 'RECEIVABLE')),
                principal_amount REAL NOT NULL CHECK(principal_amount > 0),
                remaining_amount REAL NOT NULL CHECK(remaining_amount >= 0),
                due_date DATE,
                status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'PARTIAL', 'PAID')),
                memo TEXT DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_debts_status ON debts(status, debt_type);

            CREATE TABLE IF NOT EXISTS debt_payments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                debt_id INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
                amount REAL NOT NULL CHECK(amount > 0),
                paid_at DATETIME NOT NULL,
                wallet TEXT NOT NULL,
                transaction_id INTEGER,
                note TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_debt_payments_debt ON debt_payments(debt_id);

            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                color TEXT DEFAULT '#0F766E',
                icon TEXT DEFAULT 'tag',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            -- Incremental Money Compass v2.1 tables
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                description TEXT NOT NULL,
                applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS quarantined_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                amount REAL NOT NULL CHECK(amount > 0),
                category TEXT NOT NULL,
                wallet TEXT NOT NULL,
                cool_off_until DATETIME NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'DISMISSED')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_quarantine_status ON quarantined_items(status, cool_off_until);

            CREATE TABLE IF NOT EXISTS app_settings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key TEXT UNIQUE NOT NULL,
                value TEXT NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            -- Multi-user accounts table
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                secret_hash TEXT NOT NULL DEFAULT '',
                auth_mode TEXT NOT NULL DEFAULT 'none',
                role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
                is_active BOOLEAN DEFAULT 1,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL DEFAULT 1,
                name TEXT NOT NULL,
                sort_order INTEGER DEFAULT 0,
                is_default BOOLEAN DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, name)
            );

            CREATE TABLE IF NOT EXISTS goals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER DEFAULT 1,
                name TEXT NOT NULL,
                target_amount REAL NOT NULL CHECK(target_amount > 0),
                current_amount REAL NOT NULL DEFAULT 0.0 CHECK(current_amount >= 0),
                target_date DATE,
                color TEXT DEFAULT '#0F766E',
                currency TEXT DEFAULT 'IDR',
                status TEXT NOT NULL DEFAULT 'ONGOING' CHECK(status IN ('ONGOING', 'ACHIEVED')),
                memo TEXT DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status, account_id);

            CREATE TABLE IF NOT EXISTS subcategories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category_id INTEGER,
                category_name TEXT NOT NULL,
                name TEXT NOT NULL,
                sort_order INTEGER DEFAULT 0,
                UNIQUE(category_name, name)
            );
            CREATE INDEX IF NOT EXISTS idx_subcategories_cat ON subcategories(category_name);
            """
        )

        # v2.1 incremental columns: idempotency_key on transactions & debt_payments
        tx_cols = {r[1] for r in conn.execute("PRAGMA table_info(transactions)").fetchall()}
        if "idempotency_key" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN idempotency_key TEXT")
        if "subcategory" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN subcategory TEXT DEFAULT ''")
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_idempotency_key
            ON transactions(idempotency_key)
            WHERE idempotency_key IS NOT NULL AND idempotency_key != ''
            """
        )

        dp_cols = {r[1] for r in conn.execute("PRAGMA table_info(debt_payments)").fetchall()}
        if "idempotency_key" not in dp_cols:
            conn.execute("ALTER TABLE debt_payments ADD COLUMN idempotency_key TEXT")
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_payments_idempotency_key
            ON debt_payments(idempotency_key)
            WHERE idempotency_key IS NOT NULL AND idempotency_key != ''
            """
        )

        # v2.2 incremental columns on existing tables
        budget_cols = {r[1] for r in conn.execute("PRAGMA table_info(category_budgets)").fetchall()}
        if "name" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN name TEXT DEFAULT ''")
        if "color" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN color TEXT DEFAULT '#0F766E'")
        if "period" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN period TEXT DEFAULT 'MONTHLY'")
        if "day_of_month" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN day_of_month INTEGER DEFAULT 1")
        if "is_fix_spending" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN is_fix_spending BOOLEAN DEFAULT 0")
        if "subcategory" not in budget_cols:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN subcategory TEXT DEFAULT ''")
        budget_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='category_budgets'"
        ).fetchone()
        if budget_sql_row and budget_sql_row[0] and "UNIQUE(user_id, account_id, category, subcategory, month_key)" not in str(budget_sql_row[0]):
            b_uid_expr = "COALESCE(user_id, 1)" if "user_id" in budget_cols else "1"
            b_acc_expr = "COALESCE(account_id, 1)" if "account_id" in budget_cols else "1"
            b_tgt_expr = "COALESCE(targets_json, '')" if "targets_json" in budget_cols else "''"
            b_ord_expr = "COALESCE(sort_order, 0)" if "sort_order" in budget_cols else "0"
            conn.execute(
                """
                CREATE TABLE category_budgets_sub (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    category TEXT NOT NULL,
                    subcategory TEXT DEFAULT '',
                    targets_json TEXT DEFAULT '',
                    month_key TEXT NOT NULL,
                    limit_amount REAL NOT NULL CHECK(limit_amount > 0),
                    rollover_enabled BOOLEAN DEFAULT 0,
                    name TEXT DEFAULT '',
                    color TEXT DEFAULT '#0F766E',
                    period TEXT DEFAULT 'MONTHLY',
                    day_of_month INTEGER DEFAULT 1,
                    is_fix_spending BOOLEAN DEFAULT 0,
                    sort_order INTEGER DEFAULT 0,
                    UNIQUE(user_id, account_id, category, subcategory, month_key)
                )
                """
            )
            conn.execute(
                f"""
                INSERT OR IGNORE INTO category_budgets_sub (
                    id, user_id, account_id, category, subcategory, targets_json, month_key, limit_amount, rollover_enabled,
                    name, color, period, day_of_month, is_fix_spending, sort_order
                )
                SELECT
                    id, {b_uid_expr}, {b_acc_expr}, category, COALESCE(subcategory, ''), {b_tgt_expr}, month_key,
                    limit_amount, COALESCE(rollover_enabled, 0), COALESCE(name, ''),
                    COALESCE(color, '#0F766E'), COALESCE(period, 'MONTHLY'),
                    COALESCE(day_of_month, 1), COALESCE(is_fix_spending, 0), {b_ord_expr}
                FROM category_budgets
                """
            )
            conn.execute("DROP TABLE category_budgets")
            conn.execute("ALTER TABLE category_budgets_sub RENAME TO category_budgets")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_budgets_month ON category_budgets(month_key)")

        q_cols = {r[1] for r in conn.execute("PRAGMA table_info(quarantined_items)").fetchall()}
        if "subcategory" not in q_cols:
            conn.execute("ALTER TABLE quarantined_items ADD COLUMN subcategory TEXT DEFAULT ''")
        if "account_id" not in q_cols:
            conn.execute("ALTER TABLE quarantined_items ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")

        budget_cols_after = {r[1] for r in conn.execute("PRAGMA table_info(category_budgets)").fetchall()}
        if "targets_json" not in budget_cols_after:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN targets_json TEXT DEFAULT ''")
        if "sort_order" not in budget_cols_after:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN sort_order INTEGER DEFAULT 0")
        if "account_id" not in budget_cols_after:
            conn.execute("ALTER TABLE category_budgets ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")

        bill_cols = {r[1] for r in conn.execute("PRAGMA table_info(recurring_bills)").fetchall()}
        if "future_preview_enabled" not in bill_cols:
            conn.execute("ALTER TABLE recurring_bills ADD COLUMN future_preview_enabled BOOLEAN DEFAULT 1")
        if "subcategory" not in bill_cols:
            conn.execute("ALTER TABLE recurring_bills ADD COLUMN subcategory TEXT DEFAULT ''")
        if "bill_type" not in bill_cols:
            conn.execute("ALTER TABLE recurring_bills ADD COLUMN bill_type TEXT DEFAULT 'EXPENSE'")
        if "account_id" not in bill_cols:
            conn.execute("ALTER TABLE recurring_bills ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")

        debt_cols_acc = {r[1] for r in conn.execute("PRAGMA table_info(debts)").fetchall()}
        if "account_id" not in debt_cols_acc:
            conn.execute("ALTER TABLE debts ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")

        cat_cols_acc = {r[1] for r in conn.execute("PRAGMA table_info(categories)").fetchall()}
        if "account_id" not in cat_cols_acc:
            conn.execute("ALTER TABLE categories ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")
        sub_cols_acc = {r[1] for r in conn.execute("PRAGMA table_info(subcategories)").fetchall()}
        if "account_id" not in sub_cols_acc:
            conn.execute("ALTER TABLE subcategories ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")
        rule_cols_acc = {r[1] for r in conn.execute("PRAGMA table_info(category_rules)").fetchall()}
        if "account_id" not in rule_cols_acc:
            conn.execute("ALTER TABLE category_rules ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1")

        cat_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='categories'"
        ).fetchone()
        if cat_sql_row and cat_sql_row[0] and "UNIQUE(user_id, account_id, name)" not in str(cat_sql_row[0]):
            c_uid_expr = "COALESCE(user_id, 1)" if "user_id" in cat_cols_acc else "1"
            c_acc_expr = "COALESCE(account_id, 1)" if "account_id" in cat_cols_acc else "1"
            c_type_expr = "COALESCE(type, 'EXPENSE')" if "type" in cat_cols_acc else "'EXPENSE'"
            c_ord_expr = "COALESCE(sort_order, 0)" if "sort_order" in cat_cols_acc else "0"
            conn.execute(
                """
                CREATE TABLE categories_acc (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    name TEXT NOT NULL,
                    color TEXT DEFAULT '#0F766E',
                    icon TEXT DEFAULT 'tag',
                    type TEXT DEFAULT 'EXPENSE',
                    sort_order INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(user_id, account_id, name)
                )
                """
            )
            conn.execute(
                f"""
                INSERT OR IGNORE INTO categories_acc (id, user_id, account_id, name, color, icon, type, sort_order, created_at)
                SELECT id, {c_uid_expr}, {c_acc_expr}, name, COALESCE(color, '#0F766E'), COALESCE(icon, 'tag'),
                       {c_type_expr}, {c_ord_expr}, created_at
                FROM categories
                """
            )
            conn.execute("DROP TABLE categories")
            conn.execute("ALTER TABLE categories_acc RENAME TO categories")

        sub_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='subcategories'"
        ).fetchone()
        if sub_sql_row and sub_sql_row[0] and "UNIQUE(user_id, account_id, category_name, name)" not in str(sub_sql_row[0]):
            s_uid_expr = "COALESCE(user_id, 1)" if "user_id" in sub_cols_acc else "1"
            s_acc_expr = "COALESCE(account_id, 1)" if "account_id" in sub_cols_acc else "1"
            conn.execute(
                """
                CREATE TABLE subcategories_acc (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    category_id INTEGER,
                    category_name TEXT NOT NULL,
                    name TEXT NOT NULL,
                    sort_order INTEGER DEFAULT 0,
                    UNIQUE(user_id, account_id, category_name, name)
                )
                """
            )
            conn.execute(
                f"""
                INSERT OR IGNORE INTO subcategories_acc (id, user_id, account_id, category_id, category_name, name, sort_order)
                SELECT id, {s_uid_expr}, {s_acc_expr}, category_id, category_name, name, COALESCE(sort_order, 0)
                FROM subcategories
                """
            )
            conn.execute("DROP TABLE subcategories")
            conn.execute("ALTER TABLE subcategories_acc RENAME TO subcategories")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_subcategories_cat ON subcategories(category_name)")
        bill_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='recurring_bills'"
        ).fetchone()
        if bill_sql_row and bill_sql_row[0] and "'DAILY'" not in str(bill_sql_row[0]):
            rb_uid_expr = "COALESCE(user_id, 1)" if "user_id" in bill_cols else "1"
            conn.execute(
                """
                CREATE TABLE recurring_bills_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    title TEXT NOT NULL,
                    category TEXT NOT NULL,
                    subcategory TEXT DEFAULT '',
                    bill_type TEXT DEFAULT 'EXPENSE',
                    wallet TEXT NOT NULL,
                    amount REAL NOT NULL CHECK(amount > 0),
                    frequency TEXT NOT NULL CHECK(frequency IN ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY')),
                    due_day INTEGER NOT NULL,
                    next_due_date DATE NOT NULL,
                    auto_remind_days INTEGER DEFAULT 3,
                    is_active BOOLEAN DEFAULT 1,
                    future_preview_enabled BOOLEAN DEFAULT 1
                )
                """
            )
            conn.execute(
                f"""
                INSERT INTO recurring_bills_new (
                    id, user_id, title, category, subcategory, bill_type, wallet, amount,
                    frequency, due_day, next_due_date, auto_remind_days, is_active, future_preview_enabled
                )
                SELECT
                    id, {rb_uid_expr}, title, category, COALESCE(subcategory, ''),
                    COALESCE(bill_type, 'EXPENSE'), wallet, amount, frequency, due_day,
                    next_due_date, COALESCE(auto_remind_days, 3), COALESCE(is_active, 1),
                    COALESCE(future_preview_enabled, 1)
                FROM recurring_bills
                """
            )
            conn.execute("DROP TABLE recurring_bills")
            conn.execute("ALTER TABLE recurring_bills_new RENAME TO recurring_bills")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_bills_due ON recurring_bills(next_due_date, is_active)")

        debt_cols = {r[1] for r in conn.execute("PRAGMA table_info(debts)").fetchall()}
        if "color" not in debt_cols:
            conn.execute("ALTER TABLE debts ADD COLUMN color TEXT DEFAULT '#0F766E'")
        if "donot_use_wallet" not in debt_cols:
            conn.execute("ALTER TABLE debts ADD COLUMN donot_use_wallet BOOLEAN DEFAULT 0")
        if "installment_months" not in debt_cols:
            conn.execute("ALTER TABLE debts ADD COLUMN installment_months INTEGER DEFAULT NULL")

        # v3.0 multi-user migration: add user_id to all user-scoped tables & rebuild UNIQUE constraints
        for tbl_uid in (
            "accounts",
            "wallets",
            "transactions",
            "categories",
            "subcategories",
            "category_rules",
            "category_budgets",
            "recurring_bills",
            "debts",
            "debt_payments",
            "goals",
            "quarantined_items",
            "import_logs",
        ):
            t_cols = {r[1] for r in conn.execute(f"PRAGMA table_info({tbl_uid})").fetchall()}
            if "user_id" not in t_cols:
                conn.execute(f"ALTER TABLE {tbl_uid} ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")

        cat_cols = {r[1] for r in conn.execute("PRAGMA table_info(categories)").fetchall()}
        migrated_cat_style = False
        if "color" not in cat_cols:
            conn.execute("ALTER TABLE categories ADD COLUMN color TEXT DEFAULT '#0F766E'")
            migrated_cat_style = True
        if "icon" not in cat_cols:
            conn.execute("ALTER TABLE categories ADD COLUMN icon TEXT DEFAULT 'tag'")
            migrated_cat_style = True
        if "type" not in cat_cols:
            conn.execute("ALTER TABLE categories ADD COLUMN type TEXT DEFAULT 'EXPENSE'")
        if "sort_order" not in cat_cols:
            conn.execute("ALTER TABLE categories ADD COLUMN sort_order INTEGER DEFAULT 0")
        if migrated_cat_style:
            for c_row in conn.execute("SELECT id, name FROM categories").fetchall():
                def_c, def_i = default_category_style(str(c_row["name"]))
                conn.execute(
                    "UPDATE categories SET color = ?, icon = ? WHERE id = ?",
                    (def_c, def_i, c_row["id"]),
                )

        wallet_cols = {r[1] for r in conn.execute("PRAGMA table_info(wallets)").fetchall()}
        migrated_style = False
        if "color" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN color TEXT DEFAULT '#0F766E'")
            migrated_style = True
        if "icon" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN icon TEXT DEFAULT 'wallet'")
            migrated_style = True
        if "account_id" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN account_id INTEGER DEFAULT 1")
        if "exclude_from_balance" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN exclude_from_balance BOOLEAN DEFAULT 0")
        if "is_archived" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN is_archived BOOLEAN DEFAULT 0")
        if "sort_order" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN sort_order INTEGER DEFAULT 0")
        if migrated_style:
            for w_row in conn.execute("SELECT id, name FROM wallets").fetchall():
                def_c, def_i = default_wallet_style(str(w_row["name"]))
                conn.execute(
                    "UPDATE wallets SET color = ?, icon = ? WHERE id = ?",
                    (def_c, def_i, w_row["id"]),
                )

        if prev_version < 5:
            # Rebuild tables that had global UNIQUE constraints so they are scoped per user_id
            # 1. accounts -> UNIQUE(user_id, name)
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS accounts_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    name TEXT NOT NULL,
                    sort_order INTEGER DEFAULT 0,
                    is_default BOOLEAN DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(user_id, name)
                );
                INSERT INTO accounts_v5 (id, user_id, name, sort_order, is_default, created_at)
                SELECT id, COALESCE(user_id, 1), name, COALESCE(sort_order, 0), COALESCE(is_default, 0), created_at FROM accounts;
                DROP TABLE accounts;
                ALTER TABLE accounts_v5 RENAME TO accounts;

                CREATE TABLE IF NOT EXISTS wallets_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    name TEXT NOT NULL,
                    initial_balance REAL DEFAULT 0.0,
                    is_active BOOLEAN DEFAULT 1,
                    color TEXT DEFAULT '#0F766E',
                    icon TEXT DEFAULT 'wallet',
                    account_id INTEGER DEFAULT 1,
                    exclude_from_balance BOOLEAN DEFAULT 0,
                    is_archived BOOLEAN DEFAULT 0,
                    sort_order INTEGER DEFAULT 0,
                    UNIQUE(user_id, name)
                );
                INSERT INTO wallets_v5 (id, user_id, name, initial_balance, is_active, color, icon, account_id, exclude_from_balance, is_archived, sort_order)
                SELECT id, COALESCE(user_id, 1), name, COALESCE(initial_balance, 0.0), COALESCE(is_active, 1),
                       COALESCE(color, '#0F766E'), COALESCE(icon, 'wallet'), COALESCE(account_id, 1),
                       COALESCE(exclude_from_balance, 0), COALESCE(is_archived, 0), COALESCE(sort_order, 0)
                FROM wallets;
                DROP TABLE wallets;
                ALTER TABLE wallets_v5 RENAME TO wallets;

                CREATE TABLE IF NOT EXISTS categories_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    name TEXT NOT NULL,
                    color TEXT DEFAULT '#0F766E',
                    icon TEXT DEFAULT 'tag',
                    type TEXT DEFAULT 'EXPENSE',
                    sort_order INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(user_id, account_id, name)
                );
                INSERT INTO categories_v5 (id, user_id, account_id, name, color, icon, type, sort_order, created_at)
                SELECT id, COALESCE(user_id, 1), COALESCE(account_id, 1), name, COALESCE(color, '#0F766E'), COALESCE(icon, 'tag'),
                       COALESCE(type, 'EXPENSE'), COALESCE(sort_order, 0), created_at
                FROM categories;
                DROP TABLE categories;
                ALTER TABLE categories_v5 RENAME TO categories;

                CREATE TABLE IF NOT EXISTS subcategories_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    category_id INTEGER,
                    category_name TEXT NOT NULL,
                    name TEXT NOT NULL,
                    sort_order INTEGER DEFAULT 0,
                    UNIQUE(user_id, account_id, category_name, name)
                );
                INSERT INTO subcategories_v5 (id, user_id, account_id, category_id, category_name, name, sort_order)
                SELECT id, COALESCE(user_id, 1), COALESCE(account_id, 1), category_id, category_name, name, COALESCE(sort_order, 0)
                FROM subcategories;
                DROP TABLE subcategories;
                ALTER TABLE subcategories_v5 RENAME TO subcategories;
                CREATE INDEX IF NOT EXISTS idx_subcategories_cat ON subcategories(category_name);

                CREATE TABLE IF NOT EXISTS category_budgets_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    account_id INTEGER NOT NULL DEFAULT 1,
                    category TEXT NOT NULL,
                    subcategory TEXT DEFAULT '',
                    targets_json TEXT DEFAULT '',
                    month_key TEXT NOT NULL,
                    limit_amount REAL NOT NULL CHECK(limit_amount > 0),
                    rollover_enabled BOOLEAN DEFAULT 0,
                    name TEXT DEFAULT '',
                    color TEXT DEFAULT '#0F766E',
                    period TEXT DEFAULT 'MONTHLY',
                    day_of_month INTEGER DEFAULT 1,
                    is_fix_spending BOOLEAN DEFAULT 0,
                    sort_order INTEGER DEFAULT 0,
                    UNIQUE(user_id, account_id, category, subcategory, month_key)
                );
                INSERT INTO category_budgets_v5 (
                    id, user_id, account_id, category, subcategory, targets_json, month_key,
                    limit_amount, rollover_enabled, name, color, period, day_of_month,
                    is_fix_spending, sort_order
                )
                SELECT id, COALESCE(user_id, 1), COALESCE(account_id, 1), category, COALESCE(subcategory, ''),
                       COALESCE(targets_json, ''), month_key, limit_amount,
                       COALESCE(rollover_enabled, 0), COALESCE(name, ''),
                       COALESCE(color, '#0F766E'), COALESCE(period, 'MONTHLY'),
                       COALESCE(day_of_month, 1), COALESCE(is_fix_spending, 0),
                       COALESCE(sort_order, 0)
                FROM category_budgets;
                DROP TABLE category_budgets;
                ALTER TABLE category_budgets_v5 RENAME TO category_budgets;
                CREATE INDEX IF NOT EXISTS idx_budgets_month ON category_budgets(month_key);

                CREATE TABLE IF NOT EXISTS transactions_v5 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    timestamp DATETIME NOT NULL,
                    type TEXT NOT NULL CHECK(type IN ('Expense', 'Income', 'Transfer')),
                    category TEXT NOT NULL,
                    subcategory TEXT DEFAULT '',
                    amount REAL NOT NULL,
                    currency TEXT DEFAULT 'IDR',
                    memo TEXT DEFAULT '',
                    wallet_raw TEXT NOT NULL,
                    source_wallet TEXT NOT NULL,
                    target_wallet TEXT,
                    source_file TEXT,
                    fingerprint TEXT,
                    idempotency_key TEXT,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(user_id, fingerprint)
                );
                INSERT INTO transactions_v5 (id, user_id, timestamp, type, category, subcategory, amount, currency, memo, wallet_raw, source_wallet, target_wallet, source_file, fingerprint, idempotency_key, created_at)
                SELECT id, COALESCE(user_id, 1), timestamp, type, category, COALESCE(subcategory, ''), amount,
                       COALESCE(currency, 'IDR'), COALESCE(memo, ''), wallet_raw, source_wallet, target_wallet,
                       source_file, fingerprint, idempotency_key, created_at
                FROM transactions;
                DROP TABLE transactions;
                ALTER TABLE transactions_v5 RENAME TO transactions;
                CREATE INDEX IF NOT EXISTS idx_tx_timestamp ON transactions(timestamp);
                CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
                CREATE INDEX IF NOT EXISTS idx_tx_source_wallet ON transactions(source_wallet);
                CREATE INDEX IF NOT EXISTS idx_tx_target_wallet ON transactions(target_wallet);
                CREATE INDEX IF NOT EXISTS idx_tx_user_id ON transactions(user_id);
                CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_idempotency_key
                ON transactions(user_id, idempotency_key)
                WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
                """
            )
            conn.execute("DROP INDEX IF EXISTS idx_debt_payments_idempotency_key")
            conn.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_payments_idempotency_key
                ON debt_payments(user_id, idempotency_key)
                WHERE idempotency_key IS NOT NULL AND idempotency_key != ''
                """
            )

        # Seed default admin user (id=1) if users table is empty
        user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if user_count == 0:
            legacy_hash_row = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'auth_secret_hash'"
            ).fetchone()
            legacy_mode_row = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'auth_mode'"
            ).fetchone()
            l_hash = str(legacy_hash_row["value"]) if legacy_hash_row else ""
            l_mode = str(legacy_mode_row["value"]) if legacy_mode_row else "none"
            conn.execute(
                """
                INSERT OR IGNORE INTO users (id, username, display_name, secret_hash, auth_mode, role, is_active)
                VALUES (1, 'admin', 'Admin', ?, ?, 'admin', 1)
                """,
                (l_hash, l_mode),
            )

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
            (1, "Money Compass v1 core schema"),
        )
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
            (2, "Money Compass v2 budgets, bills, debts, categories & wallet styles"),
        )
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
            (3, "Money Compass v2.1 idempotency_key, quarantined_items & schema_migrations"),
        )
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
            (4, "Money Compass v2.2 multi-account, goals, subcategories, wallet archive/exclude, fix spending & balance rules"),
        )
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
            (5, "Money Compass v3 multi-user isolation (users table & user_id scoping)"),
        )
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION};")

        account_count = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
        if account_count == 0:
            conn.execute(
                "INSERT OR IGNORE INTO accounts (id, name, sort_order, is_default) VALUES (1, 'Utama', 0, 1)"
            )

        repair_orphan_account_ids(conn)

        skip_seed_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'skip_default_seed'"
        ).fetchone()
        allow_default_seed = not (skip_seed_row and str(skip_seed_row[0]) == "1")

        if allow_default_seed:
            wallet_count = conn.execute("SELECT COUNT(*) FROM wallets").fetchone()[0]
            if wallet_count == 0:
                conn.executemany(
                    "INSERT OR IGNORE INTO wallets (name, initial_balance, is_active, color, icon) VALUES (?, 0.0, 1, ?, ?)",
                    [(w, *default_wallet_style(w)) for w in DEFAULT_WALLETS],
                )

            rule_count = conn.execute("SELECT COUNT(*) FROM category_rules").fetchone()[0]
            if rule_count == 0:
                conn.executemany(
                    """
                    INSERT INTO category_rules (keyword, match_type, target_category, target_type, priority)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    SEED_CATEGORY_RULES,
                )

    return resolved


def repair_orphan_account_ids(conn: sqlite3.Connection) -> int:
    """Remap rows whose account_id no longer exists in accounts for their user to that user's default account."""
    total_fixed = 0
    user_rows = conn.execute("SELECT DISTINCT user_id FROM accounts").fetchall()
    for ur in user_rows:
        uid = int(ur["user_id"] if hasattr(ur, "keys") else ur[0])
        def_row = conn.execute(
            "SELECT id FROM accounts WHERE user_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1",
            (uid,),
        ).fetchone()
        if not def_row:
            continue
        def_acc_id = int(def_row["id"] if hasattr(def_row, "keys") else def_row[0])
        for tbl in (
            "category_budgets",
            "recurring_bills",
            "debts",
            "quarantined_items",
            "goals",
            "wallets",
            "categories",
            "subcategories",
            "category_rules",
        ):
            cur = conn.execute(
                f"""
                UPDATE OR IGNORE {tbl}
                SET account_id = ?
                WHERE user_id = ?
                  AND COALESCE(account_id, 1) NOT IN (SELECT id FROM accounts WHERE user_id = ?)
                """,
                (def_acc_id, uid, uid),
            )
            if cur.rowcount and cur.rowcount > 0:
                total_fixed += cur.rowcount
    return total_fixed


def parse_wallet_field(tx_type: str, wallet_raw: str) -> tuple[str, str, str | None]:
    """Split wallet string into (normalized_wallet_raw, source_wallet, target_wallet)."""
    raw = (wallet_raw or "").strip()
    if not raw:
        raise ValueError("Wallet cannot be empty.")
    if tx_type == "Transfer":
        if "->" not in raw:
            raise ValueError(f"Transfer wallet must use 'Source -> Target' format, got: {raw!r}")
        parts = raw.split("->")
        if len(parts) != 2 or not parts[0].strip() or not parts[1].strip():
            raise ValueError(f"Invalid Transfer wallet format: {raw!r}")
        src = parts[0].strip()
        dst = parts[1].strip()
        if src.lower() == dst.lower():
            raise ValueError("Dompet sumber dan tujuan tidak boleh sama untuk Transfer.")
        return f"{src} -> {dst}", src, dst
    return raw, raw, None


def normalize_amount(tx_type: str, amount: float) -> float:
    """Enforce negative amount for Expense and positive amount for Income/Transfer."""
    val = float(amount)
    if val == 0.0:
        return 0.0
    if tx_type == "Expense":
        return -abs(val)
    if tx_type in ("Income", "Transfer"):
        return abs(val)
    raise ValueError(f"Unsupported transaction type: {tx_type!r}")


def compute_fingerprint(
    timestamp_iso: str, amount: float, wallet_raw: str, memo: str | None
) -> str:
    """Compute deterministic SHA-256 fingerprint for anti-duplicate checks."""
    clean_memo = (memo or "").strip()
    payload = f"{timestamp_iso}|{float(amount):.2f}|{wallet_raw.strip()}|{clean_memo}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _ensure_wallets_exist(conn: sqlite3.Connection, wallet_names: set[str]) -> None:
    uid = get_current_user_id()
    acc_row = conn.execute(
        "SELECT id FROM accounts WHERE user_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1",
        (uid,),
    ).fetchone()
    default_acc_id = int(acc_row["id"]) if acc_row else 1
    for name in sorted(w for w in wallet_names if w):
        def_c, def_i = default_wallet_style(name)
        conn.execute(
            "INSERT OR IGNORE INTO wallets (user_id, name, initial_balance, is_active, color, icon, account_id) VALUES (?, ?, 0.0, 1, ?, ?, ?)",
            (uid, name, def_c, def_i, default_acc_id),
        )


def _validate_attachment_data_url(data_url: str) -> str:
    clean = (data_url or "").strip()
    if not clean.startswith("data:image/"):
        raise ValueError("Format lampiran gambar tidak valid (harus data:image/...).")
    if len(clean) > 2_000_000:
        raise ValueError("Ukuran lampiran gambar terlalu besar (maks 1.5 MB).")
    return clean


def _upsert_attachment_in_conn(
    conn: sqlite3.Connection,
    tx_id: int,
    data_url: str,
    filename: str = "receipt.jpg",
    mime_type: str = "image/jpeg",
) -> None:
    clean_url = _validate_attachment_data_url(data_url)
    clean_name = (filename or "receipt.jpg").strip()[:160] or "receipt.jpg"
    clean_mime = (mime_type or "image/jpeg").strip()[:64] or "image/jpeg"
    conn.execute(
        """
        INSERT INTO transaction_attachments (transaction_id, filename, mime_type, data_url)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(transaction_id) DO UPDATE SET
            filename = excluded.filename,
            mime_type = excluded.mime_type,
            data_url = excluded.data_url,
            created_at = CURRENT_TIMESTAMP
        """,
        (int(tx_id), clean_name, clean_mime, clean_url),
    )


def get_transaction_attachment(
    tx_id: int, db_path: Path | str | None = None
) -> dict[str, Any] | None:
    """Return the receipt attachment row for a transaction owned by current user, or None."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        row = conn.execute(
            """
            SELECT a.id, a.transaction_id, a.filename, a.mime_type, a.data_url, a.created_at
            FROM transaction_attachments a
            JOIN transactions t ON t.id = a.transaction_id
            WHERE a.transaction_id = ? AND t.user_id = ?
            """,
            (int(tx_id), uid),
        ).fetchone()
    return dict(row) if row is not None else None


def upsert_transaction_attachment(
    tx_id: int,
    data_url: str,
    filename: str = "receipt.jpg",
    mime_type: str = "image/jpeg",
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Attach or replace a receipt image on an existing transaction."""
    init_db(db_path)
    uid = get_current_user_id()
    clean_url = _validate_attachment_data_url(data_url)
    with get_connection(db_path) as conn:
        exists = conn.execute(
            "SELECT 1 FROM transactions WHERE id = ? AND user_id = ?", (int(tx_id), uid)
        ).fetchone()
        if exists is None:
            raise ValueError("Transaction not found.")
        _upsert_attachment_in_conn(conn, int(tx_id), clean_url, filename, mime_type)
        row = conn.execute(
            """
            SELECT id, transaction_id, filename, mime_type, data_url, created_at
            FROM transaction_attachments
            WHERE transaction_id = ?
            """,
            (int(tx_id),),
        ).fetchone()
    return dict(row)


def delete_transaction_attachment(
    tx_id: int, db_path: Path | str | None = None
) -> bool:
    """Remove the receipt attachment from a transaction."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        cur = conn.execute(
            """
            DELETE FROM transaction_attachments
            WHERE transaction_id = ?
              AND EXISTS (SELECT 1 FROM transactions t WHERE t.id = ? AND t.user_id = ?)
            """,
            (int(tx_id), int(tx_id), uid),
        )
    return cur.rowcount > 0


def insert_transactions(
    rows: list[dict[str, Any]],
    source_file: str = "manual",
    source_type: str = "manual",
    db_path: Path | str | None = None,
) -> tuple[int, int]:
    """Insert normalized transaction rows into SQLite and log the import batch."""
    init_db(db_path)
    uid = get_current_user_id()
    inserted = 0
    skipped = 0
    seen_wallets: set[str] = set()

    with get_connection(db_path) as conn:
        for row in rows:
            tx_type = str(row["type"]).strip()
            if tx_type not in VALID_TYPES:
                raise ValueError(f"Invalid transaction type: {tx_type!r}")

            timestamp_iso = str(row["timestamp"]).strip()
            category = str(row.get("category") or "").strip()
            if not category:
                category = "Transfer" if tx_type == "Transfer" else "Others"

            wallet_norm, src_wallet, dst_wallet = parse_wallet_field(
                tx_type, str(row["wallet_raw"])
            )
            amount_norm = normalize_amount(tx_type, float(row["amount"]))
            currency = str(row.get("currency") or "IDR").strip() or "IDR"
            memo = "" if row.get("memo") is None else str(row.get("memo"))
            row_source = str(row.get("source_file") or source_file)
            fp = row.get("fingerprint") or compute_fingerprint(
                timestamp_iso, amount_norm, wallet_norm, memo
            )
            idem_raw = row.get("idempotency_key")
            idem_key = str(idem_raw).strip() if idem_raw is not None and str(idem_raw).strip() else None

            if idem_key:
                dup_idem = conn.execute(
                    "SELECT 1 FROM transactions WHERE user_id = ? AND idempotency_key = ?",
                    (uid, idem_key),
                ).fetchone()
                if dup_idem is not None:
                    skipped += 1
                    continue

            seen_wallets.add(src_wallet)
            if dst_wallet:
                seen_wallets.add(dst_wallet)

            receipt_data_url = row.get("receipt_data_url")
            validated_receipt_url: str | None = None
            if receipt_data_url:
                validated_receipt_url = _validate_attachment_data_url(str(receipt_data_url))

            cur = conn.execute(
                """
                INSERT OR IGNORE INTO transactions (
                    user_id, timestamp, type, category, amount, currency, memo,
                    wallet_raw, source_wallet, target_wallet, source_file, fingerprint,
                    idempotency_key, subcategory
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    uid,
                    timestamp_iso,
                    tx_type,
                    category,
                    amount_norm,
                    currency,
                    memo,
                    wallet_norm,
                    src_wallet,
                    dst_wallet,
                    row_source,
                    fp,
                    idem_key,
                    str(row.get("subcategory") or "").strip(),
                ),
            )
            if cur.rowcount == 1:
                inserted += 1
                if validated_receipt_url and cur.lastrowid is not None:
                    _upsert_attachment_in_conn(
                        conn,
                        int(cur.lastrowid),
                        validated_receipt_url,
                        filename=str(row.get("receipt_filename") or "receipt.jpg"),
                        mime_type=str(row.get("receipt_mime_type") or "image/jpeg"),
                    )
            else:
                skipped += 1

        _ensure_wallets_exist(conn, seen_wallets)
        conn.execute(
            """
            INSERT INTO import_logs (user_id, filename, source_type, imported_count, skipped_count)
            VALUES (?, ?, ?, ?, ?)
            """,
            (uid, source_file, source_type, inserted, skipped),
        )

    return inserted, skipped


def fetch_transactions(
    start_dt: str | None = None,
    end_dt: str | None = None,
    wallet: str | None = None,
    tx_type: str | None = None,
    category: str | None = None,
    search_memo: str | None = None,
    account_id: int | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Query transactions ordered newest-first with stable tie ordering."""
    init_db(db_path)
    uid = get_current_user_id()
    clauses: list[str] = ["user_id = ?"]
    params: list[Any] = [uid]

    if start_dt:
        clauses.append("timestamp >= ?")
        params.append(start_dt)
    if end_dt:
        clauses.append("timestamp <= ?")
        params.append(end_dt)
    if wallet and wallet != "Semua":
        clauses.append("(source_wallet = ? OR target_wallet = ?)")
        params.extend([wallet, wallet])
    if account_id is not None:
        clauses.append(
            "(source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?) "
            "OR target_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?))"
        )
        params.extend([uid, int(account_id), uid, int(account_id)])
    if tx_type and tx_type != "Semua":
        clauses.append("type = ?")
        params.append(tx_type)
    if category and category != "Semua":
        clauses.append("category = ?")
        params.append(category)
    if search_memo and search_memo.strip():
        q = f"%{search_memo.strip().lower()}%"
        clauses.append(
            "("
            "LOWER(COALESCE(memo, '')) LIKE ? "
            "OR LOWER(COALESCE(wallet_raw, '')) LIKE ? "
            "OR LOWER(COALESCE(source_wallet, '')) LIKE ? "
            "OR LOWER(COALESCE(target_wallet, '')) LIKE ? "
            "OR LOWER(COALESCE(category, '')) LIKE ? "
            "OR LOWER(COALESCE(subcategory, '')) LIKE ?"
            ")"
        )
        params.extend([q, q, q, q, q, q])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"""
        SELECT id, timestamp, type, category, COALESCE(subcategory, '') AS subcategory,
               amount, currency, memo, wallet_raw, source_wallet, target_wallet,
               source_file, fingerprint, created_at,
               EXISTS(
                   SELECT 1 FROM transaction_attachments a
                   WHERE a.transaction_id = transactions.id
               ) AS has_receipt
        FROM transactions
        {where_sql}
        ORDER BY timestamp DESC, id ASC
    """
    with get_connection(db_path) as conn:
        rows = conn.execute(sql, params).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        d["has_receipt"] = bool(d.get("has_receipt"))
        out.append(d)
    return out


def fetch_memo_suggestions(
    query: str = "",
    tx_type: str | None = None,
    account_id: int | None = None,
    limit: int = 4,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Return deduplicated recent memo suggestions with last-used category & wallet."""
    init_db(db_path)
    uid = get_current_user_id()
    q_clean = (query or "").strip()
    q_low = q_clean.lower()

    clauses: list[str] = [
        "user_id = ?",
        "memo IS NOT NULL",
        "TRIM(memo) != ''",
        "memo NOT LIKE 'Transfer Fee (%'",
    ]
    params: list[Any] = [uid]

    if tx_type in VALID_TYPES:
        clauses.append("type = ?")
        params.append(tx_type)
    if account_id is not None:
        clauses.append(
            "(source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?) "
            "OR target_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?))"
        )
        params.extend([uid, int(account_id), uid, int(account_id)])
    if q_clean:
        clauses.append("LOWER(memo) LIKE ?")
        params.append(f"%{q_low}%")

    sql = f"""
        SELECT memo, type, category, COALESCE(subcategory, '') AS subcategory,
               wallet_raw, source_wallet, target_wallet, amount
        FROM transactions
        WHERE {' AND '.join(clauses)}
        ORDER BY timestamp DESC, id DESC
        LIMIT 150
    """
    with get_connection(db_path) as conn:
        rows = conn.execute(sql, params).fetchall()

    dedup: dict[tuple[str, str], dict[str, Any]] = {}
    order_keys: list[tuple[str, str]] = []
    for r in rows:
        memo_str = str(r["memo"] or "").strip()
        if not memo_str:
            continue
        t_str = str(r["type"] or "Expense")
        key = (memo_str.lower(), t_str)
        if key not in dedup:
            order_keys.append(key)
            dedup[key] = {
                "memo": memo_str,
                "type": t_str,
                "category": str(r["category"] or ""),
                "subcategory": str(r["subcategory"] or ""),
                "wallet_raw": str(r["wallet_raw"] or ""),
                "source_wallet": str(r["source_wallet"] or ""),
                "target_wallet": str(r["target_wallet"] or ""),
                "last_amount": abs(float(r["amount"] or 0.0)),
                "use_count": 1,
            }
        else:
            dedup[key]["use_count"] += 1

    items = [dedup[k] for k in order_keys]
    if q_low:
        items.sort(
            key=lambda it: (
                0 if it["memo"].lower().startswith(q_low) else 1,
                -int(it["use_count"]),
            )
        )
    else:
        items.sort(key=lambda it: -int(it["use_count"]))
    cap = max(1, min(10, int(limit)))
    return items[:cap]


def update_transaction(
    tx_id: int,
    fields: dict[str, Any],
    db_path: Path | str | None = None,
) -> bool:
    """Update a transaction row and recompute normalized wallet split and fingerprint."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        existing = conn.execute(
            "SELECT * FROM transactions WHERE id = ? AND user_id = ?", (tx_id, uid)
        ).fetchone()
        if existing is None:
            return False

        merged = dict(existing)
        merged.update(fields)

        tx_type = str(merged["type"]).strip()
        timestamp_iso = str(merged["timestamp"]).strip()
        category = str(merged.get("category") or "Others").strip() or "Others"
        wallet_norm, src_wallet, dst_wallet = parse_wallet_field(
            tx_type, str(merged["wallet_raw"])
        )
        amount_norm = normalize_amount(tx_type, float(merged["amount"]))
        currency = str(merged.get("currency") or "IDR").strip() or "IDR"
        memo = "" if merged.get("memo") is None else str(merged["memo"])
        fp = compute_fingerprint(timestamp_iso, amount_norm, wallet_norm, memo)

        _ensure_wallets_exist(conn, {w for w in (src_wallet, dst_wallet) if w})
        subcat = str(merged.get("subcategory") or "").strip()
        conn.execute(
            """
            UPDATE transactions
            SET timestamp = ?, type = ?, category = ?, subcategory = ?, amount = ?, currency = ?,
                memo = ?, wallet_raw = ?, source_wallet = ?, target_wallet = ?, fingerprint = ?
            WHERE id = ?
            """,
            (
                timestamp_iso,
                tx_type,
                category,
                subcat,
                amount_norm,
                currency,
                memo,
                wallet_norm,
                src_wallet,
                dst_wallet,
                fp,
                tx_id,
            ),
        )
        linked = conn.execute(
            "SELECT id, debt_id FROM debt_payments WHERE transaction_id = ?", (tx_id,)
        ).fetchall()
        if linked:
            new_abs = abs(round_money(amount_norm))
            conn.execute(
                "UPDATE debt_payments SET amount = ?, wallet = ? WHERE transaction_id = ?",
                (new_abs, src_wallet, tx_id),
            )
            for did in {int(r["debt_id"]) for r in linked}:
                _recalc_debt_in_conn(conn, did)
        sf = str(existing["source_file"] or "")
        if sf.startswith("recurring_bill:"):
            try:
                rb_id = int(sf.split(":", 1)[1])
                _sync_recurring_from_latest_tx_in_conn(conn, rb_id, uid)
            except (ValueError, IndexError):
                pass
        return True


def _recalc_debt_in_conn(conn: sqlite3.Connection, debt_id: int) -> None:
    """Recalculate debt remaining_amount and status accurately from debt_payments using Decimal."""
    debt = conn.execute(
        "SELECT principal_amount FROM debts WHERE id = ?", (debt_id,)
    ).fetchone()
    if debt is None:
        return
    principal = to_decimal(debt["principal_amount"])
    pay_rows = conn.execute(
        "SELECT amount FROM debt_payments WHERE debt_id = ?", (debt_id,)
    ).fetchall()
    total_paid = sum((to_decimal(r["amount"]) for r in pay_rows), Decimal("0"))
    rem = principal - total_paid
    if rem <= Decimal("0.005"):
        new_rem = 0.0
        new_status = "PAID"
    elif total_paid > Decimal("0"):
        new_rem = round_money(rem)
        new_status = "PARTIAL"
    else:
        new_rem = round_money(principal)
        new_status = "ACTIVE"
    conn.execute(
        "UPDATE debts SET remaining_amount = ?, status = ? WHERE id = ?",
        (new_rem, new_status, debt_id),
    )


def _sync_recurring_from_latest_tx_in_conn(
    conn: sqlite3.Connection, bill_id: int, uid: int
) -> None:
    """Sync recurring bill amount/category/subcategory/wallet strictly from its latest transaction."""
    latest = conn.execute(
        """
        SELECT amount, category, COALESCE(subcategory, '') AS subcategory, source_wallet
        FROM transactions
        WHERE user_id = ? AND source_file = ?
        ORDER BY timestamp DESC, id DESC
        LIMIT 1
        """,
        (uid, f"recurring_bill:{bill_id}"),
    ).fetchone()
    if latest is None:
        return
    latest_amt = abs(round_money(latest["amount"]))
    if latest_amt <= 0:
        return
    conn.execute(
        """
        UPDATE recurring_bills
        SET amount = ?, category = ?, subcategory = ?, wallet = ?
        WHERE id = ? AND user_id = ?
        """,
        (
            latest_amt,
            str(latest["category"]),
            str(latest["subcategory"] or ""),
            str(latest["source_wallet"]),
            bill_id,
            uid,
        ),
    )


def _rollback_recurring_due_date_in_conn(
    conn: sqlite3.Connection, bill_id: int, uid: int
) -> None:
    """Roll back recurring_bills.next_due_date by 1 cycle when its payment transaction is deleted."""
    import calendar
    from datetime import date, timedelta

    row = conn.execute(
        "SELECT frequency, due_day, next_due_date FROM recurring_bills WHERE id = ? AND user_id = ?",
        (bill_id, uid),
    ).fetchone()
    if row is None:
        return
    try:
        curr_due = date.fromisoformat(str(row["next_due_date"])[:10])
    except ValueError:
        return
    freq = str(row["frequency"] or "MONTHLY").upper()
    due_day = int(row["due_day"] or curr_due.day)
    if freq == "DAILY":
        prev_due = curr_due - timedelta(days=1)
    elif freq == "WEEKLY":
        prev_due = curr_due - timedelta(days=7)
    elif freq == "MONTHLY":
        year = curr_due.year - (1 if curr_due.month == 1 else 0)
        month = 12 if curr_due.month == 1 else curr_due.month - 1
        max_day = calendar.monthrange(year, month)[1]
        prev_due = date(year, month, min(max(1, due_day), max_day))
    elif freq == "YEARLY":
        year = curr_due.year - 1
        max_day = calendar.monthrange(year, curr_due.month)[1]
        prev_due = date(year, curr_due.month, min(max(1, due_day), max_day))
    else:
        return
    conn.execute(
        "UPDATE recurring_bills SET next_due_date = ? WHERE id = ? AND user_id = ?",
        (prev_due.isoformat(), bill_id, uid),
    )


def delete_transaction(tx_id: int, db_path: Path | str | None = None) -> bool:
    """Delete a transaction by ID and safely unlink/recalc any linked debt_payments or recurring bill."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        tx_row = conn.execute(
            "SELECT source_file FROM transactions WHERE id = ? AND user_id = ?",
            (tx_id, uid),
        ).fetchone()
        linked = conn.execute(
            "SELECT id, debt_id FROM debt_payments WHERE transaction_id = ? AND user_id = ?",
            (tx_id, uid),
        ).fetchall()
        cur = conn.execute(
            "DELETE FROM transactions WHERE id = ? AND user_id = ?", (tx_id, uid)
        )
        if cur.rowcount > 0:
            conn.execute(
                "DELETE FROM transaction_attachments WHERE transaction_id = ?", (tx_id,)
            )
            sf = str(tx_row["source_file"] or "") if tx_row else ""
            if sf.startswith("recurring_bill:"):
                try:
                    rb_id = int(sf.split(":", 1)[1])
                    _rollback_recurring_due_date_in_conn(conn, rb_id, uid)
                    _sync_recurring_from_latest_tx_in_conn(conn, rb_id, uid)
                except (ValueError, IndexError):
                    pass
        if cur.rowcount > 0 and linked:
            affected_debts = {int(r["debt_id"]) for r in linked}
            conn.execute(
                "UPDATE debt_payments SET transaction_id = NULL WHERE transaction_id = ?",
                (tx_id,),
            )
            for did in affected_debts:
                _recalc_debt_in_conn(conn, did)
        return cur.rowcount > 0


def bulk_mutate_transactions(
    tx_ids: list[int],
    action: str,
    *,
    category: str | None = None,
    subcategory: str | None = None,
    wallet_raw: str | None = None,
    db_path: Path | str | None = None,
) -> dict[str, int]:
    """Perform user-scoped bulk delete, category change, or wallet change on transactions."""
    init_db(db_path)
    seen: set[int] = set()
    clean_ids: list[int] = []
    for raw_id in tx_ids:
        try:
            tid = int(raw_id)
        except (TypeError, ValueError):
            continue
        if tid > 0 and tid not in seen:
            seen.add(tid)
            clean_ids.append(tid)

    act = (action or "").strip().lower()
    uid = get_current_user_id()
    affected = 0
    skipped = 0

    if act == "delete":
        for tid in clean_ids:
            if delete_transaction(tid, db_path=db_path):
                affected += 1
            else:
                skipped += 1
        return {"affected": affected, "skipped": skipped}

    if act == "set_category":
        raw_cat = str(category or "").strip()
        if not raw_cat:
            raise ValueError("Kategori wajib dipilih.")
        clean_cat = resolve_known_category(raw_cat, db_path=db_path)
        clean_sub = str(subcategory or "").strip()
        for tid in clean_ids:
            with get_connection(db_path) as conn:
                row = conn.execute(
                    "SELECT type FROM transactions WHERE id = ? AND user_id = ?",
                    (tid, uid),
                ).fetchone()
            if row is None or str(row["type"]) == "Transfer":
                skipped += 1
                continue
            try:
                if update_transaction(
                    tid,
                    {"category": clean_cat, "subcategory": clean_sub},
                    db_path=db_path,
                ):
                    affected += 1
                else:
                    skipped += 1
            except (sqlite3.IntegrityError, ValueError):
                skipped += 1
        return {"affected": affected, "skipped": skipped}

    if act == "set_wallet":
        clean_w = str(wallet_raw or "").strip()
        if not clean_w:
            raise ValueError("Dompet wajib dipilih.")
        for tid in clean_ids:
            with get_connection(db_path) as conn:
                row = conn.execute(
                    "SELECT type FROM transactions WHERE id = ? AND user_id = ?",
                    (tid, uid),
                ).fetchone()
            if row is None or str(row["type"]) == "Transfer":
                skipped += 1
                continue
            try:
                if update_transaction(tid, {"wallet_raw": clean_w}, db_path=db_path):
                    affected += 1
                else:
                    skipped += 1
            except (sqlite3.IntegrityError, ValueError):
                skipped += 1
        return {"affected": affected, "skipped": skipped}

    raise ValueError("Aksi bulk tidak valid.")


def fetch_wallets(
    active_only: bool = False,
    include_archived: bool = True,
    account_id: int | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Return configured wallets ordered by sort_order then id."""
    init_db(db_path)
    uid = get_current_user_id()
    clauses: list[str] = ["user_id = ?"]
    params: list[Any] = [uid]
    if active_only:
        clauses.append("is_active = 1 AND COALESCE(is_archived, 0) = 0")
    elif not include_archived:
        clauses.append("COALESCE(is_archived, 0) = 0")
    if account_id is not None:
        clauses.append("COALESCE(account_id, 1) = ?")
        params.append(int(account_id))
    where_sql = f" WHERE {' AND '.join(clauses)}"
    sql = (
        "SELECT id, name, initial_balance, is_active, "
        "COALESCE(color, '#0F766E') AS color, COALESCE(icon, 'wallet') AS icon, "
        "COALESCE(account_id, 1) AS account_id, "
        "COALESCE(exclude_from_balance, 0) AS exclude_from_balance, "
        "COALESCE(is_archived, 0) AS is_archived, "
        "COALESCE(sort_order, 0) AS sort_order "
        f"FROM wallets{where_sql} ORDER BY COALESCE(sort_order, 0) ASC, id ASC"
    )
    with get_connection(db_path) as conn:
        return [
            {
                **dict(r),
                "is_active": bool(r["is_active"]),
                "exclude_from_balance": bool(r["exclude_from_balance"]),
                "is_archived": bool(r["is_archived"]),
                "account_id": int(r["account_id"] or 1),
                "sort_order": int(r["sort_order"] or 0),
            }
            for r in conn.execute(sql, params).fetchall()
        ]


def upsert_wallet(
    name: str,
    initial_balance: float = 0.0,
    is_active: bool = True,
    color: str | None = None,
    icon: str | None = None,
    account_id: int | None = None,
    exclude_from_balance: bool | None = None,
    is_archived: bool | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> None:
    """Create or update a wallet with optional color, icon, account, archive, exclude & order."""
    init_db(db_path)
    uid = get_current_user_id()
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("Wallet name cannot be empty.")
    _validate_max_len(clean_name, MAX_NAME_LENGTH, "Nama dompet")
    def_c, def_i = default_wallet_style(clean_name)
    res_color = normalize_wallet_color(color, fallback=def_c)
    res_icon = normalize_wallet_icon(icon, fallback=def_i)

    with get_connection(db_path) as conn:
        existing = conn.execute(
            """
            SELECT id, color, icon, COALESCE(account_id, 1) AS account_id,
                   COALESCE(exclude_from_balance, 0) AS exclude_from_balance,
                   COALESCE(is_archived, 0) AS is_archived,
                   COALESCE(sort_order, 0) AS sort_order
            FROM wallets WHERE user_id = ? AND name = ?
            """,
            (uid, clean_name),
        ).fetchone()
        if existing is None:
            acc_default_row = conn.execute(
                "SELECT id FROM accounts WHERE user_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1",
                (uid,),
            ).fetchone()
            fallback_acc = int(acc_default_row["id"]) if acc_default_row else 1
            max_order = int(
                conn.execute(
                    "SELECT COALESCE(MAX(sort_order), -1) FROM wallets WHERE user_id = ?",
                    (uid,),
                ).fetchone()[0]
            )
            conn.execute(
                """
                INSERT INTO wallets (
                    user_id, name, initial_balance, is_active, color, icon,
                    account_id, exclude_from_balance, is_archived, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    uid,
                    clean_name,
                    float(initial_balance),
                    int(bool(is_active)),
                    res_color,
                    res_icon,
                    int(account_id) if account_id is not None else fallback_acc,
                    int(bool(exclude_from_balance)) if exclude_from_balance is not None else 0,
                    int(bool(is_archived)) if is_archived is not None else 0,
                    int(sort_order) if sort_order is not None else max_order + 1,
                ),
            )
        else:
            keep_color = (
                res_color
                if color is not None and str(color).strip()
                else (existing["color"] or def_c)
            )
            keep_icon = (
                res_icon
                if icon is not None and str(icon).strip()
                else (existing["icon"] or def_i)
            )
            keep_acc = int(account_id) if account_id is not None else int(existing["account_id"] or 1)
            keep_exc = (
                int(bool(exclude_from_balance))
                if exclude_from_balance is not None
                else int(existing["exclude_from_balance"] or 0)
            )
            keep_arch = (
                int(bool(is_archived))
                if is_archived is not None
                else int(existing["is_archived"] or 0)
            )
            keep_order = int(sort_order) if sort_order is not None else int(existing["sort_order"] or 0)
            conn.execute(
                """
                UPDATE wallets
                SET initial_balance = ?, is_active = ?, color = ?, icon = ?,
                    account_id = ?, exclude_from_balance = ?, is_archived = ?, sort_order = ?
                WHERE id = ?
                """,
                (
                    float(initial_balance),
                    int(bool(is_active)),
                    keep_color,
                    keep_icon,
                    keep_acc,
                    keep_exc,
                    keep_arch,
                    keep_order,
                    existing["id"],
                ),
            )


def update_wallet(
    wallet_id: int,
    initial_balance: float,
    is_active: bool,
    color: str | None = None,
    icon: str | None = None,
    account_id: int | None = None,
    exclude_from_balance: bool | None = None,
    is_archived: bool | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> None:
    """Update wallet initial balance, active flag, style, account, archive, exclude & order."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        existing = conn.execute(
            """
            SELECT color, icon, COALESCE(account_id, 1) AS account_id,
                   COALESCE(exclude_from_balance, 0) AS exclude_from_balance,
                   COALESCE(is_archived, 0) AS is_archived,
                   COALESCE(sort_order, 0) AS sort_order
            FROM wallets WHERE id = ? AND user_id = ?
            """,
            (wallet_id, uid),
        ).fetchone()
        if existing is None:
            return
        new_color = (
            normalize_wallet_color(color, fallback=existing["color"] or "#0F766E")
            if color is not None
            else (existing["color"] or "#0F766E")
        )
        new_icon = (
            normalize_wallet_icon(icon, fallback=existing["icon"] or "wallet")
            if icon is not None
            else (existing["icon"] or "wallet")
        )
        new_acc = int(account_id) if account_id is not None else int(existing["account_id"] or 1)
        new_exc = (
            int(bool(exclude_from_balance))
            if exclude_from_balance is not None
            else int(existing["exclude_from_balance"] or 0)
        )
        new_arch = (
            int(bool(is_archived))
            if is_archived is not None
            else int(existing["is_archived"] or 0)
        )
        new_order = int(sort_order) if sort_order is not None else int(existing["sort_order"] or 0)
        conn.execute(
            """
            UPDATE wallets
            SET initial_balance = ?, is_active = ?, color = ?, icon = ?,
                account_id = ?, exclude_from_balance = ?, is_archived = ?, sort_order = ?
            WHERE id = ?
            """,
            (
                float(initial_balance),
                int(bool(is_active)),
                new_color,
                new_icon,
                new_acc,
                new_exc,
                new_arch,
                new_order,
                wallet_id,
            ),
        )


def reorder_wallets(ordered_ids: list[int], db_path: Path | str | None = None) -> None:
    """Persist wallet display order, placing unlisted wallets after ordered_ids."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        ordered_int = [int(wid) for wid in ordered_ids]
        ordered_set = set(ordered_int)
        all_ids = [
            int(r[0])
            for r in conn.execute(
                "SELECT id FROM wallets WHERE user_id = ? ORDER BY COALESCE(sort_order, 0) ASC, id ASC",
                (uid,),
            ).fetchall()
        ]
        full_order = ordered_int + [wid for wid in all_ids if wid not in ordered_set]
        for idx, wid in enumerate(full_order):
            conn.execute(
                "UPDATE wallets SET sort_order = ? WHERE id = ? AND user_id = ?",
                (idx, wid, uid),
            )


def fetch_category_rules(db_path: Path | str | None = None) -> list[dict[str, Any]]:
    """Fetch category rules ordered by priority descending."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    sql = "SELECT id, keyword, match_type, target_category, target_type, priority FROM category_rules WHERE user_id = ?"
    params: list[Any] = [uid]
    if acc_id is not None:
        sql += " AND COALESCE(account_id, 1) = ?"
        params.append(acc_id)
    sql += " ORDER BY priority DESC, id ASC"
    with get_connection(db_path) as conn:
        rows = conn.execute(sql, params).fetchall()
    return [dict(r) for r in rows]


def add_category_rule(
    keyword: str,
    target_category: str,
    match_type: str = "contains",
    target_type: str | None = None,
    priority: int = 10,
    db_path: Path | str | None = None,
) -> int:
    """Add a new local categorization rule."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    clean_kw = keyword.strip()
    clean_cat = target_category.strip()
    if not clean_kw or not clean_cat:
        raise ValueError("Keyword and target_category are required.")
    clean_tt = target_type.strip() if target_type and target_type.strip() else None
    with get_connection(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO category_rules (user_id, account_id, keyword, match_type, target_category, target_type, priority)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (uid, acc_id, clean_kw, match_type, clean_cat, clean_tt, int(priority)),
        )
        return int(cur.lastrowid)


def update_category_rule(
    rule_id: int,
    keyword: str,
    match_type: str,
    target_category: str,
    target_type: str | None,
    priority: int,
    db_path: Path | str | None = None,
) -> None:
    """Update an existing category rule."""
    init_db(db_path)
    uid = get_current_user_id()
    clean_tt = target_type.strip() if target_type and target_type.strip() else None
    with get_connection(db_path) as conn:
        conn.execute(
            """
            UPDATE category_rules
            SET keyword = ?, match_type = ?, target_category = ?, target_type = ?, priority = ?
            WHERE id = ? AND user_id = ?
            """,
            (keyword.strip(), match_type, target_category.strip(), clean_tt, int(priority), rule_id, uid),
        )


def delete_category_rule(rule_id: int, db_path: Path | str | None = None) -> None:
    """Delete a category rule by ID."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        conn.execute(
            "DELETE FROM category_rules WHERE id = ? AND user_id = ?", (rule_id, uid)
        )


def fetch_import_logs(
    limit: int = 50, db_path: Path | str | None = None
) -> list[dict[str, Any]]:
    """Fetch recent import log entries."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, filename, source_type, imported_count, skipped_count, created_at
            FROM import_logs
            WHERE user_id = ?
            ORDER BY id DESC
            LIMIT ?
            """,
            (uid, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def reset_transactions(db_path: Path | str | None = None) -> None:
    """Delete all transactions and import logs for current user while preserving wallets and rules."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        conn.execute("DELETE FROM transactions WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM import_logs WHERE user_id = ?", (uid,))


def fetch_known_categories(
    include_transfer: bool = False,
    db_path: Path | str | None = None,
) -> list[str]:
    """Return sorted distinct categories across transactions, rules, budgets, and bills (with 'Others' last)."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    found: set[str] = {"Others"}
    with get_connection(db_path) as conn:
        if acc_id is not None:
            queries_args = (
                (
                    "SELECT DISTINCT category AS cat FROM transactions WHERE user_id = ? AND TRIM(category) != '' "
                    "AND (source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?) "
                    "OR target_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?))",
                    (uid, uid, acc_id, uid, acc_id),
                ),
                (
                    "SELECT DISTINCT target_category AS cat FROM category_rules WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND TRIM(target_category) != ''",
                    (uid, acc_id),
                ),
                (
                    "SELECT DISTINCT category AS cat FROM category_budgets WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND TRIM(category) != ''",
                    (uid, acc_id),
                ),
                (
                    "SELECT DISTINCT category AS cat FROM recurring_bills WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND TRIM(category) != ''",
                    (uid, acc_id),
                ),
                (
                    "SELECT DISTINCT name AS cat FROM categories WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND TRIM(name) != ''",
                    (uid, acc_id),
                ),
            )
        else:
            queries_args = (
                ("SELECT DISTINCT category AS cat FROM transactions WHERE user_id = ? AND TRIM(category) != ''", (uid,)),
                ("SELECT DISTINCT target_category AS cat FROM category_rules WHERE user_id = ? AND TRIM(target_category) != ''", (uid,)),
                ("SELECT DISTINCT category AS cat FROM category_budgets WHERE user_id = ? AND TRIM(category) != ''", (uid,)),
                ("SELECT DISTINCT category AS cat FROM recurring_bills WHERE user_id = ? AND TRIM(category) != ''", (uid,)),
                ("SELECT DISTINCT name AS cat FROM categories WHERE user_id = ? AND TRIM(name) != ''", (uid,)),
            )
        for sql, args in queries_args:
            for row in conn.execute(sql, args).fetchall():
                val = str(row["cat"]).strip()
                if val:
                    found.add(val)

    if not include_transfer:
        found = {c for c in found if c.lower() != "transfer"}
    else:
        found.add("Transfer")

    non_others = sorted((c for c in found if c.lower() != "others"), key=str.casefold)
    return [*non_others, "Others"]


def resolve_known_category(
    category: str | None,
    tx_type: str = "Expense",
    db_path: Path | str | None = None,
) -> str:
    """Resolve a submitted category against existing known categories; fallback unlisted values to 'Others'."""
    if tx_type == "Transfer":
        return "Transfer"
    clean = (category or "").strip()
    if not clean or clean == "__UNLISTED__":
        return "Others"
    known = fetch_known_categories(include_transfer=False, db_path=db_path)
    lookup = {c.lower(): c for c in known}
    return lookup.get(clean.lower(), "Others")


def _default_category_type(name: str) -> str:
    low = (name or "").strip().lower()
    if any(k in low for k in ("savings interest", "bunga", "gaji", "salary", "bonus", "cash advance", "penjualan")):
        return "INCOME"
    return "EXPENSE"


def fetch_custom_categories(db_path: Path | str | None = None) -> list[dict[str, Any]]:
    """Return categories stored with custom metadata ordered by sort_order then name."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, name, COALESCE(color, '#0F766E') AS color,
                   COALESCE(icon, 'tag') AS icon,
                   COALESCE(type, 'EXPENSE') AS type,
                   COALESCE(sort_order, 0) AS sort_order,
                   created_at
            FROM categories
            WHERE user_id = ?
            ORDER BY COALESCE(sort_order, 0) ASC, LOWER(name) ASC
            """,
            (uid,),
        ).fetchall()
    return [dict(r) for r in rows]


def upsert_category(
    name: str,
    color: str | None = None,
    icon: str | None = None,
    cat_type: str | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Register or update a category (with optional color, icon, type & sort_order)."""
    init_db(db_path)
    clean_name = (name or "").strip()
    if not clean_name or clean_name == "__UNLISTED__":
        raise ValueError("Nama kategori tidak boleh kosong.")
    _validate_max_len(clean_name, MAX_NAME_LENGTH, "Nama kategori")
    if clean_name.lower() == "transfer":
        raise ValueError("Kategori 'Transfer' dikelola otomatis oleh sistem.")

    known = fetch_known_categories(include_transfer=False, db_path=db_path)
    lookup = {c.lower(): c for c in known}
    canonical = lookup.get(clean_name.lower(), clean_name)

    def_c, def_i = default_category_style(canonical)
    def_t = _default_category_type(canonical)
    res_color = normalize_wallet_color(color, fallback=def_c)
    res_icon = normalize_category_icon(icon, fallback=def_i)
    res_type: str | None = None
    if cat_type is not None and str(cat_type).strip():
        ct = str(cat_type).strip().upper()
        if ct not in ("EXPENSE", "INCOME"):
            raise ValueError("Tipe kategori harus 'EXPENSE' atau 'INCOME'.")
        res_type = ct

    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    with get_connection(db_path) as conn:
        existing = conn.execute(
            """
            SELECT id, color, icon, COALESCE(type, 'EXPENSE') AS type,
                   COALESCE(sort_order, 0) AS sort_order
            FROM categories WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND LOWER(name) = LOWER(?)
            """,
            (uid, acc_id, canonical),
        ).fetchone()
        if existing is None:
            final_type = res_type or def_t
            final_order = int(sort_order) if sort_order is not None else 0
            conn.execute(
                "INSERT INTO categories (user_id, account_id, name, color, icon, type, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (uid, acc_id, canonical, res_color, res_icon, final_type, final_order),
            )
            final_color, final_icon = res_color, res_icon
        else:
            final_color = (
                res_color
                if color is not None and str(color).strip()
                else (existing["color"] or def_c)
            )
            final_icon = (
                res_icon
                if icon is not None and str(icon).strip()
                else (existing["icon"] or def_i)
            )
            final_type = res_type or (str(existing["type"] or def_t).upper())
            final_order = (
                int(sort_order)
                if sort_order is not None
                else int(existing["sort_order"] or 0)
            )
            conn.execute(
                "UPDATE categories SET color = ?, icon = ?, type = ?, sort_order = ? WHERE id = ?",
                (final_color, final_icon, final_type, final_order, existing["id"]),
            )
    return {
        "name": canonical,
        "color": final_color,
        "icon": final_icon,
        "type": final_type,
        "sort_order": final_order,
    }


def update_category_style(
    name: str,
    color: str | None = None,
    icon: str | None = None,
    cat_type: str | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Update color, icon, type, and/or sort_order for any non-Transfer category."""
    return upsert_category(
        name, color=color, icon=icon, cat_type=cat_type, sort_order=sort_order, db_path=db_path
    )


def reorder_categories(ordered_names: list[str], db_path: Path | str | None = None) -> None:
    """Persist display sort_order for categories by name."""
    init_db(db_path)
    for idx, raw_name in enumerate(ordered_names):
        name = (raw_name or "").strip()
        if not name or name.lower() == "transfer":
            continue
        upsert_category(name, sort_order=idx, db_path=db_path)


def fetch_subcategories(
    category_name: str | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Fetch subcategories optionally filtered by parent category_name."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    clauses = ["user_id = ?"]
    params: list[Any] = [uid]
    if acc_id is not None:
        clauses.append("COALESCE(account_id, 1) = ?")
        params.append(acc_id)
    if category_name and category_name.strip():
        clauses.append("LOWER(category_name) = LOWER(?)")
        params.append(category_name.strip())
    where_sql = " AND ".join(clauses)
    with get_connection(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT id, category_id, category_name, name, COALESCE(sort_order, 0) AS sort_order
            FROM subcategories
            WHERE {where_sql}
            ORDER BY LOWER(category_name) ASC, COALESCE(sort_order, 0) ASC, id ASC
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


def create_subcategory(
    category_name: str,
    name: str,
    sort_order: int = 0,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Create a subcategory under a parent category."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id() or 1
    clean_cat = (category_name or "").strip()
    clean_sub = (name or "").strip()
    if not clean_cat or not clean_sub:
        raise ValueError("Nama kategori dan subkategori wajib diisi.")
    _validate_max_len(clean_sub, MAX_NAME_LENGTH, "Nama subkategori")
    with get_connection(db_path) as conn:
        cat_row = conn.execute(
            "SELECT id, name FROM categories WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND LOWER(name) = LOWER(?)",
            (uid, acc_id, clean_cat),
        ).fetchone()
        cat_id = int(cat_row["id"]) if cat_row is not None else None
        canonical_cat = str(cat_row["name"]) if cat_row is not None else clean_cat
        conn.execute(
            """
            INSERT INTO subcategories (user_id, account_id, category_id, category_name, name, sort_order)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, account_id, category_name, name) DO UPDATE SET sort_order = excluded.sort_order
            """,
            (uid, acc_id, cat_id, canonical_cat, clean_sub, int(sort_order)),
        )
        row = conn.execute(
            """
            SELECT id, category_id, category_name, name, COALESCE(sort_order, 0) AS sort_order
            FROM subcategories
            WHERE user_id = ? AND COALESCE(account_id, 1) = ? AND category_name = ? AND name = ?
            """,
            (uid, acc_id, canonical_cat, clean_sub),
        ).fetchone()
    return dict(row)


def update_subcategory(
    sub_id: int,
    name: str | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any] | None:
    """Update name or sort_order of an existing subcategory."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        existing = conn.execute(
            "SELECT * FROM subcategories WHERE id = ? AND user_id = ?", (sub_id, uid)
        ).fetchone()
        if existing is None:
            return None
        new_name = name.strip() if name is not None and name.strip() else str(existing["name"])
        new_order = int(sort_order) if sort_order is not None else int(existing["sort_order"] or 0)
        conn.execute(
            "UPDATE subcategories SET name = ?, sort_order = ? WHERE id = ? AND user_id = ?",
            (new_name, new_order, sub_id, uid),
        )
        row = conn.execute(
            "SELECT id, category_id, category_name, name, COALESCE(sort_order, 0) AS sort_order FROM subcategories WHERE id = ?",
            (sub_id,),
        ).fetchone()
    return dict(row)


def delete_subcategory(sub_id: int, db_path: Path | str | None = None) -> bool:
    """Delete a subcategory by ID."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM subcategories WHERE id = ? AND user_id = ?", (sub_id, uid)
        )
        return cur.rowcount > 0


def fetch_category_styles(db_path: Path | str | None = None) -> dict[str, dict[str, str]]:
    """Return {category_name: {'color': hex, 'icon': icon_id}} for all known categories."""
    init_db(db_path)
    uid = get_current_user_id()
    known = fetch_known_categories(include_transfer=False, db_path=db_path)
    overrides: dict[str, tuple[str, str]] = {}
    with get_connection(db_path) as conn:
        for row in conn.execute(
            "SELECT name, COALESCE(color, '') AS color, COALESCE(icon, '') AS icon FROM categories WHERE user_id = ?",
            (uid,),
        ).fetchall():
            overrides[str(row["name"]).strip().lower()] = (
                str(row["color"]).strip(),
                str(row["icon"]).strip(),
            )

    styles: dict[str, dict[str, str]] = {}
    for cat in known:
        def_c, def_i = default_category_style(cat)
        ov_c, ov_i = overrides.get(cat.lower(), ("", ""))
        styles[cat] = {
            "color": ov_c or def_c,
            "icon": ov_i or def_i,
        }
    return styles


def fetch_categories_with_stats(
    start_dt: str | None = None,
    end_dt: str | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Return all known categories enriched with color, icon, transaction totals, and rule counts."""
    init_db(db_path)
    uid = get_current_user_id()
    acc_id = get_current_account_id()
    known = fetch_known_categories(include_transfer=False, db_path=db_path)
    styles = fetch_category_styles(db_path=db_path)

    tx_clauses = ["user_id = ?", "type IN ('Expense', 'Income')"]
    tx_params: list[Any] = [uid]
    if acc_id is not None:
        tx_clauses.append(
            "(source_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?) "
            "OR target_wallet IN (SELECT name FROM wallets WHERE user_id = ? AND COALESCE(account_id, 1) = ?))"
        )
        tx_params.extend([uid, acc_id, uid, acc_id])
    if start_dt:
        tx_clauses.append("timestamp >= ?")
        params_add = start_dt
        tx_params.append(params_add)
    if end_dt:
        tx_clauses.append("timestamp <= ?")
        tx_params.append(end_dt)

    tx_where = " AND ".join(tx_clauses)
    stats_by_cat: dict[str, dict[str, Any]] = {}
    rule_counts: dict[str, int] = {}
    meta_by_cat: dict[str, dict[str, Any]] = {}
    subs_by_cat: dict[str, list[dict[str, Any]]] = {}

    with get_connection(db_path) as conn:
        cat_sql = "SELECT name, COALESCE(type, '') AS type, COALESCE(sort_order, 0) AS sort_order FROM categories WHERE user_id = ?"
        cat_args: list[Any] = [uid]
        if acc_id is not None:
            cat_sql += " AND COALESCE(account_id, 1) = ?"
            cat_args.append(acc_id)
        for r in conn.execute(cat_sql, cat_args).fetchall():
            meta_by_cat[str(r["name"]).strip().lower()] = {
                "type": str(r["type"]).strip().upper(),
                "sort_order": int(r["sort_order"] or 0),
            }

        sub_sql = "SELECT id, category_id, category_name, name, COALESCE(sort_order, 0) AS sort_order FROM subcategories WHERE user_id = ?"
        sub_args: list[Any] = [uid]
        if acc_id is not None:
            sub_sql += " AND COALESCE(account_id, 1) = ?"
            sub_args.append(acc_id)
        sub_sql += " ORDER BY COALESCE(sort_order, 0) ASC, id ASC"
        for r in conn.execute(sub_sql, sub_args).fetchall():
            ck = str(r["category_name"]).strip().lower()
            subs_by_cat.setdefault(ck, []).append(dict(r))

        tx_rows = conn.execute(
            f"""
            SELECT
                LOWER(TRIM(category)) AS cat_key,
                COUNT(*) AS tx_count,
                SUM(CASE WHEN type = 'Expense' THEN 1 ELSE 0 END) AS expense_count,
                SUM(CASE WHEN type = 'Income' THEN 1 ELSE 0 END) AS income_count,
                COALESCE(SUM(CASE WHEN type = 'Expense' THEN ABS(amount) ELSE 0.0 END), 0.0) AS total_expense,
                COALESCE(SUM(CASE WHEN type = 'Income' THEN ABS(amount) ELSE 0.0 END), 0.0) AS total_income
            FROM transactions
            WHERE {tx_where}
            GROUP BY LOWER(TRIM(category))
            """,
            tx_params,
        ).fetchall()
        for r in tx_rows:
            stats_by_cat[str(r["cat_key"])] = dict(r)

        rule_sql = "SELECT LOWER(TRIM(target_category)) AS cat_key, COUNT(*) AS cnt FROM category_rules WHERE user_id = ?"
        rule_args: list[Any] = [uid]
        if acc_id is not None:
            rule_sql += " AND COALESCE(account_id, 1) = ?"
            rule_args.append(acc_id)
        rule_sql += " GROUP BY LOWER(TRIM(target_category))"
        rule_rows = conn.execute(rule_sql, rule_args).fetchall()
        for r in rule_rows:
            rule_counts[str(r["cat_key"])] = int(r["cnt"])

    if acc_id is not None and not meta_by_cat and not stats_by_cat and not rule_counts and not subs_by_cat:
        return []

    grand_total_expense = sum(float(v["total_expense"]) for v in stats_by_cat.values())
    items: list[dict[str, Any]] = []
    for cat in known:
        key = cat.lower()
        st = stats_by_cat.get(key, {})
        meta = meta_by_cat.get(key, {})
        total_exp = float(st.get("total_expense", 0.0))
        total_inc = float(st.get("total_income", 0.0))
        share = (
            round((total_exp / grand_total_expense) * 100.0, 1)
            if grand_total_expense > 0
            else 0.0
        )
        style = styles.get(cat, {"color": "#0F766E", "icon": "tag"})
        inferred_type = meta.get("type") or _default_category_type(cat)
        items.append(
            {
                "name": cat,
                "color": style["color"],
                "icon": style["icon"],
                "type": inferred_type,
                "sort_order": int(meta.get("sort_order", 0)),
                "subcategories": subs_by_cat.get(key, []),
                "tx_count": int(st.get("tx_count", 0)),
                "expense_count": int(st.get("expense_count", 0)),
                "income_count": int(st.get("income_count", 0)),
                "total_expense": total_exp,
                "total_income": total_inc,
                "net_amount": total_inc - total_exp,
                "expense_share_pct": share,
                "rule_count": rule_counts.get(key, 0),
                "is_deletable": key != "others",
            }
        )
    items.sort(key=lambda x: (x["sort_order"], x["name"].lower()))
    return items


def delete_category(name: str, db_path: Path | str | None = None) -> dict[str, Any]:
    """Delete a custom category and its matching rules while keeping historical transactions safe."""
    init_db(db_path)
    uid = get_current_user_id()
    clean = (name or "").strip()
    if not clean or clean.lower() in ("others", "transfer"):
        raise ValueError("Kategori bawaan 'Others' dan 'Transfer' tidak dapat dihapus.")

    with get_connection(db_path) as conn:
        conn.execute(
            "DELETE FROM categories WHERE user_id = ? AND LOWER(name) = LOWER(?)",
            (uid, clean),
        )
        conn.execute(
            "DELETE FROM category_rules WHERE user_id = ? AND LOWER(target_category) = LOWER(?)",
            (uid, clean),
        )
        tx_cnt = int(
            conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE user_id = ? AND LOWER(category) = LOWER(?)",
                (uid, clean),
            ).fetchone()[0]
        )
    return {"deleted": True, "in_use_transactions": tx_cnt}


def delete_wallet(wallet_id: int, db_path: Path | str | None = None) -> bool:
    """Delete an unused wallet; refuse deletion if transactions reference it."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT id, name FROM wallets WHERE id = ? AND user_id = ?", (wallet_id, uid)
        ).fetchone()
        if row is None:
            return False
        wallet_name = str(row["name"])
        tx_cnt = int(
            conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE user_id = ? AND (source_wallet = ? OR target_wallet = ?)",
                (uid, wallet_name, wallet_name),
            ).fetchone()[0]
        )
        if tx_cnt > 0:
            raise ValueError(
                f"Dompet '{wallet_name}' sudah memiliki {tx_cnt} transaksi. "
                "Nonaktifkan saja agar riwayat saldo tetap akurat."
            )
        conn.execute("DELETE FROM wallets WHERE id = ? AND user_id = ?", (wallet_id, uid))
    return True


def get_app_setting(
    key: str, default: str = "", db_path: Path | str | None = None
) -> str:
    """Read a key-value setting from SQLite app_settings table."""
    init_db(db_path)
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = ?", (key,)
        ).fetchone()
    return str(row["value"]) if row is not None else default


def set_app_setting(
    key: str, value: str, db_path: Path | str | None = None
) -> None:
    """Upsert a key-value setting into SQLite app_settings table."""
    init_db(db_path)
    with get_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = CURRENT_TIMESTAMP
            """,
            (key, value),
        )


def delete_app_setting(key: str, db_path: Path | str | None = None) -> None:
    """Delete a key from SQLite app_settings table."""
    init_db(db_path)
    with get_connection(db_path) as conn:
        conn.execute("DELETE FROM app_settings WHERE key = ?", (key,))


def _scoped_pref_key(key: str, uid: int | None = None) -> str:
    active_uid = get_current_user_id() if uid is None else int(uid)
    if active_uid <= 1 or key in _SENSITIVE_SETTING_KEYS:
        return key
    return f"u{active_uid}:{key}"


def _scoped_user_setting_key(key: str, uid: int | None = None) -> str:
    """Scope any per-user app_settings key (including non-preference data like tx_templates)."""
    active_uid = get_current_user_id() if uid is None else int(uid)
    return key if active_uid <= 1 else f"u{active_uid}:{key}"


def list_transaction_templates(db_path: Path | str | None = None) -> list[dict[str, Any]]:
    """Return saved reusable transaction templates for the active user."""
    import json

    raw = get_app_setting(_scoped_user_setting_key("tx_templates"), "[]", db_path=db_path).strip()
    if not raw:
        return []
    try:
        items = json.loads(raw)
        return items if isinstance(items, list) else []
    except Exception:
        return []


def create_transaction_template(
    *,
    name: str,
    tx_type: str,
    category: str = "",
    subcategory: str = "",
    amount: float = 0.0,
    memo: str = "",
    wallet_raw: str = "",
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Save a reusable transaction template for the active user."""
    import json
    import secrets

    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Nama template tidak boleh kosong.")
    _validate_max_len(clean_name, MAX_NAME_LENGTH, "Nama template")
    _validate_max_len((memo or "").strip(), MAX_MEMO_LENGTH, "Memo")
    items = list_transaction_templates(db_path=db_path)
    new_item: dict[str, Any] = {
        "id": secrets.token_hex(6),
        "name": clean_name,
        "type": tx_type if tx_type in VALID_TYPES else "Expense",
        "category": (category or "").strip(),
        "subcategory": (subcategory or "").strip(),
        "amount": round_money(abs(float(amount or 0.0))),
        "memo": (memo or "").strip(),
        "wallet_raw": (wallet_raw or "").strip(),
    }
    items.insert(0, new_item)
    set_app_setting(_scoped_user_setting_key("tx_templates"), json.dumps(items), db_path=db_path)
    return new_item


def delete_transaction_template(template_id: str, db_path: Path | str | None = None) -> bool:
    """Delete a saved transaction template for the active user."""
    import json

    items = list_transaction_templates(db_path=db_path)
    kept = [it for it in items if str(it.get("id")) != str(template_id)]
    if len(kept) == len(items):
        return False
    set_app_setting(_scoped_user_setting_key("tx_templates"), json.dumps(kept), db_path=db_path)
    return True


def get_preferences(db_path: Path | str | None = None) -> dict[str, Any]:
    """Return all user configuration preferences merged with defaults (excluding auth secrets)."""
    init_db(db_path)
    uid = get_current_user_id()
    raw: dict[str, str] = dict(DEFAULT_PREFERENCES)
    prefix = f"u{uid}:" if uid > 1 else ""
    with get_connection(db_path) as conn:
        for row in conn.execute("SELECT key, value FROM app_settings").fetchall():
            k = str(row["key"])
            if k in _SENSITIVE_SETTING_KEYS:
                continue
            if uid > 1:
                if not k.startswith(prefix):
                    continue
                k = k[len(prefix):]
            elif k.startswith("u") and ":" in k:
                continue
            raw[k] = str(row["value"])

    try:
        fdm = min(28, max(1, int(raw.get("first_day_of_month", "1"))))
    except ValueError:
        fdm = 1

    return {
        "carry_over": raw.get("carry_over", "0") == "1",
        "ignore_future_balance": raw.get("ignore_future_balance", "0") == "1",
        "first_day_of_week": raw.get("first_day_of_week", "Monday") if raw.get("first_day_of_week") in ("Monday", "Sunday") else "Monday",
        "first_day_of_month": fdm,
        "startup_screen": raw.get("startup_screen", "transaction"),
        "language": raw.get("language", "id") if raw.get("language") in ("id", "en") else "id",
        "smart_reminder": raw.get("smart_reminder", "1") == "1",
        "income_color": raw.get("income_color", "#059669"),
        "expense_color": raw.get("expense_color", "#DC2626"),
        "accent_color": raw.get("accent_color", "teal") if raw.get("accent_color") in ("teal", "blue", "indigo", "emerald", "violet", "rose", "amber") else "teal",
        "keyboard_zero_mode": raw.get("keyboard_zero_mode", "none") if raw.get("keyboard_zero_mode") in ("none", "000") else "none",
        "currency": raw.get("currency", "IDR") or "IDR",
        "currency_format": raw.get("currency_format", "Rp 1.000.000"),
    }


def update_preferences(
    updates: dict[str, Any], db_path: Path | str | None = None
) -> dict[str, Any]:
    """Persist user configuration preferences into app_settings (never touches auth keys)."""
    init_db(db_path)
    uid = get_current_user_id()
    bool_keys = {"carry_over", "ignore_future_balance", "smart_reminder"}
    allowed_keys = set(DEFAULT_PREFERENCES.keys())
    with get_connection(db_path) as conn:
        for k, v in updates.items():
            if k not in allowed_keys or k in _SENSITIVE_SETTING_KEYS:
                continue
            if k in bool_keys:
                val_str = "1" if bool(v) else "0"
            elif k == "first_day_of_month":
                val_str = str(min(28, max(1, int(v))))
            elif k in ("income_color", "expense_color"):
                val_str = normalize_wallet_color(str(v), fallback=DEFAULT_PREFERENCES[k])
            elif k == "accent_color":
                raw_acc = str(v).strip().lower()
                val_str = raw_acc if raw_acc in ("teal", "blue", "indigo", "emerald", "violet", "rose", "amber") else "teal"
            else:
                val_str = str(v).strip()
            scoped_k = _scoped_pref_key(k, uid)
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (scoped_k, val_str),
            )
    return get_preferences(db_path=db_path)


def fetch_accounts(db_path: Path | str | None = None) -> list[dict[str, Any]]:
    """List all accounts for current user ordered by sort_order then id."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, name, COALESCE(sort_order, 0) AS sort_order,
                   COALESCE(is_default, 0) AS is_default, created_at
            FROM accounts
            WHERE user_id = ?
            ORDER BY COALESCE(sort_order, 0) ASC, id ASC
            """,
            (uid,),
        ).fetchall()
    return [
        {
            "id": int(r["id"]),
            "name": str(r["name"]),
            "sort_order": int(r["sort_order"] or 0),
            "is_default": bool(r["is_default"]),
            "created_at": str(r["created_at"]),
        }
        for r in rows
    ]


MAX_ACCOUNTS_PER_USER = 4


def create_account(
    name: str,
    is_default: bool = False,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Create a new account for current user (capped at MAX_ACCOUNTS_PER_USER)."""
    init_db(db_path)
    uid = get_current_user_id()
    clean = (name or "").strip()
    if not clean:
        raise ValueError("Nama akun tidak boleh kosong.")
    _validate_max_len(clean, MAX_NAME_LENGTH, "Nama akun")
    with get_connection(db_path) as conn:
        current_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM accounts WHERE user_id = ?",
                (uid,),
            ).fetchone()[0]
        )
        if current_count >= MAX_ACCOUNTS_PER_USER:
            raise ValueError(
                f"Maksimal {MAX_ACCOUNTS_PER_USER} akun per pengguna (1 utama + {MAX_ACCOUNTS_PER_USER - 1} tambahan)."
            )
        max_order = int(
            conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) FROM accounts WHERE user_id = ?",
                (uid,),
            ).fetchone()[0]
        )
        if is_default:
            conn.execute("UPDATE accounts SET is_default = 0 WHERE user_id = ?", (uid,))
        cur = conn.execute(
            "INSERT INTO accounts (user_id, name, sort_order, is_default) VALUES (?, ?, ?, ?)",
            (uid, clean, max_order + 1, int(bool(is_default))),
        )
        row = conn.execute(
            "SELECT id, name, sort_order, is_default, created_at FROM accounts WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
    return {
        "id": int(row["id"]),
        "name": str(row["name"]),
        "sort_order": int(row["sort_order"] or 0),
        "is_default": bool(row["is_default"]),
        "created_at": str(row["created_at"]),
    }


def update_account(
    account_id: int,
    name: str | None = None,
    is_default: bool | None = None,
    sort_order: int | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any] | None:
    """Update an existing account for current user."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        existing = conn.execute(
            "SELECT * FROM accounts WHERE id = ? AND user_id = ?", (account_id, uid)
        ).fetchone()
        if existing is None:
            return None
        new_name = name.strip() if name is not None and name.strip() else str(existing["name"])
        new_order = int(sort_order) if sort_order is not None else int(existing["sort_order"] or 0)
        new_default = bool(existing["is_default"]) if is_default is None else bool(is_default)
        if new_default:
            conn.execute("UPDATE accounts SET is_default = 0 WHERE user_id = ?", (uid,))
        conn.execute(
            "UPDATE accounts SET name = ?, sort_order = ?, is_default = ? WHERE id = ? AND user_id = ?",
            (new_name, new_order, int(new_default), account_id, uid),
        )
        row = conn.execute(
            "SELECT id, name, sort_order, is_default, created_at FROM accounts WHERE id = ?",
            (account_id,),
        ).fetchone()
    return {
        "id": int(row["id"]),
        "name": str(row["name"]),
        "sort_order": int(row["sort_order"] or 0),
        "is_default": bool(row["is_default"]),
        "created_at": str(row["created_at"]),
    }


def reorder_accounts(ordered_ids: list[int], db_path: Path | str | None = None) -> None:
    """Persist display sort_order for accounts of current user."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        for idx, aid in enumerate(ordered_ids):
            conn.execute(
                "UPDATE accounts SET sort_order = ? WHERE id = ? AND user_id = ?",
                (idx, int(aid), uid),
            )


def delete_account(account_id: int, db_path: Path | str | None = None) -> bool:
    """Delete an account and permanently remove all wallets, transactions, and goals under it."""
    init_db(db_path)
    uid = get_current_user_id()
    with get_connection(db_path) as conn:
        total = int(
            conn.execute("SELECT COUNT(*) FROM accounts WHERE user_id = ?", (uid,)).fetchone()[0]
        )
        if total <= 1:
            raise ValueError("Minimal harus ada 1 akun aktif.")
        existing = conn.execute(
            "SELECT id, is_default FROM accounts WHERE id = ? AND user_id = ?",
            (account_id, uid),
        ).fetchone()
        if existing is None:
            return False
        fallback = conn.execute(
            "SELECT id FROM accounts WHERE user_id = ? AND id != ? ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1",
            (uid, account_id),
        ).fetchone()
        fallback_id = int(fallback["id"])

        # Collect all wallet names belonging strictly to the account being deleted
        wallet_names = [
            str(r["name"])
            for r in conn.execute(
                "SELECT name FROM wallets WHERE user_id = ? AND account_id = ?",
                (uid, account_id),
            ).fetchall()
        ]
        if wallet_names:
            placeholders = ", ".join("?" for _ in wallet_names)
            tx_rows = conn.execute(
                f"""
                SELECT id FROM transactions
                WHERE user_id = ?
                  AND (source_wallet IN ({placeholders}) OR target_wallet IN ({placeholders}))
                """,
                [uid, *wallet_names, *wallet_names],
            ).fetchall()
            tx_ids = [int(r["id"]) for r in tx_rows]
            if tx_ids:
                tx_ph = ", ".join("?" for _ in tx_ids)
                linked_debts = {
                    int(r["debt_id"])
                    for r in conn.execute(
                        f"SELECT DISTINCT debt_id FROM debt_payments WHERE user_id = ? AND transaction_id IN ({tx_ph})",
                        [uid, *tx_ids],
                    ).fetchall()
                }
                conn.execute(
                    f"DELETE FROM transaction_attachments WHERE transaction_id IN ({tx_ph})",
                    tx_ids,
                )
                conn.execute(
                    f"UPDATE debt_payments SET transaction_id = NULL WHERE user_id = ? AND transaction_id IN ({tx_ph})",
                    [uid, *tx_ids],
                )
                conn.execute(
                    f"DELETE FROM transactions WHERE user_id = ? AND id IN ({tx_ph})",
                    [uid, *tx_ids],
                )
                for did in linked_debts:
                    _recalc_debt_in_conn(conn, did)
            conn.execute(
                "DELETE FROM wallets WHERE user_id = ? AND account_id = ?",
                (uid, account_id),
            )

        conn.execute(
            "DELETE FROM goals WHERE user_id = ? AND account_id = ?",
            (uid, account_id),
        )
        conn.execute(
            "DELETE FROM accounts WHERE id = ? AND user_id = ?", (account_id, uid)
        )
        if bool(existing["is_default"]):
            conn.execute("UPDATE accounts SET is_default = 1 WHERE id = ?", (fallback_id,))
    return True


def reset_user_financial_data(
    scope: str = "account",
    account_id: int | None = None,
    reset_wallet_balances: bool = True,
    mode: str = "standard",
    db_path: Path | str | None = None,
) -> dict[str, int]:
    """Reset financial data for one account or all data for the active user.

    Modes:
    - "transactions_only": delete only transactions (+ attachments, unlink debt_payments);
      optionally reset wallet initial_balance to 0.
    - "full": delete everything in scope including wallets, categories, subcategories,
      recurring bills, budgets, goals, debts, and quarantine items.
    - "standard": legacy default (account: transactions + goals; all: transactions + goals +
      budgets + bills + debts + quarantine).
    """
    init_db(db_path)
    uid = get_current_user_id()
    clean_scope = (scope or "account").strip().lower()
    if clean_scope not in ("account", "all"):
        raise ValueError("Scope reset harus 'account' atau 'all'.")
    clean_mode = (mode or "standard").strip().lower()
    if clean_mode not in ("standard", "transactions_only", "full"):
        raise ValueError("Mode reset harus 'standard', 'transactions_only', atau 'full'.")

    counts = {
        "deleted_transactions": 0,
        "deleted_goals": 0,
        "deleted_budgets": 0,
        "deleted_bills": 0,
        "deleted_debts": 0,
        "deleted_wallets": 0,
        "deleted_categories": 0,
        "deleted_subcategories": 0,
    }

    with get_connection(db_path) as conn:
        if clean_scope == "account":
            if account_id is not None:
                acc_row = conn.execute(
                    "SELECT id FROM accounts WHERE id = ? AND user_id = ?",
                    (int(account_id), uid),
                ).fetchone()
            else:
                acc_row = conn.execute(
                    "SELECT id FROM accounts WHERE user_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1",
                    (uid,),
                ).fetchone()
            if acc_row is None:
                raise ValueError("Akun tidak ditemukan.")
            target_acc = int(acc_row["id"])
            total_user_accounts = int(
                conn.execute(
                    "SELECT COUNT(*) FROM accounts WHERE user_id = ?", (uid,)
                ).fetchone()[0]
            )
            wallet_names = [
                str(r["name"])
                for r in conn.execute(
                    "SELECT name FROM wallets WHERE user_id = ? AND account_id = ?",
                    (uid, target_acc),
                ).fetchall()
            ]
            if wallet_names:
                placeholders = ", ".join("?" for _ in wallet_names)
                tx_ids = [
                    int(r["id"])
                    for r in conn.execute(
                        f"""
                        SELECT id FROM transactions
                        WHERE user_id = ?
                          AND (source_wallet IN ({placeholders}) OR target_wallet IN ({placeholders}))
                        """,
                        [uid, *wallet_names, *wallet_names],
                    ).fetchall()
                ]
                if tx_ids:
                    tx_ph = ", ".join("?" for _ in tx_ids)
                    linked_debts = {
                        int(r["debt_id"])
                        for r in conn.execute(
                            f"SELECT DISTINCT debt_id FROM debt_payments WHERE user_id = ? AND transaction_id IN ({tx_ph})",
                            [uid, *tx_ids],
                        ).fetchall()
                    }
                    conn.execute(
                        f"DELETE FROM transaction_attachments WHERE transaction_id IN ({tx_ph})",
                        tx_ids,
                    )
                    conn.execute(
                        f"UPDATE debt_payments SET transaction_id = NULL WHERE user_id = ? AND transaction_id IN ({tx_ph})",
                        [uid, *tx_ids],
                    )
                    cur_tx = conn.execute(
                        f"DELETE FROM transactions WHERE user_id = ? AND id IN ({tx_ph})",
                        [uid, *tx_ids],
                    )
                    counts["deleted_transactions"] = max(0, cur_tx.rowcount)
                    for did in linked_debts:
                        _recalc_debt_in_conn(conn, did)

            if clean_mode == "transactions_only":
                if reset_wallet_balances:
                    conn.execute(
                        "UPDATE wallets SET initial_balance = 0.0 WHERE user_id = ? AND account_id = ?",
                        (uid, target_acc),
                    )
                return counts

            cur_g = conn.execute(
                "DELETE FROM goals WHERE user_id = ? AND account_id = ?",
                (uid, target_acc),
            )
            counts["deleted_goals"] = max(0, cur_g.rowcount)

            if clean_mode == "full":
                if wallet_names:
                    placeholders = ", ".join("?" for _ in wallet_names)
                    counts["deleted_bills"] = max(
                        0,
                        conn.execute(
                            f"DELETE FROM recurring_bills WHERE user_id = ? AND wallet IN ({placeholders})",
                            [uid, *wallet_names],
                        ).rowcount,
                    )
                    conn.execute(
                        f"DELETE FROM quarantined_items WHERE user_id = ? AND wallet IN ({placeholders})",
                        [uid, *wallet_names],
                    )
                counts["deleted_wallets"] = max(
                    0,
                    conn.execute(
                        "DELETE FROM wallets WHERE user_id = ? AND account_id = ?",
                        (uid, target_acc),
                    ).rowcount,
                )
                # If this is the user's only account, also clear shared user-level entities
                if total_user_accounts <= 1:
                    conn.execute("DELETE FROM debt_payments WHERE user_id = ?", (uid,))
                    counts["deleted_debts"] = max(
                        0, conn.execute("DELETE FROM debts WHERE user_id = ?", (uid,)).rowcount
                    )
                    counts["deleted_bills"] += max(
                        0, conn.execute("DELETE FROM recurring_bills WHERE user_id = ?", (uid,)).rowcount
                    )
                    counts["deleted_budgets"] = max(
                        0, conn.execute("DELETE FROM category_budgets WHERE user_id = ?", (uid,)).rowcount
                    )
                    conn.execute("DELETE FROM quarantined_items WHERE user_id = ?", (uid,))
                    counts["deleted_subcategories"] = max(
                        0, conn.execute("DELETE FROM subcategories WHERE user_id = ?", (uid,)).rowcount
                    )
                    counts["deleted_categories"] = max(
                        0, conn.execute("DELETE FROM categories WHERE user_id = ?", (uid,)).rowcount
                    )
                    conn.execute("DELETE FROM category_rules WHERE user_id = ?", (uid,))
                    if uid == 1:
                        conn.execute(
                            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('skip_default_seed', '1')"
                        )
                return counts

            if reset_wallet_balances:
                conn.execute(
                    "UPDATE wallets SET initial_balance = 0.0 WHERE user_id = ? AND account_id = ?",
                    (uid, target_acc),
                )
            return counts

        # clean_scope == "all"
        conn.execute(
            "DELETE FROM transaction_attachments WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)",
            (uid,),
        )
        if clean_mode == "transactions_only":
            conn.execute("UPDATE debt_payments SET transaction_id = NULL WHERE user_id = ?", (uid,))
            counts["deleted_transactions"] = max(
                0, conn.execute("DELETE FROM transactions WHERE user_id = ?", (uid,)).rowcount
            )
            all_debts = [
                int(r["id"])
                for r in conn.execute("SELECT id FROM debts WHERE user_id = ?", (uid,)).fetchall()
            ]
            for did in all_debts:
                _recalc_debt_in_conn(conn, did)
            if reset_wallet_balances:
                conn.execute(
                    "UPDATE wallets SET initial_balance = 0.0 WHERE user_id = ?", (uid,)
                )
            return counts

        conn.execute("DELETE FROM debt_payments WHERE user_id = ?", (uid,))
        counts["deleted_debts"] = max(
            0, conn.execute("DELETE FROM debts WHERE user_id = ?", (uid,)).rowcount
        )
        counts["deleted_bills"] = max(
            0, conn.execute("DELETE FROM recurring_bills WHERE user_id = ?", (uid,)).rowcount
        )
        counts["deleted_budgets"] = max(
            0, conn.execute("DELETE FROM category_budgets WHERE user_id = ?", (uid,)).rowcount
        )
        conn.execute("DELETE FROM quarantined_items WHERE user_id = ?", (uid,))
        counts["deleted_goals"] = max(
            0, conn.execute("DELETE FROM goals WHERE user_id = ?", (uid,)).rowcount
        )
        counts["deleted_transactions"] = max(
            0, conn.execute("DELETE FROM transactions WHERE user_id = ?", (uid,)).rowcount
        )
        if clean_mode == "full":
            counts["deleted_wallets"] = max(
                0, conn.execute("DELETE FROM wallets WHERE user_id = ?", (uid,)).rowcount
            )
            counts["deleted_subcategories"] = max(
                0, conn.execute("DELETE FROM subcategories WHERE user_id = ?", (uid,)).rowcount
            )
            counts["deleted_categories"] = max(
                0, conn.execute("DELETE FROM categories WHERE user_id = ?", (uid,)).rowcount
            )
            conn.execute("DELETE FROM category_rules WHERE user_id = ?", (uid,))
            if uid == 1:
                conn.execute(
                    "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('skip_default_seed', '1')"
                )
            return counts

        if reset_wallet_balances:
            conn.execute(
                "UPDATE wallets SET initial_balance = 0.0 WHERE user_id = ?", (uid,)
            )
        return counts


# ---------------------------------------------------------------------------
# Multi-user management (users table)
# ---------------------------------------------------------------------------

def list_users(db_path: Path | str | None = None) -> list[dict[str, Any]]:
    """List all registered users (without exposing secret_hash)."""
    init_db(db_path)
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, username, display_name, auth_mode, role,
                   COALESCE(is_active, 1) AS is_active, created_at
            FROM users
            ORDER BY id ASC
            """
        ).fetchall()
    return [
        {
            "id": int(r["id"]),
            "username": str(r["username"]),
            "display_name": str(r["display_name"]),
            "auth_mode": str(r["auth_mode"] or "none"),
            "role": str(r["role"] or "user"),
            "is_active": bool(r["is_active"]),
            "created_at": str(r["created_at"]),
        }
        for r in rows
    ]


def get_user_by_id(user_id: int, db_path: Path | str | None = None) -> dict[str, Any] | None:
    init_db(db_path)
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE id = ?", (int(user_id),)
        ).fetchone()
    return dict(row) if row is not None else None


def get_user_by_username(username: str, db_path: Path | str | None = None) -> dict[str, Any] | None:
    init_db(db_path)
    clean = (username or "").strip().lower()
    if not clean:
        return None
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE LOWER(username) = ?", (clean,)
        ).fetchone()
    return dict(row) if row is not None else None


def create_user(
    username: str,
    display_name: str,
    secret_hash: str,
    auth_mode: str = "password",
    role: str = "user",
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Create a new isolated user and seed their default account, Cash wallet & category rules."""
    init_db(db_path)
    clean_user = re.sub(r"\s+", "", (username or "").strip().lower())
    clean_name = (display_name or "").strip() or clean_user
    if not clean_user or len(clean_user) < 2:
        raise ValueError("Username minimal 2 karakter (tanpa spasi).")
    if not re.fullmatch(r"[a-z0-9._-]+", clean_user):
        raise ValueError("Username hanya boleh huruf, angka, titik, garis bawah, atau strip.")
    clean_role = "admin" if role == "admin" else "user"
    with get_connection(db_path) as conn:
        dup = conn.execute(
            "SELECT 1 FROM users WHERE LOWER(username) = ?", (clean_user,)
        ).fetchone()
        if dup is not None:
            raise ValueError(f"Username '{clean_user}' sudah digunakan.")
        cur = conn.execute(
            """
            INSERT INTO users (username, display_name, secret_hash, auth_mode, role, is_active)
            VALUES (?, ?, ?, ?, ?, 1)
            """,
            (clean_user, clean_name, secret_hash, auth_mode, clean_role),
        )
        new_uid = int(cur.lastrowid)
        acc_cur = conn.execute(
            "INSERT INTO accounts (user_id, name, sort_order, is_default) VALUES (?, ?, 0, 1)",
            (new_uid, clean_name),
        )
        acc_id = int(acc_cur.lastrowid)
        conn.execute(
            """
            INSERT INTO wallets (user_id, name, initial_balance, is_active, color, icon, account_id, sort_order)
            VALUES (?, 'Cash', 0.0, 1, '#B45309', 'banknote', ?, 0)
            """,
            (new_uid, acc_id),
        )
        conn.executemany(
            """
            INSERT INTO category_rules (user_id, keyword, match_type, target_category, target_type, priority)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [(new_uid, kw, mt, tc, tt, pr) for kw, mt, tc, tt, pr in SEED_CATEGORY_RULES],
        )
        row = conn.execute(
            "SELECT id, username, display_name, auth_mode, role, is_active, created_at FROM users WHERE id = ?",
            (new_uid,),
        ).fetchone()
    return {
        "id": int(row["id"]),
        "username": str(row["username"]),
        "display_name": str(row["display_name"]),
        "auth_mode": str(row["auth_mode"]),
        "role": str(row["role"]),
        "is_active": bool(row["is_active"]),
        "created_at": str(row["created_at"]),
    }


def update_user_record(
    user_id: int,
    display_name: str | None = None,
    secret_hash: str | None = None,
    auth_mode: str | None = None,
    role: str | None = None,
    is_active: bool | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any] | None:
    """Update a user's profile, password/PIN hash, role, or active flag."""
    init_db(db_path)
    with get_connection(db_path) as conn:
        existing = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
        if existing is None:
            return None
        new_name = display_name.strip() if display_name is not None and display_name.strip() else str(existing["display_name"])
        new_hash = secret_hash if secret_hash is not None else str(existing["secret_hash"] or "")
        new_mode = auth_mode if auth_mode is not None else str(existing["auth_mode"] or "none")
        new_role = ("admin" if role == "admin" else "user") if role is not None else str(existing["role"] or "user")
        new_active = int(bool(is_active)) if is_active is not None else int(existing["is_active"] if existing["is_active"] is not None else 1)
        conn.execute(
            """
            UPDATE users
            SET display_name = ?, secret_hash = ?, auth_mode = ?, role = ?, is_active = ?
            WHERE id = ?
            """,
            (new_name, new_hash, new_mode, new_role, new_active, int(user_id)),
        )
        row = conn.execute(
            "SELECT id, username, display_name, auth_mode, role, is_active, created_at FROM users WHERE id = ?",
            (int(user_id),),
        ).fetchone()
    return {
        "id": int(row["id"]),
        "username": str(row["username"]),
        "display_name": str(row["display_name"]),
        "auth_mode": str(row["auth_mode"]),
        "role": str(row["role"]),
        "is_active": bool(row["is_active"]),
        "created_at": str(row["created_at"]),
    }


def delete_user_and_data(user_id: int, db_path: Path | str | None = None) -> bool:
    """Delete a non-primary user and all of their isolated records."""
    init_db(db_path)
    uid = int(user_id)
    if uid == 1:
        raise ValueError("Akun admin utama tidak dapat dihapus.")
    with get_connection(db_path) as conn:
        existing = conn.execute("SELECT id FROM users WHERE id = ?", (uid,)).fetchone()
        if existing is None:
            return False
        conn.execute(
            "DELETE FROM transaction_attachments WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)",
            (uid,),
        )
        for tbl in (
            "debt_payments",
            "debts",
            "recurring_bills",
            "category_budgets",
            "quarantined_items",
            "goals",
            "subcategories",
            "category_rules",
            "categories",
            "transactions",
            "wallets",
            "accounts",
            "import_logs",
        ):
            conn.execute(f"DELETE FROM {tbl} WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM app_settings WHERE key LIKE ?", (f"u{uid}:%",))
        conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    return True
