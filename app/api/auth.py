"""Optional PIN/Password authentication middleware, account lock settings, and rate limiter."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from collections import defaultdict
from typing import Any, Awaitable, Callable

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.database import (
    _resolve_db_path,
    create_user,
    delete_app_setting,
    delete_user_and_data,
    get_app_setting,
    get_current_user_id,
    get_user_by_id,
    get_user_by_username,
    list_users,
    reset_current_user_id,
    set_app_setting,
    set_current_user_id,
    update_user_record,
)

COOKIE_NAME = "lokafin_token"
MAX_FAILED_ATTEMPTS = 5
RATE_LIMIT_WINDOW_SEC = 60.0
MAX_USER_FAILED_ATTEMPTS = 8
USER_RATE_LIMIT_WINDOW_SEC = 300.0
MAX_REG_ATTEMPTS_PER_IP = 3
REG_RATE_LIMIT_WINDOW_SEC = 600.0

SETTING_AUTH_HASH = "auth_secret_hash"
SETTING_AUTH_MODE = "auth_mode"  # "pin" | "password"
SETTING_SESSION_HMAC_KEY = "session_hmac_key"
SETTING_ALLOW_REGISTER = "allow_public_register"
SETTING_INVITE_CODE = "register_invite_code"
SETTING_RATE_LIMITS = "auth_rate_limits"

_FAILED_ATTEMPTS: dict[str, list[float]] = defaultdict(list)

PUBLIC_API_PATHS = {
    "/api/health",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/logout",
}

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    token: str = ""
    username: str = ""


class RegisterRequest(BaseModel):
    username: str
    display_name: str = ""
    mode: str = "pin"  # "pin" or "password"
    secret: str
    invite_code: str = ""


class SetupLockRequest(BaseModel):
    mode: str = "pin"  # "pin" or "password"
    secret: str
    current_secret: str = ""


class DisableLockRequest(BaseModel):
    current_secret: str = ""


class AdminCreateUserRequest(BaseModel):
    username: str
    display_name: str = ""
    mode: str = "password"  # "pin" or "password"
    secret: str
    role: str = "user"  # "user" or "admin"


class AdminUpdateUserRequest(BaseModel):
    display_name: str | None = None
    role: str | None = None
    is_active: bool | None = None
    mode: str | None = None
    secret: str | None = None


class RegistrationPolicyRequest(BaseModel):
    allow_register: bool
    invite_code: str | None = None


class SelfProfileUpdateRequest(BaseModel):
    display_name: str


class DeleteSelfAccountRequest(BaseModel):
    current_secret: str = ""


def _hash_secret(secret: str, salt: str | None = None) -> str:
    salt_hex = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        secret.encode("utf-8"),
        salt_hex.encode("utf-8"),
        100_000,
    ).hex()
    return f"pbkdf2_sha256${salt_hex}${dk}"


def _verify_hashed_secret(provided: str, stored: str) -> bool:
    parts = (stored or "").split("$")
    if len(parts) != 3 or parts[0] != "pbkdf2_sha256":
        return False
    _, salt_hex, expected_dk = parts
    candidate = _hash_secret(provided, salt=salt_hex).split("$")[2]
    return hmac.compare_digest(candidate, expected_dk)


def _get_session_hmac_key() -> bytes:
    env_secret = os.environ.get("SESSION_SECRET", "").strip()
    if env_secret:
        return env_secret.encode("utf-8")
    db_key = get_app_setting(SETTING_SESSION_HMAC_KEY, "").strip()
    if not db_key:
        db_key = secrets.token_hex(32)
        set_app_setting(SETTING_SESSION_HMAC_KEY, db_key)
    return db_key.encode("utf-8")


def _derive_session_cookie_value(secret_fingerprint: str) -> str:
    return hmac.new(
        _get_session_hmac_key(),
        f"mc-session-v2:{secret_fingerprint}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _is_https_request(request: Request | None) -> bool:
    if request is None:
        return False
    if request.url.scheme == "https":
        return True
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return proto == "https"


def is_public_register_allowed() -> bool:
    return get_app_setting(SETTING_ALLOW_REGISTER, "1") != "0"


def is_invite_code_required() -> bool:
    return bool(get_app_setting(SETTING_INVITE_CODE, "").strip())


def is_current_user_admin() -> bool:
    uid = get_current_user_id()
    u = get_user_by_id(uid)
    return u is not None and str(u.get("role") or "user") == "admin"


def get_configured_token() -> str:
    """Return active auth secret descriptor (env token or DB hash marker) for compatibility."""
    account_hash = get_app_setting(SETTING_AUTH_HASH, "").strip()
    if account_hash:
        return account_hash
    return os.environ.get("LOKAFIN_AUTH_TOKEN", "").strip()


def _get_auth_state(user_id: int = 1) -> dict[str, str]:
    user = get_user_by_id(user_id)
    if user is not None and str(user.get("secret_hash") or "").strip():
        return {
            "source": "account",
            "mode": str(user.get("auth_mode") or "password"),
            "secret": str(user["secret_hash"]).strip(),
        }
    if user_id == 1:
        account_hash = get_app_setting(SETTING_AUTH_HASH, "").strip()
        if account_hash:
            mode = get_app_setting(SETTING_AUTH_MODE, "password").strip() or "password"
            return {"source": "account", "mode": mode, "secret": account_hash}
        env_tok = os.environ.get("LOKAFIN_AUTH_TOKEN", "").strip()
        if env_tok:
            return {"source": "env", "mode": "env", "secret": env_tok}
    return {"source": "none", "mode": "none", "secret": ""}


def _is_multi_user_mode() -> bool:
    return len(list_users()) > 1


def reset_rate_limiter() -> None:
    """Clear in-memory and DB-persisted failed login/registration attempts."""
    _FAILED_ATTEMPTS.clear()
    try:
        db_file = _resolve_db_path(None)
        if db_file.exists():
            delete_app_setting(SETTING_RATE_LIMITS)
    except Exception:
        pass


def _load_rate_limits() -> dict[str, list[float]]:
    raw = get_app_setting(SETTING_RATE_LIMITS, "").strip()
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict[str, list[float]] = {}
    for k, v in data.items():
        if isinstance(v, list):
            out[str(k)] = [float(ts) for ts in v if isinstance(ts, (int, float))]
    return out


def _save_rate_limits(data: dict[str, list[float]], now: float) -> None:
    pruned: dict[str, list[float]] = {}
    for k, vals in data.items():
        kept = [ts for ts in vals if now - ts < REG_RATE_LIMIT_WINDOW_SEC]
        if kept:
            pruned[k] = kept
    if pruned:
        set_app_setting(SETTING_RATE_LIMITS, json.dumps(pruned))
    else:
        delete_app_setting(SETTING_RATE_LIMITS)


def _is_bucket_limited(
    limits: dict[str, list[float]], bucket: str, max_attempts: int, window_sec: float, now: float
) -> bool:
    recent = [ts for ts in limits.get(bucket, []) if now - ts < window_sec]
    return len(recent) >= max_attempts


def _record_rate_limit_hits(buckets: list[str], now: float) -> None:
    limits = _load_rate_limits()
    for b in buckets:
        limits.setdefault(b, []).append(now)
    _save_rate_limits(limits, now)


def _clear_rate_limit_buckets_if_present(limits: dict[str, list[float]], buckets: list[str], now: float) -> None:
    changed = False
    for b in buckets:
        if limits.pop(b, None) is not None:
            changed = True
    if changed:
        _save_rate_limits(limits, now)


def _client_ip(request: Request) -> str:
    vercel_xff = request.headers.get("x-vercel-forwarded-for", "").strip()
    if vercel_xff:
        return vercel_xff.split(",")[-1].strip()
    real_ip = request.headers.get("x-real-ip", "").strip()
    if real_ip:
        return real_ip
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    if forwarded:
        return forwarded.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


def _extract_request_token(request: Request) -> str:
    header_tok = request.headers.get("x-lokafin-token")
    if header_tok:
        return header_tok.strip()
    auth_hdr = request.headers.get("authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    cookie_tok = request.cookies.get(COOKIE_NAME)
    if cookie_tok:
        return cookie_tok.strip()
    return ""


def _verify_raw_secret(provided: str, state: dict[str, str]) -> bool:
    source = state["source"]
    if source == "none":
        return True
    if not provided:
        return False
    if source == "account":
        return _verify_hashed_secret(provided, state["secret"])
    return hmac.compare_digest(provided.encode("utf-8"), state["secret"].encode("utf-8"))


def verify_active_user_secret(provided: str) -> bool:
    """Verify the active user's PIN/password (returns True when lock is disabled)."""
    uid = get_current_user_id()
    state = _get_auth_state(uid)
    if state["source"] == "none":
        return True
    return _verify_raw_secret((provided or "").strip(), state)


