from __future__ import annotations
"""Sync cloud costs from AWS — works both as Celery task and direct async call."""
import asyncio
from datetime import datetime, timezone, timedelta, date
from sqlalchemy import select
from app.utils.logger import logger


# ── Celery task (used when Redis available) ───────────────────────────────────
try:
    from app.core.celery_app import celery_app

    @celery_app.task(
        name="app.tasks.sync_costs.sync_cloud_costs",
        bind=True, max_retries=3, default_retry_delay=300, soft_time_limit=600,
    )
    def sync_cloud_costs(self):
        try:
            asyncio.run(sync_aws_costs_async())
            logger.info("Cost sync completed")
        except Exception as exc:
            logger.error(f"Cost sync failed: {exc}")
            raise self.retry(exc=exc, countdown=60 * (self.request.retries + 1))
except Exception:
    pass   # Celery not available in dev mode


# ── Core async function ───────────────────────────────────────────────────────
async def sync_aws_costs_async(tenant_id: str | None = None) -> dict:
    """
    Sync real AWS costs into the database.
    Called by: Celery task, background task on startup, or manual /sync endpoint.
    """
    from app.core.database import AsyncSessionLocal
    from app.models.integration import Integration
    from app.models.cost_metric import CostMetric
    from app.models.cost_anomaly import CostAnomaly
    from app.models.savings import Savings
    from app.utils.encryption import decrypt

    summary = {"integrations": 0, "cost_records": 0, "anomalies": 0, "savings": 0}

    async with AsyncSessionLocal() as db:
        query = select(Integration).where(
            Integration.is_active == True,
            Integration.status == "connected",
            Integration.type == "aws",
        )
        if tenant_id:
            query = query.where(Integration.tenant_id == tenant_id)

        result = await db.execute(query)
        integrations = result.scalars().all()
        logger.info(f"Syncing AWS costs for {len(integrations)} integrations")

        for integration in integrations:
            try:
                creds = _decrypt_creds(integration.credentials)
                config = {**creds, **integration.config}

                from app.integrations.aws.cost_explorer import CostExplorer
                from app.integrations.aws.security_hub import SecurityHub

                explorer = CostExplorer(config)

                # ── 1. Costs by service ───────────────────────────────────
                cost_items = await explorer.get_costs_by_service(months=3)
                for item in cost_items:
                    await _upsert_cost_metric(db, integration, item)
                    summary["cost_records"] += 1

                # ── 2. Cost anomalies ─────────────────────────────────────
                anomaly_items = await explorer.get_cost_anomalies()
                for item in anomaly_items:
                    await _upsert_anomaly(db, integration, item)
                    summary["anomalies"] += 1

                # ── 3. Savings: rightsizing + reserved instances ───────────
                rightsizing = await explorer.get_rightsizing_recommendations()
                ri_recs = await explorer.get_reserved_instance_recommendations()

                for r in rightsizing:
                    if r["monthly_savings"] > 0:
                        await _upsert_saving(db, integration, {
                            "title": f"Rightsize {r['current_type']} → {r['recommended_type']}",
                            "description": f"EC2 instance {r['resource_id']} can be rightsized",
                            "category": "Compute",
                            "potential_savings": r["monthly_savings"],
                            "effort": "low",
                            "resource": r["resource_id"],
                            "recommendation": f"Change instance type from {r['current_type']} to {r['recommended_type']}",
                        })
                        summary["savings"] += 1

                for r in ri_recs:
                    if r["monthly_savings"] > 0:
                        await _upsert_saving(db, integration, {
                            "title": f"Reserved Instance: {r['instance_type']} in {r['region']}",
                            "description": "Switch to Reserved Instance for 1-year commitment",
                            "category": "Compute",
                            "potential_savings": r["monthly_savings"],
                            "effort": "low",
                            "resource": f"{r['instance_type']}/{r['region']}",
                            "recommendation": "Purchase 1-year No Upfront Reserved Instance",
                        })
                        summary["savings"] += 1

                integration.last_sync = datetime.now(timezone.utc)
                await db.commit()
                summary["integrations"] += 1
                logger.info(f"AWS cost sync done for {integration.name}: {summary}")

            except Exception as e:
                logger.error(f"Failed to sync AWS costs for integration {integration.id}: {e}")
                await db.rollback()

    return summary


# ── Helpers ───────────────────────────────────────────────────────────────────
async def _upsert_cost_metric(db, integration, item: dict):
    from app.models.cost_metric import CostMetric

    try:
        period_start = date.fromisoformat(item["period"][:10])
        if period_start.month == 12:
            period_end = date(period_start.year + 1, 1, 1) - timedelta(days=1)
        else:
            period_end = date(period_start.year, period_start.month + 1, 1) - timedelta(days=1)
    except (ValueError, KeyError):
        return

    existing = await db.execute(
        select(CostMetric).where(
            CostMetric.tenant_id == integration.tenant_id,
            CostMetric.integration_id == integration.id,
            CostMetric.period_start == period_start,
            CostMetric.service == item.get("service", "total"),
            CostMetric.provider == "aws",
        )
    )
    metric = existing.scalar_one_or_none()
    if metric:
        metric.amount = item["amount"]
        metric.updated_at = datetime.now(timezone.utc)
    else:
        db.add(CostMetric(
            tenant_id=integration.tenant_id,
            integration_id=integration.id,
            provider="aws",
            service=item.get("service", "total"),
            region=item.get("region", ""),
            amount=item["amount"],
            currency=item.get("unit", "USD"),
            period_start=period_start,
            period_end=period_end,
        ))


