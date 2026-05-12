'use strict';

const BASE = 'https://api.github.com';

async function ghFetch(token, path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...options.headers,
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub API ${res.status}`);
  }
  return res.json();
}

// List repos the token has access to
async function listRepos(token) {
  const data = await ghFetch(token, '/user/repos?per_page=100&sort=updated&type=all');
  return data.map(r => ({
    id: String(r.id),
    name: r.name,
    full_name: r.full_name,
    private: r.private,
    default_branch: r.default_branch,
    language: r.language,
    updated_at: r.updated_at,
    html_url: r.html_url,
    description: r.description,
  }));
}

// List workflow runs for a repo (GitHub Actions pipelines)
async function listWorkflowRuns(token, fullName, options = {}) {
  const { per_page = 30, branch, status } = options;
  let qs = `?per_page=${per_page}`;
  if (branch) qs += `&branch=${branch}`;
  if (status) qs += `&status=${status}`;

  const data = await ghFetch(token, `/repos/${fullName}/actions/runs${qs}`);
  return (data.workflow_runs || []).map(mapRun);
}

function mapRun(run) {
  const statusMap = {
    completed: run.conclusion === 'success' ? 'success'
             : run.conclusion === 'failure' ? 'failed'
             : run.conclusion === 'cancelled' ? 'cancelled'
             : run.conclusion || 'completed',
    in_progress: 'running',
    queued: 'queued',
    requested: 'queued',
    waiting: 'queued',
  };
  const duration = run.updated_at && run.created_at
    ? Math.round((new Date(run.updated_at) - new Date(run.created_at)) / 1000)
    : undefined;

  return {
    id: String(run.id),
    name: run.name || run.display_title || `Run #${run.run_number}`,
    repository: run.repository?.full_name || '',
    branch: run.head_branch || '',
    commit_sha: run.head_sha?.slice(0, 7),
    commit_message: run.display_title || run.head_commit?.message?.split('\n')[0] || '',
    author: run.actor?.login || run.head_commit?.author?.name || '',
    status: statusMap[run.status] || run.status || 'unknown',
    duration,
    logs_url: run.html_url,
    started_at: run.created_at,
    finished_at: run.updated_at,
  };
}

// Get workflow run jobs (stages)
async function getRunJobs(token, fullName, runId) {
  const data = await ghFetch(token, `/repos/${fullName}/actions/runs/${runId}/jobs`);
  return (data.jobs || []).map(job => ({
    id: String(job.id),
    name: job.name,
    stage: job.name,
    status: mapJobStatus(job.conclusion, job.status),
    duration: job.completed_at && job.started_at
      ? Math.round((new Date(job.completed_at) - new Date(job.started_at)) / 1000)
      : undefined,
    web_url: job.html_url,
    steps: (job.steps || []).map(s => ({
      name: s.name,
      status: mapJobStatus(s.conclusion, s.status),
      number: s.number,
    })),
  }));
}

function mapJobStatus(conclusion, status) {
  if (status === 'completed') {
    if (conclusion === 'success') return 'success';
    if (conclusion === 'failure') return 'failed';
    if (conclusion === 'cancelled') return 'cancelled';
    if (conclusion === 'skipped') return 'skipped';
    return conclusion || 'completed';
  }
  if (status === 'in_progress') return 'running';
  if (status === 'queued') return 'queued';
  return status || 'unknown';
}

// Re-run a workflow run
async function rerunWorkflow(token, fullName, runId) {
  await ghFetch(token, `/repos/${fullName}/actions/runs/${runId}/rerun`, { method: 'POST' });
  return { message: 'Re-run triggered', runId };
}

// Re-run failed jobs only
async function rerunFailedJobs(token, fullName, runId) {
  await ghFetch(token, `/repos/${fullName}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' });
  return { message: 'Re-run failed jobs triggered', runId };
}

// Cancel a workflow run
async function cancelWorkflowRun(token, fullName, runId) {
  await ghFetch(token, `/repos/${fullName}/actions/runs/${runId}/cancel`, { method: 'POST' });
  return { message: 'Cancellation requested', runId };
}

// Get authenticated user info
async function getAuthUser(token) {
  return ghFetch(token, '/user');
}

// Get file contents (for security scanning)
async function getFileContent(token, fullName, filePath, ref = 'HEAD') {
  try {
    const data = await ghFetch(token, `/repos/${fullName}/contents/${filePath}?ref=${ref}`);
    if (data.encoding === 'base64') {
      return Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8');
    }
    return data.content || '';
  } catch {
    return null;
  }
}

// List repository tree (files)
async function getRepoTree(token, fullName, ref = 'HEAD') {
  try {
    const data = await ghFetch(token, `/repos/${fullName}/git/trees/${ref}?recursive=1`);
    return (data.tree || []).filter(f => f.type === 'blob').map(f => f.path);
  } catch {
    return [];
  }
}

// Get deployment history
async function listDeployments(token, fullName) {
  try {
    const data = await ghFetch(token, `/repos/${fullName}/deployments?per_page=30`);
    return (data || []).map(d => ({
      id: String(d.id),
      version: d.sha?.slice(0, 7) || d.ref || '',
      environment: d.environment || 'production',
      status: 'success',
      timestamp: d.created_at,
      triggeredBy: d.creator?.login || '',
      ref: d.ref,
      description: d.description || '',
    }));
  } catch {
    return [];
  }
}

module.exports = {
  listRepos, listWorkflowRuns, getRunJobs,
  rerunWorkflow, rerunFailedJobs, cancelWorkflowRun,
  getAuthUser, getFileContent, getRepoTree, listDeployments,
};