def _verify_request_token(provided: str, state: dict[str, str]) -> bool:
    source = state["source"]
    if source == "none":
        return True
    if not provided:
        return False
    expected_cookie = _derive_session_cookie_value(state["secret"])
    if hmac.compare_digest(provided, expected_cookie):
        return True
    return _verify_raw_secret(provided, state)


def is_token_valid(provided: str, expected: str) -> bool:
    if not expected:
        return True
    if not provided:
        return False
    if expected.startswith("pbkdf2_sha256$"):
        expected_cookie = _derive_session_cookie_value(expected)
        if hmac.compare_digest(provided, expected_cookie):
            return True
        return _verify_hashed_secret(provided, expected)
    expected_cookie = _derive_session_cookie_value(expected)
    if hmac.compare_digest(provided, expected_cookie):
        return True
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def _set_session_cookie(
    response: Response,
    secret_ref: str,
    user_id: int = 1,
    request: Request | None = None,
) -> None:
    sig = _derive_session_cookie_value(secret_ref)
    val = sig if user_id == 1 else f"{user_id}:{sig}"
    response.set_cookie(
        key=COOKIE_NAME,
        value=val,
        httponly=True,
        secure=_is_https_request(request),
        samesite="lax",
        path="/",
        max_age=60 * 60 * 24 * 30,
    )


