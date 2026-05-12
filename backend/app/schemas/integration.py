from datetime import datetime
from typing import Optional, Any
from pydantic import BaseModel


class IntegrationCreate(BaseModel):
    name: str
    type: str
    credentials: dict = {}
    config: dict = {}


class IntegrationUpdate(BaseModel):
    name: Optional[str] = None
    credentials: Optional[dict] = None
    config: Optional[dict] = None
    is_active: Optional[bool] = None
    status: Optional[str] = None   # allow frontend to set connected/disconnected
    token: Optional[str] = None    # convenience alias — moved into credentials automatically


class IntegrationResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    tenant_id: str
    name: str
    type: str
    status: str
    is_active: bool
    last_sync: Optional[datetime] = None
    error_message: Optional[str] = None
    config: dict = {}
    created_at: datetime
    updated_at: datetime


class IntegrationTestResult(BaseModel):
    success: bool
    message: str
    details: Optional[Any] = None


class IntegrationSyncResult(BaseModel):
    integration_id: str
    synced_at: datetime
    records_synced: int = 0
    errors: list[str] = []
