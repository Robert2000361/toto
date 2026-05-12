from __future__ import annotations
"""Integrations API — manage third-party service connections."""
from typing import Optional
from fastapi import APIRouter, Query, BackgroundTasks, status
from app.api.deps import CurrentUser, AdminUser, TenantID, DBSession
from app.schemas.integration import IntegrationCreate, IntegrationUpdate, IntegrationResponse, IntegrationTestResult
from app.schemas.common import APIResponse, PaginatedResponse
from app.services.integration_service import IntegrationService

router = APIRouter()


@router.get("", response_model=APIResponse[PaginatedResponse])
async def list_integrations(
    current_user: CurrentUser, tenant_id: TenantID, db: DBSession,
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    type_filter: Optional[str] = Query(None, alias="type"),
    status_filter: Optional[str] = Query(None, alias="status"),
):
    svc = IntegrationService(db)
    result = await svc.list(tenant_id, page, page_size, type_filter, status_filter)
    return APIResponse(data=result)


@router.get("/{integration_id}", response_model=APIResponse[IntegrationResponse])
async def get_integration(integration_id: str, current_user: CurrentUser, db: DBSession):
    svc = IntegrationService(db)
    item = await svc.get_by_id(integration_id)
    return APIResponse(data=item)


@router.post("", response_model=APIResponse[IntegrationResponse], status_code=status.HTTP_201_CREATED)
async def create_integration(
    data: IntegrationCreate, current_user: AdminUser,
    tenant_id: TenantID, db: DBSession,
    background_tasks: BackgroundTasks,
):
    svc = IntegrationService(db)
    item = await svc.create(tenant_id, data)

    # Auto-test connection after creation
    background_tasks.add_task(_background_test_and_sync, item.id, data.type, tenant_id)
    return APIResponse(data=item, message="Integration created — testing connection in background")


@router.put("/{integration_id}", response_model=APIResponse[IntegrationResponse])
async def update_integration(
    integration_id: str, data: IntegrationUpdate,
    current_user: AdminUser, db: DBSession,
    background_tasks: BackgroundTasks,
):
    svc = IntegrationService(db)

    # If a bare `token` was sent, fold it into credentials
    update_data = data.model_dump(exclude_none=True)
    if "token" in update_data:
        update_data.setdefault("credentials", {})["token"] = update_data.pop("token")

    # Apply status directly on the model (IntegrationService.update excludes unknown fields)
    from app.models.integration import Integration as IntegrationModel
    from sqlalchemy import select as sa_select
    result = await db.execute(sa_select(IntegrationModel).where(IntegrationModel.id == integration_id))
    intg = result.scalar_one_or_none()
    if intg and "status" in update_data:
        intg.status = update_data.pop("status")
    if intg and "is_active" in update_data:
        intg.is_active = update_data.pop("is_active")

    from pydantic import BaseModel as _BM
    class _PartialUpdate(_BM):
        credentials: dict | None = None
        name: str | None = None
        config: dict | None = None
    partial = _PartialUpdate(**{k: v for k, v in update_data.items() if k in ("credentials", "name", "config")})
    item = await svc.update(integration_id, partial)

    # If just connected a git provider, auto-sync repos for DevSecOps scanner
    if intg and intg.status == "connected" and intg.type in ("github", "gitlab"):
        background_tasks.add_task(_background_sync_repos, intg.tenant_id)

    return APIResponse(data=item)


# PATCH is identical to PUT — many REST clients default to PATCH for partial updates
@router.patch("/{integration_id}", response_model=APIResponse[IntegrationResponse])
async def patch_integration(
    integration_id: str, data: IntegrationUpdate,
    current_user: AdminUser, db: DBSession,
    background_tasks: BackgroundTasks,
):
    return await update_integration(integration_id, data, current_user, db, background_tasks)


@router.delete("/{integration_id}", status_code=status.HTTP_200_OK)
async def delete_integration(integration_id: str, current_user: AdminUser, db: DBSession):
    svc = IntegrationService(db)
    await svc.delete(integration_id)
    return APIResponse(message="Integration disconnected")


@router.post("/{integration_id}/test", response_model=APIResponse[IntegrationTestResult])
async def test_integration(integration_id: str, current_user: CurrentUser, db: DBSession):
    svc = IntegrationService(db)
    result = await svc.test_connection(integration_id)
    return APIResponse(data=result)


@router.post("/{integration_id}/sync")
async def sync_integration(
    integration_id: str, current_user: AdminUser,
    db: DBSession, background_tasks: BackgroundTasks,
):
    """Trigger a manual sync — runs in background, returns immediately."""
    svc = IntegrationService(db)
    integration = await svc.get_by_id(integration_id)

    background_tasks.add_task(_background_sync, integration_id, integration.type)
    return APIResponse(data={"integration_id": integration_id, "status": "syncing"}, message="Sync started in background")


# ── Background helpers ────────────────────────────────────────────────────────

async def _background_test_and_sync(integration_id: str, integration_type: str, tenant_id: str):
    """Test connection then trigger initial sync."""
    from app.core.database import AsyncSessionLocal
    from app.models.integration import Integration
    from sqlalchemy import select

    async with AsyncSessionLocal() as db:
        result = await db.execute(select(Integration).where(Integration.id == integration_id))
        integration = result.scalar_one_or_none()
        if not integration:
            return

        from app.services.integration_service import IntegrationService
        svc = IntegrationService(db)
        test_result = await svc.test_connection(integration_id)

        if test_result.success:
            await db.commit()
            # Trigger real data sync
            await _background_sync(integration_id, integration_type)


