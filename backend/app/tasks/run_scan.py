from __future__ import annotations
"""
DevSecOps Scan Worker
=====================
Celery task that:
  1. Loads scan + repo + integration from DB
  2. Runs ScanOrchestrator (all 5 scanners)
  3. Saves Threats + Vulnerabilities to DB
  4. Updates scan status + score + AI summary
  5. Updates repository.last_scan_score
"""
import asyncio
from datetime import datetime, timezone

from app.utils.logger import logger

try:
    from app.core.celery_app import celery_app

    @celery_app.task(
        name="app.tasks.run_scan.run_security_scan",
        bind=True,
        max_retries=1,
        default_retry_delay=60,
        soft_time_limit=1800,   # 30 min max
        time_limit=2000,
    )
    def run_security_scan(self, scan_id: str):
        """Celery entry point — wraps the async implementation."""
        try:
            asyncio.run(_run_scan_async(scan_id))
        except Exception as exc:
            logger.error(f"Scan task failed for scan_id={scan_id}: {exc}")
            asyncio.run(_mark_scan_failed(scan_id, str(exc)))
            raise self.retry(exc=exc, countdown=60)

except Exception:
    # Celery not available (e.g., unit tests) — define a no-op
    pass


async def _run_scan_async(scan_id: str) -> None:
    from sqlalchemy import select
    from app.core.database import AsyncSessionLocal
    from app.models.scan import Scan, Repository
    from app.models.integration import Integration
    from app.models.threat import Threat
    from app.models.vulnerability import Vulnerability
    from app.services.scan_engine import (
        ScanOrchestrator, ResultAdapter, ScoreCalculator, AiAnalyzer
    )

    async with AsyncSessionLocal() as db:
        # ── Load scan record ──────────────────────────────────────────────────
        res  = await db.execute(select(Scan).where(Scan.id == scan_id))
        scan = res.scalar_one_or_none()
        if not scan:
            logger.error(f"Scan {scan_id} not found in DB")
            return

        # ── Load repository ───────────────────────────────────────────────────
        res  = await db.execute(select(Repository).where(Repository.id == scan.repo_id))
        repo = res.scalar_one_or_none()
        if not repo:
            await _mark_scan_failed(scan_id, "Repository record not found", db)
            return

        # ── Load integration (for tokens) ─────────────────────────────────────
        github_token = ""
        gitlab_token = ""
        if repo.integration_id:
            res         = await db.execute(select(Integration).where(Integration.id == repo.integration_id))
            integration = res.scalar_one_or_none()
            if integration:
                from app.utils.encryption import decrypt
                creds = {k: _safe_decrypt(v) for k, v in (integration.credentials or {}).items()}
                if repo.provider == "github":
                    github_token = creds.get("token") or creds.get("access_token", "")
                elif repo.provider == "gitlab":
                    gitlab_token = creds.get("token") or creds.get("access_token", "")

        # ── Update scan status → cloning ──────────────────────────────────────
        scan.status     = "cloning"
        scan.started_at = datetime.now(timezone.utc)
        await db.commit()

        try:
            # ── Run scan engine ───────────────────────────────────────────────
            scan.status = "scanning"
            await db.commit()

            orchestrator = ScanOrchestrator(
                github_token=github_token,
                gitlab_token=gitlab_token,
            )
            result = await orchestrator.run(
                clone_url      = repo.clone_url or "",
                branch         = scan.branch or repo.default_branch or "main",
                provider       = repo.provider,
                tenant_id      = scan.tenant_id,
                scan_id        = scan_id,
                repo_full_name = repo.full_name,
            )

            # ── Adapt results ─────────────────────────────────────────────────
            scan.status = "analyzing"
            await db.commit()

            threat_dicts = ResultAdapter.to_threats(
                result.findings, scan.tenant_id, scan_id, repo.full_name
            )
            vuln_dicts = ResultAdapter.to_vulnerabilities(
                result.findings, scan.tenant_id, scan_id, repo.full_name
            )

            # ── Persist Threats ───────────────────────────────────────────────
            for td in threat_dicts:
                db.add(Threat(**td))

            # ── Persist Vulnerabilities ───────────────────────────────────────
            for vd in vuln_dicts:
                db.add(Vulnerability(**vd))

            # ── Compute score ─────────────────────────────────────────────────
            security_score = ScoreCalculator.compute(result.findings)

            # ── AI summary ────────────────────────────────────────────────────
            ai_summary, ai_suggestions = await AiAnalyzer().analyze(
                repo_name = repo.full_name,
                findings  = result.findings,
                score     = security_score,
            )

            # ── Update scan record ────────────────────────────────────────────
            now = datetime.now(timezone.utc)
            scan.status         = "completed"
            scan.completed_at   = now
            scan.duration_secs  = int((now - scan.started_at).total_seconds())
            scan.scanners_run   = result.scanners_run
            scan.raw_results    = {
                k: v[:50] for k, v in result.raw_by_scanner.items()   # store max 50 raw per scanner
            }
            scan.critical_count = sum(1 for f in result.findings if f.severity == "critical")
            scan.high_count     = sum(1 for f in result.findings if f.severity == "high")
            scan.medium_count   = sum(1 for f in result.findings if f.severity == "medium")
            scan.low_count      = sum(1 for f in result.findings if f.severity == "low")
            scan.secret_count   = sum(1 for f in result.findings if f.scanner == "secrets")
            scan.misconfig_count= sum(1 for f in result.findings if f.scanner in ("cicd", "container"))
            scan.security_score = security_score
            scan.ai_summary     = ai_summary
            scan.ai_suggestions = ai_suggestions

            # ── Update repository ─────────────────────────────────────────────
            repo.last_scan_at    = now
            repo.last_scan_score = security_score

            await db.commit()
            logger.info(
                f"[scan:{scan_id}] Completed ✓ "
                f"score={security_score} findings={len(result.findings)} "
                f"threats={len(threat_dicts)} vulns={len(vuln_dicts)}"
            )

        except Exception as e:
            logger.error(f"[scan:{scan_id}] Scan execution failed: {e}", exc_info=True)
            await db.rollback()
            scan.status        = "failed"
            scan.error_message = str(e)[:1000]
            scan.completed_at  = datetime.now(timezone.utc)
            await db.commit()
            raise


async def _mark_scan_failed(scan_id: str, error: str, db=None) -> None:
    """Quick helper to mark a scan as failed, creating a new session if needed."""
    from sqlalchemy import select
    from app.models.scan import Scan

    async def _do_mark(session):
        res  = await session.execute(select(Scan).where(Scan.id == scan_id))
        scan = res.scalar_one_or_none()
        if scan:
            scan.status        = "failed"
            scan.error_message = error[:1000]
            scan.completed_at  = datetime.now(timezone.utc)
            await session.commit()

    if db:
        await _do_mark(db)
    else:
        from app.core.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            await _do_mark(session)


def _safe_decrypt(value: str) -> str:
    try:
        from app.utils.encryption import decrypt
        return decrypt(value)
    except Exception:
        return value