def _resolve_authenticated_user_id(request: Request) -> int | None:
    """Resolve authenticated user_id from cookie/header, or None if invalid/missing."""
    provided = _extract_request_token(request)
    if provided and ":" in provided:
        uid_part, sig_part = provided.split(":", 1)
        if uid_part.isdigit():
            uid = int(uid_part)
            user = get_user_by_id(uid)
            if user is None or not bool(user.get("is_active", 1)):
                return None
            u_state = _get_auth_state(uid)
            if u_state["source"] == "none":
                return None
            expected = _derive_session_cookie_value(u_state["secret"])
            if hmac.compare_digest(sig_part, expected):
                return uid
            return None

    # Fallback: single-user / legacy token or user_id=1 cookie
    state1 = _get_auth_state(1)
    if state1["source"] == "none":
        if _is_multi_user_mode():
            return None
        return 1
    if _verify_request_token(provided, state1):
        u1 = get_user_by_id(1)
        if u1 is not None and not bool(u1.get("is_active", 1)):
            return None
        return 1
    return None


async def auth_middleware(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    """Protect /api/* endpoints and bind current_user_id for per-user data isolation."""
    path = request.url.path
    if (
        request.method == "OPTIONS"
        or not path.startswith("/api/")
        or path in PUBLIC_API_PATHS
    ):
        return await call_next(request)

    state1 = _get_auth_state(1)
    multi = _is_multi_user_mode()
    if state1["source"] != "none" or multi:
        uid = _resolve_authenticated_user_id(request)
        if uid is None:
            return JSONResponse(
                status_code=401,
                content={"detail": "Unauthorized: valid PIN/Token required"},
            )
    else:
        uid = 1

    tok = set_current_user_id(uid)
    try:
        return await call_next(request)
    finally:
        reset_current_user_id(tok)


@router.get("/status")
def auth_status(request: Request) -> dict[str, Any]:
    state1 = _get_auth_state(1)
    multi = _is_multi_user_mode()
    allow_reg = is_public_register_allowed()
    if state1["source"] == "none" and not multi:
        u1 = get_user_by_id(1)
        return {
            "auth_required": False,
            "authenticated": True,
            "auth_mode": "none",
            "source": "none",
            "multi_user": False,
            "allow_register": allow_reg,
            "invite_code_required": is_invite_code_required(),
            "current_user": {
                "id": 1,
                "username": u1["username"] if u1 else "admin",
                "display_name": u1["display_name"] if u1 else "Admin",
                "role": u1["role"] if u1 else "admin",
            },
        }
    uid = _resolve_authenticated_user_id(request)
    cur_user = get_user_by_id(uid) if uid is not None else None
    u_state = _get_auth_state(uid) if uid is not None else state1
    return {
        "auth_required": True,
        "authenticated": uid is not None,
        "auth_mode": u_state["mode"],
        "source": u_state["source"],
        "multi_user": multi,
        "allow_register": allow_reg,
        "invite_code_required": is_invite_code_required(),
        "current_user": (
            {
                "id": int(cur_user["id"]),
                "username": str(cur_user["username"]),
                "display_name": str(cur_user["display_name"]),
                "role": str(cur_user["role"]),
            }
            if cur_user is not None
            else None
        ),
    }


@router.post("/login")
def auth_login(payload: LoginRequest, request: Request, response: Response) -> dict[str, Any]:
    multi = _is_multi_user_mode()
    clean_username = (payload.username or "").strip().lower()
    state1 = _get_auth_state(1)
    if state1["source"] == "none" and not multi and not clean_username:
        return {
            "auth_required": False,
            "authenticated": True,
            "auth_mode": "none",
            "source": "none",
            "multi_user": False,
        }

    ip = _client_ip(request)
    ip_bucket = f"ip:{ip}"
    now = time.time()
    limits = _load_rate_limits()

    if _is_bucket_limited(limits, ip_bucket, MAX_FAILED_ATTEMPTS, RATE_LIMIT_WINDOW_SEC, now):
        return JSONResponse(  # type: ignore[return-value]
            status_code=429,
            content={"detail": "Terlalu banyak percobaan gagal. Coba lagi dalam 60 detik."},
        )

    target_uid = 1
    if clean_username:
        u = get_user_by_username(clean_username)
        if u is None or not bool(u.get("is_active", 1)):
            _record_rate_limit_hits([ip_bucket], now)
            return JSONResponse(  # type: ignore[return-value]
                status_code=401,
                content={"detail": "Username atau PIN / Password salah."},
            )
        target_uid = int(u["id"])

    user_bucket = f"user:{target_uid}"
    if _is_bucket_limited(limits, user_bucket, MAX_USER_FAILED_ATTEMPTS, USER_RATE_LIMIT_WINDOW_SEC, now):
        return JSONResponse(  # type: ignore[return-value]
            status_code=429,
            content={"detail": "Akun terkunci sementara karena terlalu banyak percobaan gagal. Coba lagi dalam 5 menit."},
        )

    target_state = _get_auth_state(target_uid)
    if not _verify_raw_secret((payload.token or "").strip(), target_state):
        _record_rate_limit_hits([ip_bucket, user_bucket], now)
        return JSONResponse(  # type: ignore[return-value]
            status_code=401,
            content={"detail": "Username atau PIN / Password salah."},
        )

    _clear_rate_limit_buckets_if_present(limits, [ip_bucket, user_bucket], now)
    _set_session_cookie(response, target_state["secret"], user_id=target_uid, request=request)
    cur_user = get_user_by_id(target_uid)
    return {
        "auth_required": True,
        "authenticated": True,
        "auth_mode": target_state["mode"],
        "source": target_state["source"],
        "multi_user": multi,
        "allow_register": is_public_register_allowed(),
        "invite_code_required": is_invite_code_required(),
        "current_user": (
            {
                "id": int(cur_user["id"]),
                "username": str(cur_user["username"]),
                "display_name": str(cur_user["display_name"]),
                "role": str(cur_user["role"]),
            }
            if cur_user is not None
            else None
        ),
    }


@router.post("/register")
def auth_register(payload: RegisterRequest, request: Request, response: Response) -> dict[str, Any]:
    """Allow a new user to self-register into their own isolated empty workspace."""
    if not is_public_register_allowed():
        return JSONResponse(  # type: ignore[return-value]
            status_code=403,
            content={"detail": "Pendaftaran akun baru mandiri sedang dinonaktifkan oleh admin."},
        )
    ip = _client_ip(request)
    reg_bucket = f"reg:{ip}"
    now = time.time()
    limits = _load_rate_limits()
    if _is_bucket_limited(limits, reg_bucket, MAX_REG_ATTEMPTS_PER_IP, REG_RATE_LIMIT_WINDOW_SEC, now):
        return JSONResponse(  # type: ignore[return-value]
            status_code=429,
            content={"detail": "Terlalu banyak pendaftaran akun baru dari jaringan ini. Coba lagi nanti."},
        )

    expected_invite = get_app_setting(SETTING_INVITE_CODE, "").strip()
    if expected_invite:
        provided_invite = (payload.invite_code or "").strip()
        if not provided_invite or not hmac.compare_digest(
            provided_invite.encode("utf-8"), expected_invite.encode("utf-8")
        ):
            _record_rate_limit_hits([f"ip:{ip}"], now)
            return JSONResponse(  # type: ignore[return-value]
                status_code=403,
                content={"detail": "Kode undangan (Invite Code) tidak valid."},
            )

    admin_state = _get_auth_state(1)
    if admin_state["source"] == "none":
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={
                "detail": "Pemilik aplikasi harus mengaktifkan PIN / Password akun utama terlebih dahulu sebelum pengguna baru dapat mendaftar."
            },
        )
    mode = (payload.mode or "pin").strip().lower()
    secret = (payload.secret or "").strip()
    err = _validate_secret_format(mode, secret)
    if err:
        return JSONResponse(status_code=400, content={"detail": err})  # type: ignore[return-value]

    hashed = _hash_secret(secret)
    try:
        user = create_user(
            username=payload.username,
            display_name=payload.display_name,
            secret_hash=hashed,
            auth_mode=mode,
            role="user",
        )
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})  # type: ignore[return-value]

    _record_rate_limit_hits([reg_bucket], now)
    new_uid = int(user["id"])
    _set_session_cookie(response, hashed, user_id=new_uid, request=request)
    return {
        "auth_required": True,
        "authenticated": True,
        "auth_mode": mode,
        "source": "account",
        "multi_user": _is_multi_user_mode(),
        "allow_register": is_public_register_allowed(),
        "invite_code_required": is_invite_code_required(),
        "current_user": {
            "id": new_uid,
            "username": str(user["username"]),
            "display_name": str(user["display_name"]),
            "role": str(user["role"]),
        },
    }


