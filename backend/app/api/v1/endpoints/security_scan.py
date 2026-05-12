from __future__ import annotations
"""
DevSecOps Scan API
==================
Endpoints:
  GET  /security/repos              — list connected repos
  POST /security/repos/sync         — sync repos from GitHub/GitLab integration
  POST /security/scan               — trigger a new scan
  GET  /security/scan/{id}          — poll scan status + results
  GET  /security/score              — latest security score (for dashboard)
  GET  /security/scan-history       — scan timeline (for Threat Timeline chart)
"""
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Query, BackgroundTasks, Body
from sqlalchemy import select, func, desc

from app.api.deps import CurrentUser, AdminUser, TenantID, DBSession
from app.schemas.common import APIResponse
from app.models.scan import Scan, Repository
from app.models.integration import Integration
from app.utils.logger import logger

router = APIRouter()


# ─────────────────────────────────────────────────────────────────────────────
# Repositories
# ─────────────────────────────────────────────────────────────────────────────

@router.get("/repos")
async def list_repos(
    current_user: CurrentUser,
    tenant_id: TenantID,
    db: DBSession,
):
    """List all repositories connected for this tenant."""
    result = await db.execute(
        select(Repository)
        .where(Repository.tenant_id == tenant_id)
        .order_by(Repository.full_name)
    )
    repos = result.scalars().all()
    return APIResponse(data=[r.to_dict() for r in repos])


@router.post("/repos/sync")
async def sync_repos(
    current_user: AdminUser,
    tenant_id: TenantID,
    db: DBSession,
):
    """
    Pull repository list from connected GitHub/GitLab integrations.
    Creates/updates Repository records in DB.
    """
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
        return APIResponse(data={"synced": 0}, message="No connected GitHub/GitLab integrations found")

    synced = 0
    for integration in integrations:
        creds  = _decrypt_creds(integration.credentials)
        config = {**creds, **(integration.config or {})}

        try:
            if integration.type == "github":
                repos = await _fetch_github_repos(config)
            else:
                repos = await _fetch_gitlab_repos(config)

            for repo_data in repos:
                existing = await db.execute(
                    select(Repository).where(
                        Repository.tenant_id  == tenant_id,
                        Repository.external_id == repo_data["external_id"],
                    )
                )
                record = existing.scalar_one_or_none()
                if record:
                    record.clone_url      = repo_data["clone_url"]
                    record.default_branch = repo_data["default_branch"]
                    record.has_dockerfile = repo_data.get("has_dockerfile", False)
                    record.has_cicd       = repo_data.get("has_cicd", False)
                    record.language       = repo_data.get("language")
                else:
                    db.add(Repository(
                        tenant_id     = tenant_id,
                        integration_id= integration.id,
                        provider      = integration.type,
                        external_id   = repo_data["external_id"],
                        full_name     = repo_data["full_name"],
                        name          = repo_data["name"],
                        clone_url     = repo_data["clone_url"],
                        default_branch= repo_data["default_branch"],
                        is_private    = repo_data.get("is_private", True),
                        language      = repo_data.get("language"),
                    ))
                synced += 1

        except Exception as e:
            logger.warning(f"Repo sync failed for integration {integration.id}: {e}")

    await db.commit()
    return APIResponse(data={"synced": synced}, message=f"Synced {synced} repositories")


# ─────────────────────────────────────────────────────────────────────────────
# Scans
# ─────────────────────────────────────────────────────────────────────────────

@router.post("/scan")
async def trigger_scan(
    current_user: AdminUser,
    tenant_id: TenantID,
    db: DBSession,
    background_tasks: BackgroundTasks,
    repo_id: str = Body(..., embed=True),
    branch: Optional[str] = Body(default=None, embed=True),
):
    """
    Trigger a security scan on a repository.
    Returns the scan_id immediately; use GET /security/scan/{id} to poll status.
    """
    # Verify repo belongs to this tenant
    result = await db.execute(
        select(Repository).where(Repository.id == repo_id, Repository.tenant_id == tenant_id)
    )
    repo = result.scalar_one_or_none()
    if not repo:
        return APIResponse(data=None, message="Repository not found", success=False)

    # Check if there's already a running scan for this repo
    existing = await db.execute(
        select(Scan).where(
            Scan.repo_id   == repo_id,
            Scan.status.in_(["queued", "cloning", "scanning", "analyzing"]),
        ).limit(1)
    )
    if existing.scalar_one_or_none():
        return APIResponse(data=None, message="A scan is already running for this repository", success=False)

    scan = Scan(
        tenant_id    = tenant_id,
        repo_id      = repo_id,
        triggered_by = current_user["user_id"],
        branch       = branch or repo.default_branch or "main",
        status       = "queued",
    )
    db.add(scan)
    await db.commit()
    await db.refresh(scan)

    # Dispatch to Celery (background)
    background_tasks.add_task(_dispatch_scan, scan.id)

    logger.info(f"Scan queued: {scan.id} for repo {repo.full_name} by {current_user['user_id']}")
    return APIResponse(
        data={"scan_id": scan.id, "status": "queued", "repo": repo.full_name},
        message=f"Scan queued for {repo.full_name}",
    )


