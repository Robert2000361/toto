from __future__ import annotations
"""Savings API — cost optimization opportunities and real AWS execution."""
from typing import Optional
from fastapi import APIRouter, Query
from app.api.deps import CurrentUser, AdminUser, TenantID, DBSession
from app.schemas.cost import SavingsResponse, SavingActionResult
from app.schemas.common import APIResponse
from app.services.cost_service import CostService

router = APIRouter()


@router.get("")
async def list_savings(
    current_user: CurrentUser, tenant_id: TenantID, db: DBSession,
    status: Optional[str] = Query(None),
    provider: Optional[str] = Query(None),
):
    svc = CostService(db)
    items = await svc.list_savings(tenant_id, status, provider)
    return APIResponse(data=items)


@router.get("/total")
async def get_total_savings(current_user: CurrentUser, tenant_id: TenantID, db: DBSession):
    svc = CostService(db)
    total = await svc.get_total_savings_opportunity(tenant_id)
    return APIResponse(data=total)


@router.post("/{saving_id}/apply", response_model=APIResponse[SavingActionResult])
async def apply_saving(saving_id: str, current_user: AdminUser, db: DBSession):
    """
    Apply a cost-saving recommendation by executing the real AWS API:

    - **rightsizing**       → stop EC2 → modify_instance_attribute → start
    - **s3_lifecycle**      → put_bucket_lifecycle_configuration
    - **reserved_instance** → purchase_reserved_instances_offering
    - **stop_instance**     → stop_instances (safe — not terminate)
    - **others**            → marked as applied in DB (no AWS action)

    Requires: admin or finops role.
    """
    svc = CostService(db)
    result = await svc.apply_saving(saving_id, current_user["user_id"])
    return APIResponse(data=result, message=result.message)

