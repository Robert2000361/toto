from __future__ import annotations
"""Cost service — manages cloud cost metrics, anomalies, and savings opportunities."""
from datetime import datetime, date, timezone, timedelta
from typing import Optional
from sqlalchemy import select, func, and_
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.cost_metric import CostMetric
from app.models.cost_anomaly import CostAnomaly
from app.models.savings import Savings
from app.schemas.cost import CostMetricResponse, CostSummary, CostAnomalyResponse, SavingsResponse, SavingActionResult
from app.schemas.common import PaginatedResponse
from app.core.exceptions import NotFoundError, IntegrationError, ValidationError
from app.services.base import BaseService
from app.utils.logger import logger


class CostService(BaseService):
    async def list_metrics(
        self,
        tenant_id: str,
        page: int = 1,
        page_size: int = 20,
        provider: Optional[str] = None,
        service: Optional[str] = None,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
    ) -> PaginatedResponse:
        query = select(CostMetric).where(CostMetric.tenant_id == tenant_id)
        if provider:
            query = query.where(CostMetric.provider == provider)
        if service:
            query = query.where(CostMetric.service.ilike(f"%{service}%"))
        if start_date:
            query = query.where(CostMetric.period_start >= start_date)
        if end_date:
            query = query.where(CostMetric.period_end <= end_date)

        total = await self._count(query)
        query = query.order_by(CostMetric.period_start.desc())
        items = await self._paginate(query, page, page_size)

        return PaginatedResponse(
            data=[CostMetricResponse.model_validate(i) for i in items],
            total=total, page=page, page_size=page_size,
            pages=(total + page_size - 1) // page_size,
        )

    async def get_summary(self, tenant_id: str) -> CostSummary:
        now = datetime.now(timezone.utc)
        current_month_start = date(now.year, now.month, 1)
        prev_month_start = date(now.year, now.month - 1 if now.month > 1 else 12, 1)

        total_result = await self.db.execute(
            select(func.sum(CostMetric.amount)).where(CostMetric.tenant_id == tenant_id)
        )
        mtd_result = await self.db.execute(
            select(func.sum(CostMetric.amount)).where(
                CostMetric.tenant_id == tenant_id,
                CostMetric.period_start >= current_month_start,
            )
        )
        prev_month_result = await self.db.execute(
            select(func.sum(CostMetric.amount)).where(
                CostMetric.tenant_id == tenant_id,
                CostMetric.period_start >= prev_month_start,
                CostMetric.period_start < current_month_start,
            )
        )

        total = float(total_result.scalar() or 0)
        mtd = float(mtd_result.scalar() or 0)
        prev_month = float(prev_month_result.scalar() or 0)

        days_elapsed = now.day
        days_in_month = 30
        forecast = (mtd / days_elapsed * days_in_month) if days_elapsed > 0 else 0

        trend_pct = 0.0
        if prev_month > 0:
            trend_pct = ((mtd - prev_month) / prev_month) * 100

        by_provider_result = await self.db.execute(
            select(CostMetric.provider, func.sum(CostMetric.amount))
            .where(CostMetric.tenant_id == tenant_id)
            .group_by(CostMetric.provider)
        )
        by_provider = {row[0]: float(row[1]) for row in by_provider_result.fetchall() if row[0]}

        return CostSummary(
            total_cost=round(total, 2),
            mtd_cost=round(mtd, 2),
            forecast_eom=round(forecast, 2),
            trend_pct=round(trend_pct, 1),
            by_provider=by_provider,
        )

    async def list_anomalies(
        self, tenant_id: str, status: Optional[str] = None, severity: Optional[str] = None
    ) -> list[CostAnomalyResponse]:
        query = select(CostAnomaly).where(CostAnomaly.tenant_id == tenant_id)
        if status:
            query = query.where(CostAnomaly.status == status)
        if severity:
            query = query.where(CostAnomaly.severity == severity)
        query = query.order_by(CostAnomaly.detected_date.desc())
        result = await self.db.execute(query)
        return [CostAnomalyResponse.model_validate(i) for i in result.scalars().all()]

    async def list_savings(
        self, tenant_id: str, status: Optional[str] = None, provider: Optional[str] = None
    ) -> list[SavingsResponse]:
        query = select(Savings).where(Savings.tenant_id == tenant_id)
        if status:
            query = query.where(Savings.status == status)
        if provider:
            query = query.where(Savings.provider == provider)
        query = query.order_by(Savings.potential_savings.desc())
        result = await self.db.execute(query)
        return [SavingsResponse.model_validate(i) for i in result.scalars().all()]

    async def get_total_savings_opportunity(self, tenant_id: str) -> dict:
        result = await self.db.execute(
            select(func.sum(Savings.potential_savings)).where(
                Savings.tenant_id == tenant_id, Savings.status == "open"
            )
        )
        total = float(result.scalar() or 0)
        return {"total_potential_savings": round(total, 2), "currency": "USD"}

    async def apply_saving(self, saving_id: str, applied_by: str) -> SavingActionResult:
        """
        Apply a cost-saving recommendation by executing the real AWS API call.

        Category routing:
          rightsizing      → CostExplorer.apply_rightsizing()   (stop, resize, start EC2)
          s3_lifecycle     → CostExplorer.apply_s3_lifecycle()  (put_bucket_lifecycle_configuration)
          reserved_instance→ CostExplorer.purchase_reserved_instance()
          stop_instance    → CostExplorer.stop_unused_instance()
          others           → DB-only status update (with warning log)
        """
        saving = await self._get_by_id(Savings, saving_id)

        if saving.status in ("applied", "dismissed"):
            raise ValidationError(
                f"Saving is already '{saving.status}' — cannot apply again",
                field="status",
            )

        category   = (saving.category or "").lower()
        resource   = saving.resource or ""
        aws_result = None

        # Find active AWS integration for this tenant
        integration = await self._find_aws_integration(saving.tenant_id)
        if not integration:
            logger.warning(
                f"No active AWS integration for tenant {saving.tenant_id} — "
                "applying saving in DB only"
            )
        else:
            creds  = {k: self._safe_decrypt(v) for k, v in (integration.credentials or {}).items()}
            config = {**creds, **(integration.config or {})}
            region = config.get("region", "us-east-1")

            from app.integrations.aws.cost_explorer import CostExplorer
            ce = CostExplorer(config)

            if category == "rightsizing":
                # resource = "i-0abc123  m5.large→t3.medium"  or just the instance id
                # recommended_type is stored in recommendation field or parsed from resource
                recommended_type = self._parse_recommended_type(saving)
                aws_result = await ce.apply_rightsizing(resource, recommended_type, region)

            elif category == "s3_lifecycle":
                # resource = bucket name or ARN
                bucket = resource.split(":::")[-1].split("/")[0]
                aws_result = await ce.apply_s3_lifecycle(bucket)

            elif category == "reserved_instance":
                # resource = offering_id stored during sync
                offering_id = (saving.metadata_ or {}).get("offering_id") or resource
                instance_count = (saving.metadata_ or {}).get("instance_count", 1)
                aws_result = await ce.purchase_reserved_instance(offering_id, instance_count, region)

            elif category in ("stop_instance", "underutilized"):
                aws_result = await ce.stop_unused_instance(resource, region)

            else:
                # Unknown category — log and fall through to DB-only
                logger.warning(
                    f"Unknown saving category '{category}' for saving {saving_id} — "
                    "marking as applied without AWS action"
                )

        # Check AWS result
        if aws_result and not aws_result["success"]:
            raise IntegrationError(
                "AWS",
                aws_result.get("error", "AWS action failed"),
            )

        # Update DB
        saving.status     = "applied"
        saving.updated_at = datetime.now(timezone.utc)
        await self.db.flush()

        # Build human-readable AWS action description
        aws_action = self._describe_aws_action(category, resource, saving)

        await self._write_audit(
            tenant_id  = saving.tenant_id,
            user_id    = applied_by,
            action     = "saving.apply",
            resource   = "saving",
            resource_id= saving_id,
            details    = {
                "title":       saving.title,
                "category":    category,
                "provider":    saving.provider,
                "resource":    resource,
                "savings_usd": saving.potential_savings,
                "aws_action":  aws_action,
                "aws_synced":  aws_result is not None and aws_result.get("success"),
            },
        )

        logger.info(
            f"[audit] saving.apply '{saving.title}' by {applied_by} "
            f"(${saving.potential_savings}/mo, aws_synced={aws_result is not None})"
        )
        return SavingActionResult(
            success    = True,
            saving_id  = saving_id,
            category   = category,
            aws_action = aws_action,
            resource   = resource,
            message    = (
                f"Saving applied: {aws_action}"
                if aws_result
                else f"Marked as applied (no AWS integration connected)"
            ),
        )

    def _parse_recommended_type(self, saving: Savings) -> str:
        """Extract target instance type from saving metadata or recommendation text."""
        meta = getattr(saving, "metadata_", None) or {}
        if meta.get("recommended_type"):
            return meta["recommended_type"]
        # Try to parse from recommendation text like "Downsize to t3.medium"
        import re
        rec = saving.recommendation or saving.title or ""
        match = re.search(r"\b([a-z]\d+[a-z]*\.[a-z0-9]+)\b", rec)
        return match.group(1) if match else "t3.medium"

    @staticmethod
    def _describe_aws_action(category: str, resource: str, saving) -> str:
        category = (category or "").lower()
        short_resource = resource.split("/")[-1][:30] if resource else "—"
        if category == "rightsizing":
            return f"EC2 instance {short_resource} resized to recommended type"
        if category == "s3_lifecycle":
            return f"S3 lifecycle policy applied to bucket {short_resource}"
        if category == "reserved_instance":
            return f"Reserved Instance purchased for {short_resource}"
        if category in ("stop_instance", "underutilized"):
            return f"EC2 instance {short_resource} stopped"
        return f"Saving marked as applied (category: {category})"

    async def _find_aws_integration(self, tenant_id: str):
        from app.models.integration import Integration
        result = await self.db.execute(
            select(Integration).where(
                Integration.tenant_id == tenant_id,
                Integration.type      == "aws",
                Integration.is_active == True,
                Integration.status    == "connected",
            ).limit(1)
        )
        return result.scalar_one_or_none()

    @staticmethod
    def _safe_decrypt(value: str) -> str:
        try:
            from app.utils.encryption import decrypt
            return decrypt(value)
        except Exception:
            return value

    async def _write_audit(
        self, tenant_id: str, user_id: str, action: str,
        resource: str, resource_id: str, details: dict, status: str = "success",
    ) -> None:
        try:
            from app.models.audit_log import AuditLog
            self.db.add(AuditLog(
                tenant_id=tenant_id, user_id=user_id, action=action,
                resource=resource, resource_id=resource_id,
                details=details, status=status,
            ))
            await self.db.flush()
        except Exception as e:
            logger.warning(f"Audit log write failed (non-fatal): {e}")