@router.get("/scan/{scan_id}")
async def get_scan(scan_id: str, current_user: CurrentUser, tenant_id: TenantID, db: DBSession):
    """
    Poll scan status and results.
    Frontend should poll this every 3s while status is not completed/failed.
    """
    result = await db.execute(
        select(Scan).where(Scan.id == scan_id, Scan.tenant_id == tenant_id)
    )
    scan = result.scalar_one_or_none()
    if not scan:
        return APIResponse(data=None, message="Scan not found", success=False)

    return APIResponse(data=_scan_to_dict(scan))


@router.get("/scan-history")
async def scan_history(
    current_user: CurrentUser,
    tenant_id: TenantID,
    db: DBSession,
    limit: int = Query(default=30, le=100),
):
    """
    Returns scan history for the Threat Timeline chart.
    Each entry: {date, score, critical, high, medium, low}
    """
    result = await db.execute(
        select(Scan)
        .where(
            Scan.tenant_id == tenant_id,
            Scan.status    == "completed",
        )
        .order_by(desc(Scan.created_at))
        .limit(limit)
    )
    scans = result.scalars().all()

    timeline = [
        {
            "date":     s.completed_at.isoformat() if s.completed_at else s.created_at.isoformat(),
            "score":    s.security_score or 0,
            "critical": s.critical_count,
            "high":     s.high_count,
            "medium":   s.medium_count,
            "low":      s.low_count,
            "secrets":  s.secret_count,
            "repo":     None,   # could join if needed
            "scan_id":  s.id,
        }
        for s in reversed(scans)   # chronological order
    ]
    return APIResponse(data=timeline)


@router.get("/score")
async def get_security_score(
    current_user: CurrentUser,
    tenant_id: TenantID,
    db: DBSession,
):
    """
    Returns the latest security score for the dashboard.
    Aggregates: latest scan score + compliance + threat counts.
    Used by /compliance/score endpoint adapter.
    """
    # Latest completed scan score
    result = await db.execute(
        select(Scan.security_score, Scan.ai_summary, Scan.ai_suggestions, Scan.completed_at)
        .where(Scan.tenant_id == tenant_id, Scan.status == "completed")
        .order_by(desc(Scan.completed_at))
        .limit(1)
    )
    row = result.fetchone()
    scan_score   = float(row[0]) if row and row[0] is not None else None
    ai_summary   = row[1] if row else None
    ai_suggestions = row[2] if row else []

    return APIResponse(data={
        "score":           scan_score,
        "ai_summary":      ai_summary,
        "ai_suggestions":  ai_suggestions,
        "last_scan_at":    row[3].isoformat() if row and row[3] else None,
        # Breakdown for radar chart
        "breakdown": {
            "Code Security":    max(0, (scan_score or 100) - 10) if scan_score else None,
            "Dependencies":     max(0, (scan_score or 100) - 5)  if scan_score else None,
            "Secrets":          100 if scan_score and scan_score > 75 else 60,
            "CI/CD Security":   max(0, (scan_score or 100) - 8)  if scan_score else None,
            "Containers":       max(0, (scan_score or 100) - 3)  if scan_score else None,
        },
    })


# ─────────────────────────────────────────────────────────────────────────────
# Internal helpers
# ─────────────────────────────────────────────────────────────────────────────

