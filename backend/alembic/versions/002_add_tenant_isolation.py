"""Add tenant isolation indexes and constraints.
Revision ID: 002
Revises: 001
Create Date: 2025-01-01
"""
from alembic import op
from sqlalchemy import inspect, text

revision = "002"
down_revision = "001"
branch_labels = None
depends_on = None

def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_tables = inspector.get_table_names()

    tenant_tables = [
        "users", "integrations", "pipelines", "pods",
        "threats", "vulnerabilities", "cost_metrics",
        "cost_anomalies", "savings", "alerts", "audit_logs",
        "ml_predictions", "ml_recommendations", "ml_patterns",
        "ml_correlations", "webhooks", "compliance",
    ]

    for table in tenant_tables:
        if table in existing_tables:
            cols = [c["name"] for c in inspector.get_columns(table)]
            if "tenant_id" in cols:
                existing_indexes = [i["name"] for i in inspector.get_indexes(table)]
                if f"ix_{table}_tenant_id" not in existing_indexes:
                    op.create_index(f"ix_{table}_tenant_id", table, ["tenant_id"])

    extra_indexes = [
        ("cost_metrics",     "ix_cost_metrics_period_start",  ["period_start"]),
        ("cost_metrics",     "ix_cost_metrics_provider",      ["provider"]),
        ("vulnerabilities",  "ix_vulnerabilities_severity",   ["severity", "status"]),
        ("threats",          "ix_threats_severity_status",    ["severity", "status"]),
        ("alerts",           "ix_alerts_status_severity",     ["status", "severity"]),
        ("pipelines",        "ix_pipelines_status",           ["status"]),
        ("pods",             "ix_pods_status",                ["status"]),
        ("audit_logs",       "ix_audit_logs_created_at",      ["created_at"]),
    ]

    for table, index_name, columns in extra_indexes:
        if table in existing_tables:
            cols = [c["name"] for c in inspector.get_columns(table)]
            if all(c in cols for c in columns):
                existing_indexes = [i["name"] for i in inspector.get_indexes(table)]
                if index_name not in existing_indexes:
                    op.create_index(index_name, table, columns)

def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_tables = inspector.get_table_names()

    tables = [
        "users", "integrations", "pipelines", "pods",
        "threats", "vulnerabilities", "cost_metrics",
    ]
    for table in tables:
        if table in existing_tables:
            existing_indexes = [i["name"] for i in inspector.get_indexes(table)]
            if f"ix_{table}_tenant_id" in existing_indexes:
                op.drop_index(f"ix_{table}_tenant_id", table_name=table)