def _validate_secret_format(mode: str, secret: str) -> str | None:
    if mode not in ("pin", "password"):
        return "Mode harus 'pin' atau 'password'."
    if mode == "pin":
        if not secret.isdigit() or not (4 <= len(secret) <= 12):
            return "PIN angka harus terdiri dari 4 sampai 12 digit."
    else:
        if len(secret) < 4:
            return "Password minimal 4 karakter."
    return None


@router.post("/setup")
def auth_setup(payload: SetupLockRequest, request: Request, response: Response) -> dict[str, Any]:
    """Enable or change active user's PIN (digits) or Password from the Account menu."""
    uid = get_current_user_id()
    mode = (payload.mode or "pin").strip().lower()
    secret = (payload.secret or "").strip()
    err = _validate_secret_format(mode, secret)
    if err:
        return JSONResponse(status_code=400, content={"detail": err})  # type: ignore[return-value]

    current_state = _get_auth_state(uid)
    if current_state["source"] != "none":
        if not _verify_raw_secret((payload.current_secret or "").strip(), current_state):
            return JSONResponse(  # type: ignore[return-value]
                status_code=401,
                content={"detail": "PIN / Password saat ini salah."},
            )

    hashed = _hash_secret(secret)
    update_user_record(uid, secret_hash=hashed, auth_mode=mode)
    if uid == 1:
        set_app_setting(SETTING_AUTH_HASH, hashed)
        set_app_setting(SETTING_AUTH_MODE, mode)
    _set_session_cookie(response, hashed, user_id=uid, request=request)
    return {
        "auth_required": True,
        "authenticated": True,
        "auth_mode": mode,
        "source": "account",
    }


