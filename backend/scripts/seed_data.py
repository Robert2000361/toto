#!/usr/bin/env python3
"""Seed database with demo data for development and staging environments.

Usage:
    python scripts/seed_data.py [--tenant-id existing-tenant-id]
"""
import asyncio
import sys
import os
from datetime import datetime, timezone, timedelta, date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


async def seed_data(tenant_id: str = None) -> None:
    from app.core.database import AsyncSessionLocal
    from app.models.tenant import Tenant
    from app.models.user import User
    from app.models.integration import Integration
    from app.models.pipeline import Pipeline
    from app.models.pod import Pod
    from app.models.threat import Threat
    from app.models.vulnerability import Vulnerability
    from app.models.cost_metric import CostMetric
    from app.models.alert import Alert
    from app.core.security import hash_password
    from sqlalchemy import select
    import random

    async with AsyncSessionLocal() as db:
        # ── Idempotency guard — skip if already seeded ────────────────────────
        existing = await db.execute(
            select(User).where(User.email == "admin@demo.com")
        )
        if existing.scalar_one_or_none():
            print("⏭️  Demo data already exists — skipping seed")
            return

        if tenant_id:
            r = await db.execute(select(Tenant).where(Tenant.id == tenant_id))
            tenant = r.scalar_one_or_none()
            if not tenant:
                print(f"ERROR: Tenant {tenant_id} not found")
                sys.exit(1)
        else:
            tenant = Tenant(name="Demo Organization", slug="demo", plan="professional", is_active=True)
            db.add(tenant)
            await db.flush()

            admin = User(
                tenant_id=tenant.id, email="admin@demo.com", username="demo_admin",
                full_name="Demo Admin", hashed_password=hash_password("demo123!"), role="admin",
                is_active=True, is_verified=True,
            )
            viewer = User(
                tenant_id=tenant.id, email="viewer@demo.com", username="demo_viewer",
                full_name="Demo Viewer", hashed_password=hash_password("demo123!"), role="viewer",
                is_active=True, is_verified=True,
            )
            db.add_all([admin, viewer])

        # Integrations
        for int_type, int_name in [("aws", "AWS Production"), ("github", "GitHub"), ("kubernetes", "K8s Cluster")]:
            db.add(Integration(tenant_id=tenant.id, name=int_name, type=int_type,
                               status="connected", is_active=True, credentials={}, config={}))
        await db.flush()

        # Pipelines
        statuses = ["success", "success", "success", "failed", "running"]
        for i in range(20):
            db.add(Pipeline(
                tenant_id=tenant.id, name=f"Build {i+1}", repository=f"org/repo-{(i%3)+1}",
                branch="main", status=random.choice(statuses), duration=random.randint(60, 600),
                triggered_by="github_actions",
            ))

        # Pods
        pod_statuses = ["Running", "Running", "Running", "Pending", "Failed"]
        for i in range(15):
            db.add(Pod(
                tenant_id=tenant.id, name=f"app-pod-{i+1}", namespace="production",
                cluster="prod-cluster", status=random.choice(pod_statuses),
                cpu_limit=1.0, cpu_usage=random.uniform(0.1, 0.9),
                memory_limit=512 * 1024 * 1024, memory_usage=random.randint(100 * 1024 * 1024, 450 * 1024 * 1024),
                restart_count=random.randint(0, 8),
            ))

        # Cost metrics (last 6 months)
        for i in range(6):
            month_start = date.today().replace(day=1) - timedelta(days=i * 30)
            db.add(CostMetric(
                tenant_id=tenant.id, provider="aws", service="EC2",
                amount=round(random.uniform(1000, 5000), 2), currency="USD",
                period_start=month_start,
                period_end=month_start.replace(day=28),
            ))

        # Threats
        severities = ["critical", "high", "medium", "low"]
        for i in range(10):
            db.add(Threat(
                tenant_id=tenant.id, title=f"Security Event {i+1}", severity=random.choice(severities),
                category="network", status="open", source="falco",
                description="Suspicious activity detected in production namespace",
            ))

        # Vulnerabilities
        for i in range(15):
            db.add(Vulnerability(
                tenant_id=tenant.id, cve_id=f"CVE-2024-{1000+i}",
                title=f"Vulnerability {i+1}", severity=random.choice(severities),
                status="open", package_name=f"pkg-{i%5}", package_version="1.0.0", fixed_version="1.0.1",
                cvss_score=round(random.uniform(4.0, 10.0), 1),
            ))

        # Alerts
        for i in range(8):
            db.add(Alert(
                tenant_id=tenant.id, title=f"Alert {i+1}", severity=random.choice(["critical", "high", "medium"]),
                category="security", status="active", is_read=i > 3,
                fired_at=datetime.now(timezone.utc) - timedelta(hours=i * 2),
            ))


        # ML Patterns
        from app.models.ml_pattern import MLPattern
        from app.models.ml_recommendation import MLRecommendation
        from app.models.ml_correlation import MLCorrelation
        from app.models.cost_anomaly import CostAnomaly
        from app.models.savings import Savings

        pattern_types = ["periodic_spike", "resource_leak", "cost_drift", "traffic_anomaly"]
        for i in range(8):
            db.add(MLPattern(
                tenant_id=tenant.id,
                name=f"Pattern-{i+1}",
                pattern_type=random.choice(pattern_types),
                description=f"Anomalous behavior detected with {85+i}% confidence in production cluster",
                confidence=round(85 + random.randint(0, 14), 1),
                frequency=random.choice(["hourly", "daily", "weekly"]),
                data={"services": [f"service-{i%3+1}"], "impact": random.choice(["Performance", "Cost", "Security"])},
            ))

        for i in range(5):
            db.add(MLRecommendation(
                tenant_id=tenant.id,
                title=f"Optimization Opportunity {i+1}",
                description=f"Apply this recommendation to reduce costs by {10+i*5}% or improve performance",
                category=random.choice(["Cost", "Performance", "Security", "Reliability"]),
                priority=random.randint(1, 5),
                confidence=round(80 + random.randint(0, 19), 1),
                impact=random.choice(["high", "medium", "low"]),
                effort=random.choice(["low", "medium", "high"]),
                status="pending",
                action=f"Enable auto-scaling and right-size resources for service-{i+1}",
            ))

        for i in range(6):
            db.add(MLCorrelation(
                tenant_id=tenant.id,
                metric_a=random.choice(["cpu_usage", "memory_usage", "request_rate", "disk_io"]),
                metric_b=random.choice(["latency", "error_rate", "cost", "throughput"]),
                correlation_score=round(random.uniform(0.3, 0.98), 2),
                method="pearson",
                insight=f"Strong correlation detected — consider optimizing together",
                data_points={"n": random.randint(100, 10000)},
            ))

        # Cost Anomalies
        for i in range(4):
            exp = round(random.uniform(500, 3000), 2)
            act = round(exp * (1 + random.uniform(0.2, 0.8)), 2)
            db.add(CostAnomaly(
                tenant_id=tenant.id,
                service=random.choice(["EC2", "S3", "RDS", "CloudFront"]),
                description=f"Cost spike: {round((act-exp)/exp*100)}% above expected baseline",
                expected_cost=exp,
                actual_cost=act,
                deviation=round((act - exp) / exp * 100, 1),
                severity=random.choice(["high", "medium"]),
                status=random.choice(["open", "investigating", "resolved"]),
                detected_date=date.today(),
            ))

        for i in range(5):
            db.add(Savings(
                tenant_id=tenant.id,
                title=f"Savings Opportunity {i+1}",
                description=f"Optimize cloud resource usage to reduce monthly costs",
                category=random.choice(["Compute", "Storage", "Network", "Database"]),
                provider=random.choice(["aws", "gcp", "azure"]),
                potential_savings=round(random.uniform(200, 2000), 2),
                effort=random.choice(["low", "medium"]),
                status="open",
                recommendation="Review and apply optimization to reduce spend",
            ))

        await db.commit()
        print(f"\n✓ Seed data created for tenant: {tenant.name} (ID: {tenant.id})")
        print("  Admin: admin@demo.com / demo123!")
        print("  Viewer: viewer@demo.com / demo123!")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Seed UniOps demo data")
    parser.add_argument("--tenant-id", default=None, help="Existing tenant ID to seed into")
    args = parser.parse_args()
    asyncio.run(seed_data(args.tenant_id))