async def _background_sync(integration_id: str, integration_type: str):
    """Run the appropriate sync based on integration type."""
    from app.utils.logger import logger

    logger.info(f"Background sync started: {integration_type} / {integration_id}")
    try:
        if integration_type == "aws":
            from app.tasks.sync_costs import sync_aws_costs_async
            from app.tasks.sync_security import sync_aws_security_async
            cost_result = await sync_aws_costs_async()
            sec_result  = await sync_aws_security_async()
            logger.info(f"AWS sync done: costs={cost_result}, security={sec_result}")

        elif integration_type == "kubernetes":
            # 1. Full snapshot sync first
            from app.tasks.sync_pods import _sync_pods
            await _sync_pods()
            # 2. Then start persistent real-time watcher
            from app.core.database import AsyncSessionLocal
            from app.models.integration import Integration
            from app.utils.encryption import decrypt
            from sqlalchemy import select
            async with AsyncSessionLocal() as db:
                r = await db.execute(select(Integration).where(Integration.id == integration_id))
                intg = r.scalar_one_or_none()
            if intg:
                creds = {k: (lambda v, k=k: (decrypt(v) if k in {"access_key","secret_key","token","kubeconfig"} else v))(v) for k, v in (intg.credentials or {}).items()}
                config = {**creds, **(intg.config or {})}
                from app.integrations.kubernetes.watcher import start_watcher
                await start_watcher(intg.tenant_id, integration_id, config, intg.name)

        elif integration_type in ("github", "gitlab"):
            from app.tasks.sync_pipelines import _sync_pipelines
            await _sync_pipelines()

    except Exception as e:
        logger.error(f"Background sync failed for {integration_id}: {e}")


@router.post("/aws/connect")
async def connect_aws(
    current_user: AdminUser, tenant_id: TenantID, db: DBSession,
    background_tasks: BackgroundTasks,
    access_key_id: str = Query(...),
    secret_access_key: str = Query(...),
    region: str = Query(default="us-east-1"),
    name: str = Query(default="AWS Production"),
):
    """
    Shortcut: connect AWS with access keys.
    Tests connection immediately, then syncs costs + security in background.
    """
    from app.schemas.integration import IntegrationCreate
    data = IntegrationCreate(
        name=name,
        type="aws",
        credentials={"access_key": access_key_id, "secret_key": secret_access_key},
        config={"region": region},
    )
    svc = IntegrationService(db)
    item = await svc.create(tenant_id, data)

    # Test + sync in background
    background_tasks.add_task(_background_test_and_sync, item.id, "aws", tenant_id)

    return APIResponse(
        data={"integration_id": item.id, "status": "connecting"},
        message="AWS integration created — testing connection and syncing data in background",
    )


async def _background_sync_repos(tenant_id: str) -> None:
    """
    After a GitHub/GitLab integration is connected/updated,
    pull the repository list into the DB so the DevSecOps scanner can use them.
    Mirrors the logic in security_scan.py::sync_repos but called as a background task.
    """
    from app.utils.logger import logger
    from app.core.database import AsyncSessionLocal
    from app.models.integration import Integration
    from app.models.scan import Repository
    from sqlalchemy import select

    logger.info(f"Auto-syncing repos for tenant {tenant_id}")
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(
                select(Integration).where(
                    Integration.tenant_id == tenant_id,
                    Integration.is_active == True,
                    Integration.status    == "connected",
                    Integration.type.in_(["github", "gitlab"]),
                )
            )
            integrations = result.scalars().all()
            if not integrations:
                logger.warning(f"No active git integrations found for tenant {tenant_id}")
                return

            from app.api.v1.endpoints.security_scan import (
                _fetch_github_repos, _fetch_gitlab_repos, _decrypt_creds
            )

            synced = 0
            for integration in integrations:
                creds  = _decrypt_creds(integration.credentials or {})
                config = {**creds, **(integration.config or {})}
                try:
                    if integration.type == "github":
                        repos = await _fetch_github_repos(config)
                    else:
                        repos = await _fetch_gitlab_repos(config)

                    for repo_data in repos:
                        existing = await db.execute(
                            select(Repository).where(
                                Repository.tenant_id   == tenant_id,
                                Repository.external_id == repo_data["external_id"],
                            )
                        )
                        record = existing.scalar_one_or_none()
                        if record:
                            record.clone_url      = repo_data["clone_url"]
                            record.default_branch = repo_data["default_branch"]
                        else:
                            db.add(Repository(
                                tenant_id      = tenant_id,
                                integration_id = integration.id,
                                provider       = integration.type,
                                external_id    = repo_data["external_id"],
                                full_name      = repo_data["full_name"],
                                name           = repo_data["name"],
                                clone_url      = repo_data["clone_url"],
                                default_branch = repo_data["default_branch"],
                                is_private     = repo_data.get("is_private", True),
                                language       = repo_data.get("language"),
                            ))
                        synced += 1

                except Exception as e:
                    logger.warning(f"Repo sync failed for integration {integration.id}: {e}")

            await db.commit()
            logger.info(f"Auto repo sync done: {synced} repos for tenant {tenant_id}")

    except Exception as e:
        logger.error(f"_background_sync_repos failed: {e}")
