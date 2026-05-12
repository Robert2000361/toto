from datetime import date, datetime
from typing import Optional
from pydantic import BaseModel


class CostMetricResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    tenant_id: str
    integration_id: Optional[str] = None
    provider: str
    service: Optional[str] = None
    region: Optional[str] = None
    amount: float
    currency: str = "USD"
    period_start: date
    period_end: date
    tags: dict = {}
    breakdown: dict = {}
    created_at: datetime


class CostSummary(BaseModel):
    total_cost: float
    currency: str = "USD"
    trend_pct: float = 0.0
    mtd_cost: float = 0.0
    forecast_eom: float = 0.0
    by_provider: dict = {}
    by_service: dict = {}
    by_region: dict = {}


class CostAnomalyResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    tenant_id: str
    service: Optional[str] = None
    expected_cost: float
    actual_cost: float
    deviation: float
    severity: str
    status: str = "open"
    detected_date: date
    description: Optional[str] = None
    created_at: datetime


class SavingActionResult(BaseModel):
    success: bool
    saving_id: str
    category: str                      # rightsizing | s3_lifecycle | reserved_instance | stop_instance
    aws_action: str                    # human-readable description of the AWS call made
    resource: Optional[str] = None
    message: str
    error: Optional[str] = None
    model_config = {"from_attributes": True}

    id: str
    tenant_id: str
    title: str
    description: Optional[str] = None
    category: Optional[str] = None
    provider: Optional[str] = None
    potential_savings: float
    currency: str = "USD"
    effort: str = "medium"
    status: str = "open"
    resource: Optional[str] = None
    recommendation: Optional[str] = None
    created_at: datetime
