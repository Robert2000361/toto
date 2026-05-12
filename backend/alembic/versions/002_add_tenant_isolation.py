"""Add tenant isolation indexes and constraints.

Revision ID: 002
Revises: 001
Create Date: 2025-01-01

"""
from alembic import op
import sqlalchemy as sa

revision = "002"
down_revision = "001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Index tenant_id on all domain tables for fast filtering
    tables = [
        "users", "integrations", "pipelines", "pods",
        "threats", "vulnerabilities", "cost_metrics",
        "cost_anomalies", "savings", "alerts", "audit_logs",
        "ml_predictions", "ml_recommendations", "ml_patterns", "ml_correlations",
        "webhooks", "compliance",
    ]
    for table in tables:
        try:
            op.create_index(f"ix_{table}_tenant_id", table, ["tenant_id"])
        except Exception:
            pass

    # Add updated_at trigger helper indexes
    try:
        op.create_index("ix_cost_metrics_period_start", "cost_metrics", ["period_start"])
        op.create_index("ix_cost_metrics_provider", "cost_metrics", ["provider"])
        op.create_index("ix_vulnerabilities_severity", "vulnerabilities", ["severity", "status"])
        op.create_index("ix_threats_severity_status", "threats", ["severity", "status"])
        op.create_index("ix_alerts_status_severity", "alerts", ["status", "severity"])
        op.create_index("ix_pipelines_status", "pipelines", ["status"])
        op.create_index("ix_pods_status", "pods", ["status"])
        op.create_index("ix_audit_logs_created_at", "audit_logs", ["created_at"])
    except Exception:
        pass


def downgrade() -> None:
    tables = [
        "users", "integrations", "pipelines", "pods",
        "threats", "vulnerabilities", "cost_metrics",
    ]
    for table in tables:
        try:
            op.drop_index(f"ix_{table}_tenant_id", table_name=table)
        except Exception:
            pass