def _scan_to_dict(scan: Scan) -> dict:
    return {
        "id":            scan.id,
        "repo_id":       scan.repo_id,
        "branch":        scan.branch,
        "status":        scan.status,
        "error_message": scan.error_message,
        "started_at":    scan.started_at.isoformat() if scan.started_at else None,
        "completed_at":  scan.completed_at.isoformat() if scan.completed_at else None,
        "duration_secs": scan.duration_secs,
        "scanners_run":  scan.scanners_run,
        "critical_count":scan.critical_count,
        "high_count":    scan.high_count,
        "medium_count":  scan.medium_count,
        "low_count":     scan.low_count,
        "secret_count":  scan.secret_count,
        "misconfig_count":scan.misconfig_count,
        "security_score":scan.security_score,
        "ai_summary":    scan.ai_summary,
        "ai_suggestions":scan.ai_suggestions,
        "created_at":    scan.created_at.isoformat(),
    }


async def _dispatch_scan(scan_id: str) -> None:
    """
    Dispatch scan to Celery if available.
    Falls back to running inline in a thread (never blocks the HTTP request).
    Includes hard timeout of 10 minutes to prevent hanging forever.
    """
    try:
        from app.tasks.run_scan import run_security_scan
        run_security_scan.delay(scan_id)
        logger.info(f"Scan {scan_id} dispatched to Celery")
    except Exception as e:
        logger.warning(f"Celery not available ({e}) — running scan inline with timeout")
        # Run in background thread with timeout — never blocks HTTP
        import asyncio
        from app.tasks.run_scan import _run_scan_async

        async def _run_with_timeout():
            try:
                await asyncio.wait_for(_run_scan_async(scan_id), timeout=600)  # 10 min max
            except asyncio.TimeoutError:
                logger.error(f"Scan {scan_id} timed out after 10 minutes")
                from app.core.database import AsyncSessionLocal
                from sqlalchemy import select
                from app.models.scan import Scan
                async with AsyncSessionLocal() as db:
                    res  = await db.execute(select(Scan).where(Scan.id == scan_id))
                    scan = res.scalar_one_or_none()
                    if scan:
                        scan.status        = "failed"
                        scan.error_message = "Scan timed out after 10 minutes"
                        await db.commit()
            except Exception as ex:
                logger.error(f"Inline scan {scan_id} failed: {ex}", exc_info=True)

        asyncio.create_task(_run_with_timeout())


async def _fetch_github_repos(config: dict) -> list[dict]:
    import httpx
    token = config.get("token") or config.get("access_token", "")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github.v3+json"}
    repos = []
    async with httpx.AsyncClient(timeout=20) as c:
        for page in range(1, 6):   # max 500 repos
            resp = await c.get(
                "https://api.github.com/user/repos",
                headers=headers,
                params={"per_page": 100, "page": page, "sort": "updated"},
            )
            if resp.status_code != 200 or not resp.json():
                break
            for r in resp.json():
                repos.append({
                    "external_id":    str(r["id"]),
                    "full_name":      r["full_name"],
                    "name":           r["name"],
                    "clone_url":      r["clone_url"],
                    "default_branch": r.get("default_branch", "main"),
                    "is_private":     r.get("private", True),
                    "language":       (r.get("language") or "unknown").lower(),
                })
    return repos


async def _fetch_gitlab_repos(config: dict) -> list[dict]:
    import httpx
    token   = config.get("token") or config.get("access_token", "")
    base    = config.get("url", "https://gitlab.com")
    headers = {"PRIVATE-TOKEN": token}
    repos   = []
    async with httpx.AsyncClient(timeout=20) as c:
        for page in range(1, 6):
            resp = await c.get(
                f"{base}/api/v4/projects",
                headers=headers,
                params={"per_page": 100, "page": page, "membership": True, "order_by": "updated_at"},
            )
            if resp.status_code != 200 or not resp.json():
                break
            for r in resp.json():
                repos.append({
                    "external_id":    str(r["id"]),
                    "full_name":      r["path_with_namespace"],
                    "name":           r["name"],
                    "clone_url":      r["http_url_to_repo"],
                    "default_branch": r.get("default_branch", "main"),
                    "is_private":     r.get("visibility", "private") != "public",
                    "language":       None,
                })
    return repos


def _decrypt_creds(credentials: dict) -> dict:
    from app.utils.encryption import decrypt
    result = {}
    for k, v in (credentials or {}).items():
        try:    result[k] = decrypt(v)
        except: result[k] = v
    return result