@router.post("/disable")
def auth_disable(payload: DisableLockRequest, response: Response) -> dict[str, Any]:
    """Disable account PIN/Password lock for user 1 (only when single-user)."""
    uid = get_current_user_id()
    if uid != 1 or _is_multi_user_mode():
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={"detail": "Mode tanpa kunci hanya tersedia saat hanya ada 1 pengguna."},
        )
    current_state = _get_auth_state(1)
    if current_state["source"] == "env":
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={
                "detail": "Kunci diatur melalui environment server (LOKAFIN_AUTH_TOKEN). Hapus env var tersebut untuk menonaktifkan."
            },
        )
    if current_state["source"] == "account":
        if not _verify_raw_secret((payload.current_secret or "").strip(), current_state):
            return JSONResponse(  # type: ignore[return-value]
                status_code=401,
                content={"detail": "PIN / Password saat ini salah."},
            )
        update_user_record(1, secret_hash="", auth_mode="none")
        delete_app_setting(SETTING_AUTH_HASH)
        delete_app_setting(SETTING_AUTH_MODE)

    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {
        "auth_required": False,
        "authenticated": True,
        "auth_mode": "none",
        "source": "none",
    }


def _require_admin() -> JSONResponse | None:
    if not is_current_user_admin():
        return JSONResponse(
            status_code=403,
            content={"detail": "Hanya admin utama yang dapat mengelola daftar pengguna."},
        )
    return None


@router.get("/registration-policy")
def admin_get_registration_policy() -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    return {
        "allow_register": is_public_register_allowed(),
        "invite_code_required": is_invite_code_required(),
        "invite_code": get_app_setting(SETTING_INVITE_CODE, "").strip(),
    }


