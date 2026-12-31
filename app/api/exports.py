"""FastAPI endpoints for reference CSV, JSON, XLSX, HTML, and full ZIP backup exports."""

from __future__ import annotations

import json
from datetime import datetime

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, Response

from app.api.auth import is_current_user_admin
from app.core.export_service import (
    export_full_backup_zip,
    export_json_snapshot,
    export_monthly_html,
    export_monthly_xlsx,
    export_reference_csv,
    restore_json_snapshot,
)

MAX_RESTORE_JSON_BYTES = 25 * 1024 * 1024

router = APIRouter(prefix="/api/exports", tags=["exports"])


@router.get("/csv")
def download_csv(
    start_dt: str | None = Query(default=None),
    end_dt: str | None = Query(default=None),
    wallet: str | None = Query(default=None),
) -> Response:
    csv_text, filename = export_reference_csv(
        start_dt=start_dt, end_dt=end_dt, wallet=wallet
    )
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/json")
def download_json() -> JSONResponse:
    snapshot = export_json_snapshot()
    filename = f"money_compass_snapshot_{datetime.now().strftime('%Y_%m_%d_%H_%M_%S')}.json"
    return JSONResponse(
        content=snapshot,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/xlsx")
def download_xlsx(month: str | None = Query(default=None)) -> Response:
    mk = month or datetime.now().strftime("%Y-%m")
    try:
        xlsx_bytes = export_monthly_xlsx(mk)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    filename = f"MoneyCompass_Summary_{mk}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/html")
def download_html(month: str | None = Query(default=None)) -> HTMLResponse:
    mk = month or datetime.now().strftime("%Y-%m")
    try:
        html_str = export_monthly_html(mk)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    filename = f"MoneyCompass_Summary_{mk}.html"
    return HTMLResponse(
        content=html_str,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/backup.zip")
def download_backup_zip() -> Response:
    if not is_current_user_admin():
        raise HTTPException(
            status_code=403,
            detail="Hanya admin utama yang dapat mengunduh full database backup (.zip). Gunakan JSON Snapshot atau CSV.",
        )
    zip_bytes = export_full_backup_zip()
    filename = f"money_compass_backup_{datetime.now().strftime('%Y_%m_%d_%H_%M_%S')}.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/restore")
async def restore_snapshot(
    file: UploadFile = File(...),
    replace_all: bool = Query(default=False),
) -> dict[str, object]:
    raw = await file.read(MAX_RESTORE_JSON_BYTES + 1)
    if len(raw) > MAX_RESTORE_JSON_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Ukuran file snapshot JSON melebihi batas maksimum (25 MB).",
        )
    try:
        payload = json.loads(raw.decode("utf-8-sig"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"File JSON tidak valid: {exc}") from exc
    try:
        counts = restore_json_snapshot(payload, replace_all=replace_all)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"restored": True, "counts": counts}
