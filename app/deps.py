"""Shared FastAPI dependencies (previously duplicated across route modules)."""
from __future__ import annotations

from fastapi import Header, HTTPException

from .config import ADMIN_TOKENS
from .db import SessionLocal


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def require_admin(x_admin_token: str = Header(..., alias="X-Admin-Token")) -> str:
    if x_admin_token not in ADMIN_TOKENS:
        raise HTTPException(status_code=401, detail="Invalid admin token")
    return x_admin_token
