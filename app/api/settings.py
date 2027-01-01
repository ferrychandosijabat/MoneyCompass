"""FastAPI endpoints for multi-account management and app configuration preferences."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.api.auth import verify_active_user_secret
from app.database import (
    create_account,
    delete_account,
    fetch_accounts,
    get_preferences,
    reorder_accounts,
    reset_user_financial_data,
    update_account,
    update_preferences,
)

router = APIRouter(prefix="/api", tags=["settings"])


class AccountCreateRequest(BaseModel):
    name: str
    is_default: bool = False


class AccountUpdateRequest(BaseModel):
    name: str | None = None
    is_default: bool | None = None
    sort_order: int | None = None


class ReorderIdsRequest(BaseModel):
    ordered_ids: list[int]


class ResetDataRequest(BaseModel):
    scope: str = "account"  # "account" | "all"
    account_id: int | None = None
    reset_wallet_balances: bool = True
    mode: str = "standard"  # "standard" | "transactions_only" | "full"
    current_secret: str = ""


@router.get("/accounts")
def list_accounts_endpoint() -> dict[str, Any]:
    items = fetch_accounts()
    return {"items": items, "count": len(items)}


@router.post("/accounts")
def create_account_endpoint(payload: AccountCreateRequest) -> dict[str, Any]:
    try:
        item = create_account(payload.name, is_default=payload.is_default)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": item, "items": fetch_accounts()}


@router.put("/accounts/reorder")
def reorder_accounts_endpoint(payload: ReorderIdsRequest) -> dict[str, Any]:
    reorder_accounts(payload.ordered_ids)
    return {"items": fetch_accounts()}


@router.put("/accounts/{account_id}")
def update_account_endpoint(account_id: int, payload: AccountUpdateRequest) -> dict[str, Any]:
    item = update_account(
        account_id,
        name=payload.name,
        is_default=payload.is_default,
        sort_order=payload.sort_order,
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"item": item, "items": fetch_accounts()}


@router.delete("/accounts/{account_id}")
def delete_account_endpoint(account_id: int) -> dict[str, Any]:
    try:
        ok = delete_account(account_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"deleted": True, "items": fetch_accounts()}


@router.get("/settings/preferences")
def get_preferences_endpoint() -> dict[str, Any]:
    return get_preferences()


@router.put("/settings/preferences")
def update_preferences_endpoint(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        return update_preferences(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/settings/reset-data")
def reset_data_endpoint(payload: ResetDataRequest) -> dict[str, Any]:
    if not verify_active_user_secret(payload.current_secret):
        raise HTTPException(status_code=401, detail="PIN / Password saat ini salah.")
    try:
        counts = reset_user_financial_data(
            scope=payload.scope,
            account_id=payload.account_id,
            reset_wallet_balances=payload.reset_wallet_balances,
            mode=payload.mode,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"reset": True, "counts": counts}