async def _upsert_anomaly(db, integration, item: dict):
    from app.models.cost_anomaly import CostAnomaly

    existing = await db.execute(
        select(CostAnomaly).where(
            CostAnomaly.tenant_id == integration.tenant_id,
            CostAnomaly.description.contains(item.get("anomaly_id", "___NONE___")),
        )
    )
    if existing.scalar_one_or_none():
        return

    try:
        detected = date.fromisoformat(item["start_date"][:10])
    except (ValueError, KeyError):
        detected = date.today()

    anomaly = CostAnomaly(
        tenant_id=integration.tenant_id,
        service=item.get("service", "Unknown"),
        description=f"AWS anomaly {item.get('anomaly_id', '')} — {item.get('service', '')}",
        expected_cost=item.get("expected", 0),
        actual_cost=item.get("actual", 0),
        deviation=round(
            ((item.get("actual", 0) - item.get("expected", 1)) / max(item.get("expected", 1), 0.01)) * 100, 1
        ),
        severity=item.get("severity", "medium"),
        status=item.get("status", "open"),
        detected_date=detected,
    )
    db.add(anomaly)
    await db.flush()   # populate anomaly.id before publishing

    # ── Publish COST_ANOMALY_DETECTED to the event bus (non-blocking) ─────────
    await _fire_anomaly_event(
        tenant_id=str(integration.tenant_id),
        anomaly_id=str(anomaly.id),
        service=anomaly.service,
        severity=anomaly.severity,
        actual_cost=float(anomaly.actual_cost or 0),
        expected_cost=float(anomaly.expected_cost or 0),
        deviation_pct=float(anomaly.deviation or 0),
    )


async def _fire_anomaly_event(
    tenant_id: str,
    anomaly_id: str,
    service: str,
    severity: str,
    actual_cost: float,
    expected_cost: float,
    deviation_pct: float,
) -> None:
    """
    Publish COST_ANOMALY_DETECTED to the Redis event bus.

    Design principles:
    - Runs AFTER db.flush() so anomaly.id is always populated.
    - Non-blocking: awaited but swallows all exceptions so a Redis failure
      never aborts the cost sync that called it.
    - Uses structured payload that ML service and WebSocket consumers can
      parse without knowing the DB schema.
    - Logs a WARNING (not ERROR) on failure — Redis outage is observable
      but should not page the on-call engineer for a cost sync task.
    """
    try:
        from app.events.bus import event_bus
        from app.events.events import EventType
        from app.api.v1.websocket.manager import ws_manager
        from app.api.v1.websocket.events import WSEventType

        # ── 1. Publish to Redis pub/sub (for ML listener + other subscribers)
        await event_bus.publish(
            EventType.COST_ANOMALY_DETECTED,
            payload={
                "anomaly_id":   anomaly_id,
                "service":      service,
                "severity":     severity,
                "actual_cost":  actual_cost,
                "expected_cost":expected_cost,
                "deviation_pct":deviation_pct,
            },
            tenant_id=tenant_id,
        )

        # ── 2. Push directly to connected WebSocket clients (live UI update)
        sent = await ws_manager.send_to_tenant(tenant_id, {
            "event": WSEventType.COST_ANOMALY,
            "data": {
                "anomaly_id":   anomaly_id,
                "service":      service,
                "severity":     severity,
                "actual_cost":  actual_cost,
                "expected_cost":expected_cost,
                "deviation_pct":deviation_pct,
            },
        })
        logger.info(
            f"[EventBus] COST_ANOMALY_DETECTED published — "
            f"tenant={tenant_id[:8]} service={service} severity={severity} "
            f"deviation={deviation_pct:.1f}% ws_clients={sent}"
        )
    except Exception as exc:
        # Non-fatal: Redis may be temporarily unavailable.
        # The anomaly record is already committed to PostgreSQL.
        logger.warning(
            f"[EventBus] COST_ANOMALY_DETECTED publish failed (non-fatal) — "
            f"tenant={tenant_id[:8]} service={service}: {exc}"
        )


async def _upsert_saving(db, integration, item: dict):
    from app.models.savings import Savings

    existing = await db.execute(
        select(Savings).where(
            Savings.tenant_id == integration.tenant_id,
            Savings.title == item["title"],
            Savings.status == "open",
        )
    )
    if existing.scalar_one_or_none():
        return

    db.add(Savings(
        tenant_id=integration.tenant_id,
        title=item["title"],
        description=item.get("description", ""),
        category=item.get("category", "Compute"),
        provider="aws",
        potential_savings=item.get("potential_savings", 0),
        effort=item.get("effort", "low"),
        status="open",
        resource=item.get("resource"),
        recommendation=item.get("recommendation"),
    ))


def _decrypt_creds(credentials: dict) -> dict:
    from app.utils.encryption import decrypt
    result = {}
    SENSITIVE = {"access_key", "secret_key", "token", "password", "private_key", "api_key"}
    for k, v in credentials.items():
        if k in SENSITIVE and v:
            try:
                result[k] = decrypt(str(v))
            except Exception:
                result[k] = v
        else:
            result[k] = v
    # Normalize key names
    if "access_key" in result and "access_key_id" not in result:
        result["access_key_id"] = result.pop("access_key")
    if "secret_key" in result and "secret_access_key" not in result:
        result["secret_access_key"] = result.pop("secret_key")
    return result
