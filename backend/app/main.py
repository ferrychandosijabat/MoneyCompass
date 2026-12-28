"""Re-export Money Compass FastAPI app from app.api.main for PRD path compatibility."""

from app.api.main import app

__all__ = ["app"]