@router.post("/registration-policy")
def admin_set_registration_policy(payload: RegistrationPolicyRequest) -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    set_app_setting(SETTING_ALLOW_REGISTER, "1" if payload.allow_register else "0")
    if payload.invite_code is not None:
        clean_code = payload.invite_code.strip()
        if clean_code:
            set_app_setting(SETTING_INVITE_CODE, clean_code)
        else:
            delete_app_setting(SETTING_INVITE_CODE)
    return {
        "allow_register": bool(payload.allow_register),
        "invite_code_required": is_invite_code_required(),
        "invite_code": get_app_setting(SETTING_INVITE_CODE, "").strip(),
    }


@router.put("/profile")
def update_own_profile(payload: SelfProfileUpdateRequest) -> dict[str, Any]:
    uid = get_current_user_id()
    clean_name = (payload.display_name or "").strip()
    if not clean_name or len(clean_name) > 50:
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={"detail": "Nama tampilan harus 1 sampai 50 karakter."},
        )
    updated = update_user_record(uid, display_name=clean_name)
    if updated is None:
        return JSONResponse(status_code=404, content={"detail": "User tidak ditemukan."})  # type: ignore[return-value]
    return {"current_user": updated}


@router.post("/delete-self")
def delete_own_account(payload: DeleteSelfAccountRequest, response: Response) -> dict[str, Any]:
    uid = get_current_user_id()
    if uid == 1:
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={"detail": "Akun admin utama tidak dapat dihapus."},
        )
    current_state = _get_auth_state(uid)
    if not _verify_raw_secret((payload.current_secret or "").strip(), current_state):
        return JSONResponse(  # type: ignore[return-value]
            status_code=401,
            content={"detail": "PIN / Password saat ini salah."},
        )
    delete_user_and_data(uid)
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"deleted": True, "authenticated": False}


@router.get("/users")
def admin_list_users() -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    return {"items": list_users()}


@router.post("/users")
def admin_create_user(payload: AdminCreateUserRequest) -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    # Ensure admin (user 1) has a password/PIN before adding a 2nd user
    admin_state = _get_auth_state(1)
    if admin_state["source"] == "none":
        return JSONResponse(  # type: ignore[return-value]
            status_code=400,
            content={
                "detail": "Aktifkan PIN / Password untuk akun admin Anda terlebih dahulu sebelum menambah pengguna lain."
            },
        )
    mode = (payload.mode or "password").strip().lower()
    secret = (payload.secret or "").strip()
    err = _validate_secret_format(mode, secret)
    if err:
        return JSONResponse(status_code=400, content={"detail": err})  # type: ignore[return-value]
    try:
        user = create_user(
            username=payload.username,
            display_name=payload.display_name,
            secret_hash=_hash_secret(secret),
            auth_mode=mode,
            role=payload.role,
        )
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})  # type: ignore[return-value]
    return {"item": user, "items": list_users()}


@router.put("/users/{user_id}")
def admin_update_user(user_id: int, payload: AdminUpdateUserRequest) -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    secret_hash: str | None = None
    auth_mode: str | None = None
    if payload.secret is not None and payload.secret.strip():
        mode = (payload.mode or "password").strip().lower()
        err = _validate_secret_format(mode, payload.secret.strip())
        if err:
            return JSONResponse(status_code=400, content={"detail": err})  # type: ignore[return-value]
        secret_hash = _hash_secret(payload.secret.strip())
        auth_mode = mode
    updated = update_user_record(
        user_id,
        display_name=payload.display_name,
        secret_hash=secret_hash,
        auth_mode=auth_mode,
        role=payload.role,
        is_active=payload.is_active,
    )
    if updated is None:
        return JSONResponse(status_code=404, content={"detail": "User tidak ditemukan."})  # type: ignore[return-value]
    return {"item": updated, "items": list_users()}


@router.delete("/users/{user_id}")
def admin_delete_user(user_id: int) -> dict[str, Any]:
    denied = _require_admin()
    if denied is not None:
        return denied  # type: ignore[return-value]
    try:
        ok = delete_user_and_data(user_id)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})  # type: ignore[return-value]
    if not ok:
        return JSONResponse(status_code=404, content={"detail": "User tidak ditemukan."})  # type: ignore[return-value]
    return {"deleted": True, "items": list_users()}


@router.post("/logout")
def auth_logout(response: Response) -> dict[str, bool]:
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"authenticated": False}
