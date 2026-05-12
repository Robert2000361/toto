from __future__ import annotations
"""Integration service — manages third-party integrations lifecycle."""
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.integration import Integration
from app.schemas.integration import IntegrationCreate, IntegrationUpdate, IntegrationResponse, IntegrationTestResult
from app.schemas.common import PaginatedResponse
from app.core.exceptions import NotFoundError, ConflictError
from app.utils.encryption import encrypt, decrypt
from app.utils.logger import logger
from app.services.base import BaseService

SENSITIVE_FIELDS = {"access_key", "secret_key", "token", "password", "private_key", "api_key", "webhook_secret"}


class IntegrationService(BaseService):
    async def list(
        self,
        tenant_id: str,
        page: int = 1,
        page_size: int = 20,
        type_filter: Optional[str] = None,
        status_filter: Optional[str] = None,
    ) -> PaginatedResponse:
        query = select(Integration).where(Integration.tenant_id == tenant_id)
        if type_filter:
            query = query.where(Integration.type == type_filter)
        if status_filter:
            query = query.where(Integration.status == status_filter)

        total = await self._count(query)
        query = query.order_by(Integration.created_at.desc())
        items = await self._paginate(query, page, page_size)

        return PaginatedResponse(
            data=[IntegrationResponse.model_validate(i) for i in items],
            total=total, page=page, page_size=page_size,
            pages=(total + page_size - 1) // page_size,
        )

    async def get_by_id(self, integration_id: str) -> IntegrationResponse:
        integration = await self._get_by_id(Integration, integration_id)
        return IntegrationResponse.model_validate(integration)

    async def create(self, tenant_id: str, data: IntegrationCreate) -> IntegrationResponse:
        existing = await self.db.execute(
            select(Integration).where(
                Integration.tenant_id == tenant_id,
                Integration.name == data.name,
                Integration.type == data.type,
            )
        )
        if existing.scalar_one_or_none():
            raise ConflictError(f"Integration '{data.name}' of type '{data.type}' already exists")

        encrypted_creds = self._encrypt_credentials(data.credentials)

        integration = Integration(
            tenant_id=tenant_id,
            name=data.name,
            type=data.type,
            credentials=encrypted_creds,
            config=data.config,
            status="pending",
        )
        self.db.add(integration)
        await self.db.flush()
        return IntegrationResponse.model_validate(integration)

    async def update(self, integration_id: str, data: IntegrationUpdate) -> IntegrationResponse:
        integration = await self._get_by_id(Integration, integration_id)
        update_data = data.model_dump(exclude_none=True)

        if "credentials" in update_data:
            update_data["credentials"] = self._encrypt_credentials(update_data["credentials"])

        await self._update_fields(integration, update_data)
        return IntegrationResponse.model_validate(integration)

    async def delete(self, integration_id: str) -> None:
        integration = await self._get_by_id(Integration, integration_id)
        integration.is_active = False
        integration.status = "disconnected"
        await self.db.flush()

    async def test_connection(self, integration_id: str) -> IntegrationTestResult:
        integration = await self._get_by_id(Integration, integration_id)
        creds = self._decrypt_credentials(integration.credentials)

        try:
            client = self._get_client(integration.type, {**creds, **integration.config})
            success = await client.test_connection()
            if success:
                integration.status = "connected"
                integration.error_message = None
            else:
                integration.status = "error"
                integration.error_message = "Connection test failed"
            await self.db.flush()
            return IntegrationTestResult(
                success=success,
                message="Connection successful" if success else "Connection failed",
            )
        except Exception as e:
            integration.status = "error"
            integration.error_message = str(e)
            await self.db.flush()
            return IntegrationTestResult(success=False, message=str(e))

    async def sync(self, integration_id: str) -> dict:
        integration = await self._get_by_id(Integration, integration_id)
        creds = self._decrypt_credentials(integration.credentials)

        try:
            client = self._get_client(integration.type, {**creds, **integration.config})
            result = await client.sync()
            integration.last_sync = datetime.now(timezone.utc)
            integration.status = "connected"
            await self.db.flush()
            return result
        except Exception as e:
            logger.error(f"Integration sync failed for {integration_id}: {e}")
            integration.status = "error"
            integration.error_message = str(e)
            await self.db.flush()
            raise

    def _encrypt_credentials(self, credentials: dict) -> dict:
        encrypted = {}
        for k, v in credentials.items():
            if k in SENSITIVE_FIELDS and v:
                try:
                    encrypted[k] = encrypt(str(v))
                except Exception:
                    encrypted[k] = v
            else:
                encrypted[k] = v
        return encrypted

    def _decrypt_credentials(self, credentials: dict) -> dict:
        decrypted = {}
        for k, v in credentials.items():
            if k in SENSITIVE_FIELDS and v:
                try:
                    decrypted[k] = decrypt(str(v))
                except Exception:
                    decrypted[k] = v
            else:
                decrypted[k] = v
        return decrypted

    def _get_client(self, integration_type: str, config: dict):
        if integration_type == "aws":
            from app.integrations.aws.client import AWSClient
            return AWSClient(config)
        elif integration_type == "github":
            from app.integrations.github.client import GitHubClient
            return GitHubClient(config)
        elif integration_type == "gitlab":
            from app.integrations.gitlab.client import GitLabClient
            return GitLabClient(config)
        elif integration_type == "kubernetes":
            from app.integrations.kubernetes.client import KubernetesClient
            return KubernetesClient(config)
        elif integration_type == "stripe":
            from app.integrations.stripe.client import StripeClient
            return StripeClient(config)
        else:
            from app.integrations.base import BaseIntegration

            class DummyIntegration(BaseIntegration):
                async def test_connection(self): return True
                async def sync(self): return {}

            return DummyIntegration(config)
