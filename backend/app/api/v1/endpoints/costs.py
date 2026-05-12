from __future__ import annotations
"""Costs API — cloud cost metrics, summaries, and anomaly detection."""
from typing import Optional
from datetime import date
from fastapi import APIRouter, Query
from app.api.deps import CurrentUser, TenantID, DBSession
from app.schemas.cost import CostMetricResponse, CostSummary, CostAnomalyResponse
from app.schemas.common import APIResponse, PaginatedResponse
from app.services.cost_service import CostService

router = APIRouter()


@router.get("", response_model=APIResponse[PaginatedResponse])
async def list_cost_metrics(
    current_user: CurrentUser, tenant_id: TenantID, db: DBSession,
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    provider: Optional[str] = Query(None),
    service: Optional[str] = Query(None),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
):
    svc = CostService(db)
    result = await svc.list_metrics(tenant_id, page, page_size, provider, service, start_date, end_date)
    return APIResponse(data=result)


@router.get("/summary", response_model=APIResponse[CostSummary])
async def get_cost_summary(current_user: CurrentUser, tenant_id: TenantID, db: DBSession):
    svc = CostService(db)
    summary = await svc.get_summary(tenant_id)
    return APIResponse(data=summary)


@router.get("/anomalies")
async def list_anomalies(
    current_user: CurrentUser, tenant_id: TenantID, db: DBSession,
    status: Optional[str] = Query(None),
    severity: Optional[str] = Query(None),
):
    svc = CostService(db)
    anomalies = await svc.list_anomalies(tenant_id, status, severity)
    return APIResponse(data=anomalies)
