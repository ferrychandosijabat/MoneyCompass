"""Money Compass FastAPI application entrypoint with WAL init, auth middleware, CORS, and PWA static serving."""

from __future__ import annotations

import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import (
    auth,
    bills,
    budgets,
    debts,
    exports,
    goals,
    ingest,
    quarantine,
    settings,
    transactions,
)
from app.cloud_sync import (
    ensure_fresh_from_turso,
    get_cloud_sync_status,
    is_turso_configured,
    pull_from_turso,
    push_to_turso,
)
from app.database import (
    get_sqlite_pragmas,
    init_db,
    reset_current_account_id,
    set_current_account_id,
)

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

_BOOT_LOCK = threading.Lock()
_BOOT_DONE = False


def _ensure_bootstrapped() -> None:
    """Guarantee SQLite init & Turso pull run once per process (even if lifespan is skipped on serverless)."""
    global _BOOT_DONE
    if _BOOT_DONE:
        return
    with _BOOT_LOCK:
        if _BOOT_DONE:
            return
        if is_turso_configured():
            try:
                pull_from_turso()
            except Exception:
                init_db()
        else:
            init_db()
        _BOOT_DONE = True


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _ensure_bootstrapped()
    yield


app = FastAPI(
    title="Money Compass API",
    version="2.0.0",
    description="Self-Hosted Multi-Device Money Manager, OCR/PDF Parser & CSV Hub",
    lifespan=lifespan,
)


@app.middleware("http")
async def serverless_bootstrap_middleware(request: Request, call_next):
    raw_acc = request.headers.get("x-account-id", "").strip()
    acc_token = None
    if raw_acc.isdigit() and int(raw_acc) > 0:
        acc_token = set_current_account_id(int(raw_acc))
    try:
        if request.url.path.startswith("/api/"):
            if os.environ.get("VERCEL"):
                _ensure_bootstrapped()
            if is_turso_configured() and request.url.path != "/api/health":
                _ensure_bootstrapped()
                is_write = request.method in ("POST", "PUT", "PATCH", "DELETE")
                try:
                    ensure_fresh_from_turso(force_check=is_write)
                except Exception:
                    pass
        return await call_next(request)
    finally:
        if acc_token is not None:
            reset_current_account_id(acc_token)

def _build_allowed_origins() -> list[str]:
    origins = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ]
    for env_name in ("VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
        raw = os.environ.get(env_name, "").strip().rstrip("/")
        if raw:
            if not raw.startswith(("http://", "https://")):
                raw = f"https://{raw}"
            if raw not in origins:
                origins.append(raw)
    extra = os.environ.get("CORS_ALLOWED_ORIGINS", "")
    for item in extra.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    return origins


app.add_middleware(
    CORSMiddleware,
    allow_origins=_build_allowed_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault(
        "Permissions-Policy", "geolocation=(), microphone=(), camera=(self)"
    )
    if request.url.path.startswith("/api/") and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "no-store"
    return response


app.middleware("http")(auth.auth_middleware)

app.include_router(auth.router)
app.include_router(transactions.router)
app.include_router(budgets.router)
app.include_router(bills.router)
app.include_router(debts.router)
app.include_router(ingest.router)
app.include_router(exports.router)
app.include_router(quarantine.router)
app.include_router(goals.router)
app.include_router(settings.router)


@app.get("/api/health", tags=["system"])
def health_check() -> dict[str, object]:
    init_db()
    return {
        "status": "ok",
        "version": "2.0.0",
        "sqlite": get_sqlite_pragmas(),
        "auth_required": bool(auth.get_configured_token()),
        "cloud_sync": get_cloud_sync_status(),
    }


@app.post("/api/cloud/sync", tags=["system"])
def trigger_cloud_sync(mode: str = "pull") -> dict[str, object]:
    if not auth.is_current_user_admin():
        raise HTTPException(
            status_code=403,
            detail="Hanya admin utama yang dapat menjalankan sinkronisasi cloud manual.",
        )
    if not is_turso_configured():
        return {
            "enabled": False,
            "message": "Turso Cloud belum dikonfigurasi (mode lokal aktif).",
            "cloud_sync": get_cloud_sync_status(),
        }
    try:
        if mode == "push":
            res = push_to_turso(force_full=True)
        else:
            res = pull_from_turso()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gagal sinkronisasi Turso: {exc}") from exc
    return {**res, "cloud_sync": get_cloud_sync_status()}


def _mount_pwa_static() -> None:
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="pwa-assets")


_mount_pwa_static()


@app.get("/{full_path:path}", include_in_schema=False)
def serve_pwa(full_path: str) -> FileResponse:
    if full_path.startswith("api"):
        raise HTTPException(status_code=404, detail="API endpoint not found.")

    if FRONTEND_DIST.is_dir():
        candidate = (FRONTEND_DIST / full_path).resolve()
        if (
            full_path
            and candidate.is_file()
            and FRONTEND_DIST.resolve() in candidate.parents
        ):
            return FileResponse(str(candidate))
        index_html = FRONTEND_DIST / "index.html"
        if index_html.is_file():
            return FileResponse(str(index_html))

    raise HTTPException(
        status_code=404,
        detail="Frontend build not found. Run `npm run build` inside frontend/.",
    )
