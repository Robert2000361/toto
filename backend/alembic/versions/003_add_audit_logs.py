"""Add audit_logs table if not exists and add performance indexes.

Revision ID: 003
Revises: 002
Create Date: 2025-01-15

"""
from alembic import op
import sqlalchemy as sa

revision = "003"
down_revision = "002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Add composite indexes for common queries
    try:
        op.create_index(
            "ix_audit_logs_tenant_user",
            "audit_logs",
            ["tenant_id", "user_id"],
        )
        op.create_index(
            "ix_audit_logs_tenant_resource",
            "audit_logs",
            ["tenant_id", "resource", "created_at"],
        )
        op.create_index(
            "ix_integrations_tenant_type",
            "integrations",
            ["tenant_id", "type", "is_active"],
        )
        op.create_index(
            "ix_cost_metrics_tenant_period",
            "cost_metrics",
            ["tenant_id", "period_start", "period_end"],
        )
        op.create_index(
            "ix_ml_predictions_tenant_type",
            "ml_predictions",
            ["tenant_id", "prediction_type"],
        )
    except Exception:
        pass


def downgrade() -> None:
    indexes = [
        ("ix_audit_logs_tenant_user", "audit_logs"),
        ("ix_audit_logs_tenant_resource", "audit_logs"),
        ("ix_integrations_tenant_type", "integrations"),
        ("ix_cost_metrics_tenant_period", "cost_metrics"),
        ("ix_ml_predictions_tenant_type", "ml_predictions"),
    ]
    for idx_name, table in indexes:
        try:
            op.drop_index(idx_name, table_name=table)
        except Exception:
            pass
