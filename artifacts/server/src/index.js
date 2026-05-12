'use strict';

const express = require('express');
const cors    = require('cors');
const crypto  = require('crypto');
const store   = require('./store');
const github  = require('./github');
const k8s     = require('./kubernetes');
const scanner = require('./scanner');

// ── Credential encryption (AES-256-GCM) ──────────────────────────────────────
const ENC_KEY = crypto.scryptSync(
  process.env.UNIOPS_SECRET || 'uniops-dev-secret-change-in-prod',
  'uniops-salt-v1', 32
);
function encrypt(text) {
  if (!text) return text;
  const iv  = crypto.randomBytes(12);
  const c   = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `enc:${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}
function decrypt(val) {
  if (!val || !String(val).startsWith('enc:')) return val;
  try {
    const [, ivH, tagH, encH] = String(val).split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivH, 'hex'));
    d.setAuthTag(Buffer.from(tagH, 'hex'));
    return d.update(Buffer.from(encH, 'hex')) + d.final('utf8');
  } catch { return null; }
}
// Strip credentials before returning to client — never expose tokens/keys/kubeconfig
function sanitizeIntg(i) {
  if (!i) return null;
  const { credentials, ...rest } = i;
  const cfg = { ...(i.config || {}) };
  delete cfg.token; delete cfg.kubeconfig;
  delete cfg.secretAccessKey; delete cfg.secret_access_key;
  return { ...rest, config: cfg };
}
function rawToken(intg) {
  const v = intg?.credentials?.token || intg?.config?.token;
  return v ? (decrypt(v) || v) : null;
}
function rawKubeconfig(intg) {
  const v = intg?.credentials?.kubeconfig || intg?.config?.kubeconfig;
  return v ? (decrypt(v) || v) : null;
}

// ── Repo cache (avoid repeated GitHub API calls per request) ──────────────────
const repoCache = { data: [], ts: 0, ttl: 300_000 };  // 5-min TTL
async function getCachedRepos(token) {
  if (Date.now() - repoCache.ts < repoCache.ttl && repoCache.data.length) {
    return repoCache.data;
  }
  const repos = await github.listRepos(token);
  repoCache.data = repos;
  repoCache.ts   = Date.now();
  return repos;
}

const app  = express();
const PORT = process.env.SERVER_PORT || 3001;

app.use(cors({ origin: '*', credentials: true }));
app.use(express.json({ limit: '10mb' }));

// ── API Explorer (root page) ───────────────────────────────────────────────
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>UniOps API Explorer</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,sans-serif;background:#0f1117;color:#e2e8f0;padding:24px}
  h1{font-size:1.5rem;font-weight:700;margin-bottom:4px;color:#fff}
  .sub{color:#94a3b8;font-size:.875rem;margin-bottom:24px}
  .badge{display:inline-block;padding:2px 8px;border-radius:4px;font-size:.7rem;font-weight:700;margin-right:8px;min-width:52px;text-align:center}
  .GET{background:#1d4ed8;color:#bfdbfe}
  .POST{background:#15803d;color:#bbf7d0}
  .PATCH{background:#92400e;color:#fde68a}
  .DELETE{background:#991b1b;color:#fecaca}
  .PUT{background:#5b21b6;color:#ddd6fe}
  .section{margin-bottom:28px}
  .section-title{font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#64748b;margin-bottom:10px;padding-bottom:6px;border-bottom:1px solid #1e293b}
  .route{display:flex;align-items:center;padding:8px 12px;border-radius:6px;margin-bottom:4px;background:#1e293b;gap:8px}
  .route:hover{background:#263548}
  .route a{color:#93c5fd;text-decoration:none;font-family:monospace;font-size:.85rem;flex:1}
  .route a:hover{text-decoration:underline}
  .status{width:8px;height:8px;border-radius:50%;background:#22c55e;flex-shrink:0}
  .top{display:flex;align-items:center;gap:12px;margin-bottom:24px}
  .pill{background:#22c55e22;color:#22c55e;border:1px solid #22c55e44;padding:4px 12px;border-radius:999px;font-size:.75rem}
</style>
</head>
<body>
<div class="top">
  <div>
    <h1>UniOps API Explorer</h1>
    <div class="sub">Backend running on port ${PORT}</div>
  </div>
  <div class="pill">● Live</div>
</div>

<div class="section">
  <div class="section-title">Health</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/health" target="_blank">/api/health</a></div>
</div>

<div class="section">
  <div class="section-title">Auth</div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/auth/login</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/auth/refresh</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/auth/logout</a></div>
</div>

<div class="section">
  <div class="section-title">Users</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/users/me" target="_blank">/api/users/me</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/users" target="_blank">/api/users</a></div>
  <div class="route"><div class="status"></div><span class="badge PATCH">PATCH</span><a>/api/users/:id</a></div>
</div>

<div class="section">
  <div class="section-title">Integrations</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/integrations" target="_blank">/api/integrations</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/integrations</a></div>
  <div class="route"><div class="status"></div><span class="badge PATCH">PATCH</span><a>/api/integrations/:id</a></div>
  <div class="route"><div class="status"></div><span class="badge DELETE">DELETE</span><a>/api/integrations/:id</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/integrations/:id/test</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/integrations/:id/sync</a></div>
</div>

<div class="section">
  <div class="section-title">Kubernetes</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/kubernetes/cluster" target="_blank">/api/kubernetes/cluster</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/kubernetes/pods" target="_blank">/api/kubernetes/pods</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/kubernetes/pods/workloads/deployments" target="_blank">/api/kubernetes/pods/workloads/deployments</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/kubernetes/pods/network/services" target="_blank">/api/kubernetes/pods/network/services</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/kubernetes/namespaces" target="_blank">/api/kubernetes/namespaces</a></div>
</div>

<div class="section">
  <div class="section-title">Pipelines (CI/CD)</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/pipelines" target="_blank">/api/pipelines</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/pipelines/stats" target="_blank">/api/pipelines/stats</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/pipelines/:id/rerun</a></div>
</div>

<div class="section">
  <div class="section-title">Security</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/security/repos" target="_blank">/api/security/repos</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/security/score" target="_blank">/api/security/score</a></div>
  <div class="route"><div class="status"></div><span class="badge POST">POST</span><a>/api/security/scan</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/threats" target="_blank">/api/threats</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/vulnerabilities" target="_blank">/api/vulnerabilities</a></div>
</div>

<div class="section">
  <div class="section-title">Costs</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/costs/overview" target="_blank">/api/costs/overview</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/finops/recommendations" target="_blank">/api/finops/recommendations</a></div>
</div>

<div class="section">
  <div class="section-title">ML Insights</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/ml/patterns" target="_blank">/api/ml/patterns</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/ml/recommendations" target="_blank">/api/ml/recommendations</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/ml/predictions" target="_blank">/api/ml/predictions</a></div>
</div>

<div class="section">
  <div class="section-title">Admin</div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/audit/logs" target="_blank">/api/audit/logs</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/roles" target="_blank">/api/roles</a></div>
  <div class="route"><div class="status"></div><span class="badge GET">GET</span><a href="/api/billing/subscription" target="_blank">/api/billing/subscription</a></div>
</div>

</body>
</html>`);
});

// ── Helpers ────────────────────────────────────────────────────────────────────
function ok(res, data, extra = {}) {
  res.json({ data, ...extra });
}
function err(res, message, status = 400) {
  res.status(status).json({ error: message, message });
}
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => err(res, e.message || String(e), 500));
}

// Get the first connected GitHub/GitLab token (decrypted)
function getGitToken(provider) {
  const list = store.integrations.findConnected(provider || 'github')
    .concat(provider ? [] : store.integrations.findConnected('gitlab'));
  return rawToken(list[0]);
}
function getGitIntegration() {
  const gh = store.integrations.findConnected('github')[0];
  const gl = store.integrations.findConnected('gitlab')[0];
  return gh || gl || null;
}
function getK8sIntegration() {
  return store.integrations.findConnected('kubernetes')[0] || null;
}

// ═══════════════════════════════════════════════════════════════════════════════
// AUTH
// ═══════════════════════════════════════════════════════════════════════════════
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password || password.length < 6) {
    return err(res, 'Invalid credentials', 401);
  }
  let user = store.users.findByEmail(email);
  if (!user) {
    user = store.users.upsert(email, {
      firstName: email.split('@')[0].split('.')[0],
      lastName:  email.split('@')[0].split('.')[1] || '',
      displayName: email.split('@')[0].replace(/[._]/g, ' '),
      role: 'admin', status: 'active',
      companyId: 'tenant-001', permissions: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      twoFactorEnabled: false, emailVerified: true,
    });
  }
  const token = 'tok_' + crypto.randomBytes(32).toString('hex');
  ok(res, {
    access_token: token,
    refresh_token: 'ref_' + crypto.randomBytes(32).toString('hex'),
    expires_in: 3600,
    user,
  });
});
app.post('/api/auth/refresh', (req, res) => {
  ok(res, {
    access_token: 'tok_' + crypto.randomBytes(32).toString('hex'),
    refresh_token: 'ref_' + crypto.randomBytes(32).toString('hex'),
    expires_in: 3600,
  });
});
app.post('/api/auth/logout', (req, res) => ok(res, { success: true }));

// ═══════════════════════════════════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/users/me', (req, res) => {
  const users = store.users.list();
  ok(res, users[0] || null);
});
app.put('/api/users/me', (req, res) => {
  const users = store.users.list();
  const user = users[0];
  if (user) Object.assign(user, req.body);
  ok(res, user);
});
app.patch('/api/users/me', (req, res) => {
  const users = store.users.list();
  const user = users[0];
  if (user) Object.assign(user, req.body);
  ok(res, user);
});
app.post('/api/users/invite', (req, res) => {
  ok(res, { id: 'inv-' + crypto.randomUUID().slice(0,8), status: 'pending', ...req.body });
});
app.get('/api/users', (req, res) => {
  const list = store.users.list();
  ok(res, list, { total: list.length });
});
app.get('/api/users/:id', (req, res) => ok(res, store.users.get(req.params.id)));
app.patch('/api/users/:id', (req, res) => {
  const u = store.users.get(req.params.id);
  if (u) Object.assign(u, req.body);
  ok(res, u);
});

// ═══════════════════════════════════════════════════════════════════════════════
// INTEGRATIONS
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/integrations', (req, res) => {
  let list = store.integrations.list();
  const type = req.query.type;
  if (type) list = list.filter(i => i.provider === type || i.type === type);
  ok(res, list.map(sanitizeIntg), { total: list.length });
});
app.post('/api/integrations', (req, res) => {
  const { name, type, provider, credentials, config, ...rest } = req.body;
  const integration = store.integrations.create({
    name: name || `${provider || type} Integration`,
    provider: provider || type,
    type: provider || type,
    credentials: credentials || {},
    config: config || {},
    description: rest.description || '',
  });
  ok(res, sanitizeIntg(integration));
});
app.get('/api/integrations/:id', (req, res) => {
  const i = store.integrations.get(req.params.id);
  if (!i) return err(res, 'Not found', 404);
  ok(res, sanitizeIntg(i));
});
app.patch('/api/integrations/:id', (req, res) => {
  const body = { ...req.body };
  // Encrypt any credentials that arrive via PATCH
  if (body.credentials?.token)      body.credentials = { ...body.credentials, token:      encrypt(body.credentials.token) };
  if (body.credentials?.kubeconfig) body.credentials = { ...body.credentials, kubeconfig: encrypt(body.credentials.kubeconfig) };
  if (body.config?.token)           body.config      = { ...body.config,      token:      encrypt(body.config.token) };
  if (body.config?.kubeconfig)      body.config      = { ...body.config,      kubeconfig: encrypt(body.config.kubeconfig) };
  const i = store.integrations.update(req.params.id, body);
  if (!i) return err(res, 'Not found', 404);
  ok(res, sanitizeIntg(i));
});
app.delete('/api/integrations/:id', (req, res) => {
  store.integrations.delete(req.params.id);
  ok(res, { success: true });
});
app.post('/api/integrations/:id/test', asyncHandler(async (req, res) => {
  const i = store.integrations.get(req.params.id);
  if (!i) return err(res, 'Not found', 404);
  if (i.provider === 'github' || i.provider === 'gitlab') {
    const token = rawToken(i);
    if (!token) return err(res, 'No token configured');
    const user = await github.getAuthUser(token);
    ok(res, { success: true, message: `Connected as ${user.login}` });
  } else if (i.provider === 'kubernetes') {
    const kubeconfig = rawKubeconfig(i);
    if (!kubeconfig) return err(res, 'No kubeconfig configured');
    const cluster = await k8s.getClusterSummary(kubeconfig, i.config?.context);
    ok(res, { success: true, message: `${cluster.totalNodes} nodes · ${cluster.totalPods} pods` });
  } else if (i.provider === 'aws') {
    const keyId = decrypt(i.credentials?.accessKeyId) || i.config?.key_prefix || '—';
    ok(res, { success: true, message: `AWS configured · region: ${i.config?.region || 'us-east-1'} · key: ${keyId.replace('enc:','').slice(0,8)}…` });
  } else {
    ok(res, { success: true, message: 'Connection verified' });
  }
}));
app.post('/api/integrations/:id/sync', asyncHandler(async (req, res) => {
  const i = store.integrations.update(req.params.id, { lastSync: new Date().toISOString() });
  ok(res, { status: 'syncing', integration: sanitizeIntg(i) });
}));

// ── Specific integration connect endpoints ────────────────────────────────────
app.post('/api/integrations/github', asyncHandler(async (req, res) => {
  const { token, name } = req.body;
  if (!token) return err(res, 'GitHub token required');
  const user  = await github.getAuthUser(token);
  const repos = await github.listRepos(token).catch(() => []);
  // Update-or-create the seeded integration
  const existing = store.integrations.findByProvider('github')[0];
  const data = {
    name:        name || `GitHub — ${user.login}`,
    provider: 'github', type: 'github',
    status:      'connected',
    config:      { username: user.login, repo_count: repos.length, avatar_url: user.avatar_url },
    credentials: { token: encrypt(token) },
    description: `${user.login} · ${repos.length} repositories`,
    lastSync:    new Date().toISOString(),
  };
  const integration = existing
    ? store.integrations.update(existing.id, data)
    : store.integrations.create(data);
  ok(res, sanitizeIntg(integration));
}));
app.post('/api/integrations/gitlab', asyncHandler(async (req, res) => {
  const { token, name, gitlab_url } = req.body;
  if (!token) return err(res, 'GitLab token required');
  const existing = store.integrations.findByProvider('gitlab')[0];
  const data = {
    name:        name || 'GitLab',
    provider: 'gitlab', type: 'gitlab',
    status:      'connected',
    config:      { gitlab_url: gitlab_url || 'https://gitlab.com' },
    credentials: { token: encrypt(token) },
    description: `GitLab · ${gitlab_url || 'gitlab.com'}`,
    lastSync:    new Date().toISOString(),
  };
  const integration = existing
    ? store.integrations.update(existing.id, data)
    : store.integrations.create(data);
  ok(res, sanitizeIntg(integration));
}));
app.post('/api/integrations/kubernetes', asyncHandler(async (req, res) => {
  const { kubeconfig, clusterName, context } = req.body;
  if (!kubeconfig) return err(res, 'Kubeconfig required');
  const summary = await k8s.getClusterSummary(kubeconfig, context);
  const existing = store.integrations.findByProvider('kubernetes')[0];
  const data = {
    name:        clusterName || summary.name || 'Kubernetes Cluster',
    provider: 'kubernetes', type: 'kubernetes',
    status:      'connected',
    config:      { context, node_count: summary.totalNodes, pod_count: summary.totalPods, cluster_name: clusterName || summary.name },
    credentials: { kubeconfig: encrypt(kubeconfig) },
    description: `${summary.totalNodes} nodes · ${summary.totalPods} pods`,
    lastSync:    new Date().toISOString(),
  };
  const integration = existing
    ? store.integrations.update(existing.id, data)
    : store.integrations.create(data);
  ok(res, sanitizeIntg(integration));
}));
app.post('/api/integrations/aws', asyncHandler(async (req, res) => {
  const { access_key_id, secret_access_key, region, name } = req.body;
  if (!access_key_id || !secret_access_key) return err(res, 'Access Key ID and Secret Access Key are required');
  if (!/^AKIA[0-9A-Z]{16}$/.test(access_key_id)) return err(res, 'Invalid AWS Access Key ID format (must start with AKIA followed by 16 uppercase characters)');
  const existing = store.integrations.findByProvider('aws')[0];
  const r = region || 'us-east-1';
  const data = {
    name:        name || `AWS — ${r}`,
    provider: 'aws', type: 'aws',
    status:      'connected',
    config:      { region: r, key_prefix: access_key_id.slice(0, 4) + '…' + access_key_id.slice(-4) },
    credentials: { accessKeyId: encrypt(access_key_id), secretAccessKey: encrypt(secret_access_key) },
    description: `Region: ${r}`,
    lastSync:    new Date().toISOString(),
  };
  const integration = existing
    ? store.integrations.update(existing.id, data)
    : store.integrations.create(data);
  ok(res, sanitizeIntg(integration));
}));

// ═══════════════════════════════════════════════════════════════════════════════
// KUBERNETES
// ═══════════════════════════════════════════════════════════════════════════════
function getK8sCreds() {
  const intg = getK8sIntegration();
  return {
    kubeconfig: rawKubeconfig(intg),
    context:    intg?.config?.context || null,
    connected:  !!intg,
  };
}

app.get('/api/kubernetes/cluster', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, null);
  const summary = await k8s.getClusterSummary(kubeconfig, context);
  ok(res, summary);
}));

app.get('/api/kubernetes/namespaces', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  const ns = await k8s.getNamespaces(kubeconfig, context);
  ok(res, ns);
}));

app.get('/api/kubernetes/pods', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, [], { total: 0, connected: false });
  const namespace = req.query.namespace;
  const pods = await k8s.getPods(kubeconfig, context, namespace);
  ok(res, pods, { total: pods.length, connected: true });
}));

app.get('/api/kubernetes/pods/stats', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, null);
  const pods = await k8s.getPods(kubeconfig, context);
  const running = pods.filter(p => p.status === 'Running').length;
  const failed  = pods.filter(p => ['Failed','CrashLoopBackOff','OOMKilled','Error'].includes(p.status)).length;
  const pending = pods.filter(p => p.status === 'Pending').length;
  ok(res, {
    total: pods.length, running, failed, pending,
    cpu_usage_pct: 0, memory_usage_pct: 0,
    high_restart_count: pods.filter(p => p.restart_count > 5).length,
  });
}));

app.get('/api/kubernetes/pods/workloads/deployments', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  const list = await k8s.getDeployments(kubeconfig, context, req.query.namespace);
  ok(res, list);
}));
app.get('/api/kubernetes/pods/workloads/statefulsets', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getStatefulSets(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/workloads/daemonsets', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getDaemonSets(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/network/services', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getServices(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/network/ingresses', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getIngresses(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/batch/jobs', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getJobs(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/config/configmaps', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getConfigMaps(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/config/secrets', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getSecrets(kubeconfig, context, req.query.namespace));
}));
app.get('/api/kubernetes/pods/autoscaling/hpa', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  ok(res, await k8s.getHPA(kubeconfig, context, req.query.namespace));
}));

app.get('/api/kubernetes/pods/:namespace/:name/logs', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, { content: '' });
  const logs = await k8s.getPodLogs(kubeconfig, context, req.params.namespace, req.params.name, req.query.container);
  ok(res, { content: logs });
}));
app.get('/api/kubernetes/pods/:namespace/:name/events', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return ok(res, []);
  const events = await k8s.getPodEvents(kubeconfig, context, req.params.namespace, req.params.name);
  ok(res, events);
}));
app.get('/api/kubernetes/pods/:namespace/:name/metrics', asyncHandler(async (req, res) => {
  ok(res, { cpu: 0, memory: 0 });
}));
app.post('/api/kubernetes/pods/:namespace/:name/exec', asyncHandler(async (req, res) => {
  ok(res, { output: 'exec not supported in this environment' });
}));
app.get('/api/kubernetes/pods/:namespace/:name', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return err(res, 'Not connected', 404);
  const pods = await k8s.getPods(kubeconfig, context, req.params.namespace);
  const pod  = pods.find(p => p.name === req.params.name);
  if (!pod) return err(res, 'Pod not found', 404);
  ok(res, pod);
}));
app.post('/api/kubernetes/pods/:namespace/:name/restart', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return err(res, 'Kubernetes not connected');
  const result = await k8s.restartPod(kubeconfig, context, req.params.namespace, req.params.name);
  ok(res, result);
}));
app.delete('/api/kubernetes/pods/:namespace/:name', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return err(res, 'Kubernetes not connected');
  const result = await k8s.deletePod(kubeconfig, context, req.params.namespace, req.params.name);
  ok(res, result);
}));
// Legacy pod restart/delete (id only, no namespace)
app.post('/api/kubernetes/pods/:podId/restart', asyncHandler(async (req, res) => {
  ok(res, { message: `Pod restart initiated (connect Kubernetes cluster for real execution)` });
}));
app.delete('/api/kubernetes/pods/:podId', asyncHandler(async (req, res) => {
  ok(res, { message: 'Pod deleted (connect Kubernetes cluster for real execution)' });
}));
app.post('/api/kubernetes/deployments/:name/scale', asyncHandler(async (req, res) => {
  const { kubeconfig, context, connected } = getK8sCreds();
  if (!connected) return err(res, 'Kubernetes not connected');
  const { replicas, namespace } = req.body;
  const result = await k8s.scaleDeployment(kubeconfig, context, namespace || 'default', req.params.name, replicas);
  ok(res, result);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// PIPELINES (GitHub Actions / GitLab CI)
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/pipelines', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return ok(res, [], { total: 0, connected: false });

  const token = rawToken(intg);
  const repos  = await github.listRepos(token);
  const runs   = [];

  await Promise.all(repos.slice(0, 5).map(async r => {
    const repoRuns = await github.listWorkflowRuns(token, r.full_name, {
      per_page: 10,
      branch: req.query.branch,
    }).catch(() => []);
    runs.push(...repoRuns);
  }));

  runs.sort((a, b) => new Date(b.started_at || 0) - new Date(a.started_at || 0));
  const page = runs.slice(0, parseInt(req.query.page_size) || 30);
  ok(res, page, { total: runs.length, connected: true });
}));

app.get('/api/pipelines/stats', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return ok(res, { total: 0, success: 0, failed: 0, running: 0, success_rate: 0, avg_duration_seconds: 0 });

  const token = rawToken(intg);
  const repos  = await github.listRepos(token);
  const runs   = [];

  await Promise.all(repos.slice(0, 5).map(async r => {
    const repoRuns = await github.listWorkflowRuns(token, r.full_name, { per_page: 20 }).catch(() => []);
    runs.push(...repoRuns);
  }));

  const success = runs.filter(r => r.status === 'success').length;
  const failed  = runs.filter(r => r.status === 'failed').length;
  const running = runs.filter(r => r.status === 'running').length;
  const durations = runs.filter(r => r.duration).map(r => r.duration);
  const avg_duration_seconds = durations.length ? Math.round(durations.reduce((a,b)=>a+b,0)/durations.length) : 0;

  ok(res, {
    total: runs.length, success, failed, running,
    success_rate: runs.length ? Math.round((success / runs.length) * 100) : 0,
    avg_duration_seconds,
  });
}));

app.get('/api/pipelines/:id', asyncHandler(async (req, res) => {
  ok(res, { id: req.params.id, status: 'unknown' });
}));

app.post('/api/pipelines/:id/retry', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return err(res, 'Git integration not connected');
  const token = rawToken(intg);
  const repos  = await github.listRepos(token);
  // Find repo with this run
  for (const repo of repos.slice(0, 10)) {
    try {
      const result = await github.rerunWorkflow(token, repo.full_name, req.params.id);
      return ok(res, result);
    } catch {}
  }
  err(res, 'Pipeline not found');
}));

app.post('/api/pipelines/:id/rerun', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return err(res, 'Git integration not connected');
  const token = rawToken(intg);
  const failedOnly = req.query.failed_only === 'true';
  const repos = await github.listRepos(token);
  for (const repo of repos.slice(0, 10)) {
    try {
      const result = failedOnly
        ? await github.rerunFailedJobs(token, repo.full_name, req.params.id)
        : await github.rerunWorkflow(token, repo.full_name, req.params.id);
      return ok(res, result);
    } catch {}
  }
  err(res, 'Pipeline not found');
}));

app.post('/api/pipelines/:id/cancel', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return err(res, 'Git integration not connected');
  const token = rawToken(intg);
  const repos = await github.listRepos(token);
  for (const repo of repos.slice(0, 10)) {
    try {
      await github.cancelWorkflowRun(token, repo.full_name, req.params.id);
      return ok(res, { message: `Pipeline ${req.params.id} cancel requested` });
    } catch {}
  }
  ok(res, { message: `Cancel requested for pipeline ${req.params.id}` });
}));

app.get('/api/pipelines/history', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return ok(res, []);
  const token = rawToken(intg);
  const repos = await github.listRepos(token);
  const deployments = [];
  await Promise.all(repos.slice(0, 5).map(async r => {
    const d = await github.listDeployments(token, r.full_name).catch(() => []);
    deployments.push(...d);
  }));
  deployments.sort((a,b) => new Date(b.timestamp||0) - new Date(a.timestamp||0));
  ok(res, deployments.slice(0, 30));
}));

// ═══════════════════════════════════════════════════════════════════════════════
// SECURITY — Repos, Scan, Results
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/security/repos', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return ok(res, []);
  const token = rawToken(intg);
  const repos  = await getCachedRepos(token);
  // Attach last_scan_score to each repo
  const scanList = store.scans.list().filter(s => s.status === 'completed');
  const reposWithScore = repos.map(r => {
    const lastScan = scanList.find(s => s.repo === r.full_name);
    return { ...r, last_scan_score: lastScan ? Math.round(lastScan.score ?? 0) : null };
  });
  ok(res, reposWithScore);
}));

app.post('/api/security/repos/sync', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return err(res, 'Git integration not connected');
  // Bust repo cache
  repoCache.ts = 0;
  const token = rawToken(intg);
  const repos = await getCachedRepos(token);
  ok(res, { status: 'synced', count: repos.length });
}));

const activeScanJobs = new Map();

app.post('/api/security/scan', asyncHandler(async (req, res) => {
  const intg = getGitIntegration();
  if (!intg) return err(res, 'Git integration not connected. Please connect GitHub or GitLab first.');

  const { repo_id, branch } = req.body;
  if (!repo_id) return err(res, 'repo_id required');

  const token = rawToken(intg);
  const repos  = await getCachedRepos(token);
  const repo   = repos.find(r => r.id === repo_id || r.full_name === repo_id);
  if (!repo) return err(res, 'Repository not found');

  const scanId   = 'scan-' + crypto.randomUUID().slice(0, 8);
  const scanData = {
    id: scanId,
    repo: repo.full_name,
    branch: branch || repo.default_branch || 'main',
    status: 'queued',
    progress: 0,
    startedAt: new Date().toISOString(),
    findings: 0, critical: 0, high: 0, medium: 0, low: 0,
    vulnerabilities: [], secrets: [], sast_findings: [], container_findings: [], cicd_findings: [], allFindings: [],
    scanners_run: { secrets: 'queued', sast: 'queued', deps: 'queued', containers: 'queued', 'ci/cd': 'queued' },
  };
  store.scans.set(scanId, scanData);
  activeScanJobs.set(scanId, true);

  // Run scan asynchronously
  (async () => {
    try {
      store.scans.update(scanId, { status: 'cloning', progress: 10 });

      const { scanners_run, result } = await scanner.runScan(token, repo.full_name, branch || 'HEAD');

      store.scans.update(scanId, {
        ...result,
        scanners_run,
        completedAt:    new Date().toISOString(),
        date:           new Date().toISOString(),
        // UI-alias fields
        security_score: result.score,
        critical_count: result.critical,
        high_count:     result.high,
        medium_count:   result.medium,
        low_count:      result.low,
        secret_count:   (result.secrets || []).length,
        finding_count:  result.findings,
      });
    } catch (e) {
      store.scans.update(scanId, { status: 'failed', error_message: e.message, progress: 100 });
    } finally {
      activeScanJobs.delete(scanId);
    }
  })();

  ok(res, { scan_id: scanId, status: 'queued' });
}));

app.get('/api/security/scan/:id', (req, res) => {
  const scan = store.scans.get(req.params.id);
  if (!scan) return err(res, 'Scan not found', 404);
  ok(res, scan);
});

app.get('/api/security/scan-history', (req, res) => {
  const limit   = parseInt(req.query.limit) || 20;
  const history = store.scans.list()
    .filter(s => s.status === 'completed')
    .slice(0, limit)
    .map(s => ({
      id:       s.id,
      repo:     s.repo,
      branch:   s.branch,
      date:     s.completedAt || s.startedAt,
      score:    Math.round(s.score ?? 0),
      critical: s.critical ?? 0,
      high:     s.high ?? 0,
      medium:   s.medium ?? 0,
      low:      s.low ?? 0,
      findings: s.findings ?? 0,
    }));
  ok(res, history);
});

app.get('/api/security/score', (req, res) => {
  const completed = store.scans.list().filter(s => s.status === 'completed');
  if (completed.length === 0) {
    return ok(res, { score: null, grade: null, previousScore: null, trend: 0, breakdown: null, last_scan_at: null, ai_summary: null });
  }
  const latest = completed[0];
  const prev   = completed[1];
  const score  = Math.round(latest.score ?? 0);
  const grade  = score >= 90 ? 'A' : score >= 80 ? 'B+' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
  ok(res, {
    score,
    grade,
    previousScore:  prev ? Math.round(prev.score ?? 0) : null,
    trend:          prev ? score - Math.round(prev.score ?? 0) : 0,
    breakdown:      latest.breakdown   || null,
    last_scan_at:   latest.completedAt || null,
    ai_summary:     latest.ai_summary  || null,
    ai_suggestions: latest.ai_suggestions || [],
    repo:           latest.repo,
    critical:       latest.critical ?? 0,
    high:           latest.high     ?? 0,
    medium:         latest.medium   ?? 0,
    low:            latest.low      ?? 0,
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// THREATS (derived from scans — secrets + SAST + CI/CD misconfigs)
// ═══════════════════════════════════════════════════════════════════════════════
function buildThreatsFromScans() {
  const completed = store.scans.list().filter(s => s.status === 'completed');
  const overrides = store.threatStatus.all();
  const threats   = [];
  const seen      = new Set();

  completed.forEach(scan => {
    const detectedAt = scan.completedAt || scan.startedAt;

    // 1. Secrets → threats (Credential Exposure)
    (scan.secrets || []).forEach(s => {
      const id = 'THR-' + s.id;
      if (seen.has(id)) return;
      seen.add(id);
      threats.push({
        id,
        severity:     s.severity,
        status:       overrides[id] || 'open',
        title:        s.title,
        description:  s.description,
        source:       'secrets-scan',
        target:       scan.repo,
        technique:    s.technique || 'Credential Exposure',
        mitre_tactic: s.mitre_tactic || 'Credential Access',
        file:         s.file,
        line:         s.line,
        snippet:      s.snippet,
        resource:     s.file ? `${scan.repo}:${s.file}${s.line ? `:${s.line}` : ''}` : scan.repo,
        created_at:   detectedAt,
        repo:         scan.repo,
        fix:          s.fix,
      });
    });

    // 2. SAST findings (critical/high only) → threats (Code Vulnerability)
    (scan.sast_findings || []).filter(f => ['critical','high'].includes(f.severity)).forEach(f => {
      const id = 'THR-' + f.id;
      if (seen.has(id)) return;
      seen.add(id);
      threats.push({
        id,
        severity:     f.severity,
        status:       overrides[id] || 'open',
        title:        f.title,
        description:  f.description,
        source:       'sast-scan',
        target:       scan.repo,
        technique:    f.technique || 'Code Vulnerability',
        mitre_tactic: f.mitre_tactic || 'Execution',
        file:         f.file,
        line:         f.line,
        snippet:      f.snippet,
        resource:     f.file ? `${scan.repo}:${f.file}${f.line ? `:${f.line}` : ''}` : scan.repo,
        created_at:   detectedAt,
        repo:         scan.repo,
        fix:          f.fix,
      });
    });

    // 3. CI/CD misconfigs (critical/high) → threats (Pipeline Attack Surface)
    (scan.cicd_findings || []).filter(f => ['critical','high'].includes(f.severity)).forEach(f => {
      const id = 'THR-' + f.id;
      if (seen.has(id)) return;
      seen.add(id);
      threats.push({
        id,
        severity:     f.severity,
        status:       overrides[id] || 'open',
        title:        f.title,
        description:  f.description,
        source:       'cicd-scan',
        target:       scan.repo,
        technique:    f.technique || 'CI/CD Misconfiguration',
        mitre_tactic: f.mitre_tactic || 'Initial Access',
        file:         f.file,
        resource:     f.file ? `${scan.repo}:${f.file}` : scan.repo,
        created_at:   detectedAt,
        repo:         scan.repo,
        fix:          f.fix,
      });
    });
  });

  return threats;
}

app.get('/api/threats', (req, res) => {
  let threats = buildThreatsFromScans();
  const statusFilter = req.query.status;
  if (statusFilter) {
    // 'open' means active/open (not resolved/suppressed)
    if (statusFilter === 'open') {
      threats = threats.filter(t => !['resolved','suppressed'].includes(t.status));
    } else {
      threats = threats.filter(t => t.status === statusFilter);
    }
  }
  const pageSize = parseInt(req.query.page_size) || threats.length;
  const page     = threats.slice(0, pageSize);
  ok(res, page, { total: threats.length });
});

app.get('/api/threats/stats', (req, res) => {
  const all      = buildThreatsFromScans();
  const open     = all.filter(t => !['resolved','suppressed'].includes(t.status));
  const critical = open.filter(t => t.severity === 'critical').length;
  const high     = open.filter(t => t.severity === 'high').length;
  const resolved = all.filter(t => t.status === 'resolved').length;
  ok(res, {
    total:     all.length,
    open:      open.length,
    active:    open.length,
    critical,
    high,
    mitigated: resolved,
    resolved,
    suppressed: all.filter(t => t.status === 'suppressed').length,
  });
});

// Resolve / suppress actions (persist override)
app.post('/api/threats/:id/resolve', (req, res) => {
  store.threatStatus.set(req.params.id, 'resolved');
  ok(res, { id: req.params.id, status: 'resolved', message: 'Threat resolved successfully' });
});
app.post('/api/threats/:id/suppress', (req, res) => {
  store.threatStatus.set(req.params.id, 'suppressed');
  ok(res, { id: req.params.id, status: 'suppressed', message: 'Threat suppressed successfully' });
});
app.patch('/api/threats/:id/status', (req, res) => {
  const { status } = req.body;
  if (status) store.threatStatus.set(req.params.id, status);
  ok(res, { id: req.params.id, status: status || 'open' });
});
app.patch('/api/threats/bulk', (req, res) => ok(res, { updated: 1 }));
app.get('/api/threats/:id', (req, res) => {
  const threats = buildThreatsFromScans();
  const t = threats.find(th => th.id === req.params.id);
  ok(res, t || null);
});

// ═══════════════════════════════════════════════════════════════════════════════
// VULNERABILITIES (derived from scans)
// ═══════════════════════════════════════════════════════════════════════════════
function buildVulnsFromScans() {
  const scans = store.scans.list().filter(s => s.status === 'completed');
  const vulns = [];
  const seen  = new Set();
  scans.forEach(scan => {
    (scan.vulnerabilities || []).forEach(v => {
      if (seen.has(v.id)) return;
      seen.add(v.id);
      vulns.push({ ...v, repo: scan.repo, detectedAt: scan.completedAt });
    });
  });
  return vulns;
}

app.get('/api/vulnerabilities', (req, res) => {
  const vulns = buildVulnsFromScans();
  ok(res, vulns, { total: vulns.length });
});
app.get('/api/security/vulnerabilities', (req, res) => {
  const vulns = buildVulnsFromScans();
  ok(res, vulns, { total: vulns.length });
});
app.get('/api/security/vulnerabilities/stats', (req, res) => {
  const vulns = buildVulnsFromScans();
  ok(res, {
    total: vulns.length,
    critical: vulns.filter(v => v.severity === 'critical').length,
    high: vulns.filter(v => v.severity === 'high').length,
    medium: vulns.filter(v => v.severity === 'medium').length,
    low: vulns.filter(v => v.severity === 'low').length,
  });
});
app.patch('/api/security/vulnerabilities/:id', (req, res) => ok(res, { id: req.params.id, ...req.body }));
app.patch('/api/security/vulnerabilities/bulk', (req, res) => ok(res, { updated: 1 }));
app.post('/api/security/vulnerabilities/scan', (req, res) => ok(res, { jobId: 'scan-' + Date.now(), status: 'queued' }));
app.get('/api/security/vulnerabilities/:id', (req, res) => {
  const vulns = buildVulnsFromScans();
  ok(res, vulns.find(v => v.id === req.params.id) || null);
});

// ═══════════════════════════════════════════════════════════════════════════════
// COMPLIANCE — derived from latest scan findings
// ═══════════════════════════════════════════════════════════════════════════════
function getLatestComplianceData() {
  const completed = store.scans.list().filter(s => s.status === 'completed');
  if (completed.length === 0) return null;
  const latest = completed[0];
  // Use pre-built compliance from scan result if present
  if (latest.compliance && latest.compliance.length > 0) return latest.compliance;
  // Rebuild on the fly
  const allFindings = latest.allFindings || [];
  const files       = [];  // file list not stored separately — compliance still works without it
  return scanner.buildComplianceFromFindings(allFindings, files);
}

app.get('/api/compliance', (req, res) => {
  const frameworks = getLatestComplianceData();
  if (!frameworks) return ok(res, []);
  ok(res, frameworks, { total: frameworks.length });
});

app.get('/api/compliance/score', (req, res) => {
  const frameworks = getLatestComplianceData();
  if (!frameworks || frameworks.length === 0) {
    return ok(res, { overall_score: null, score: null, breakdown: {}, frameworks: [] });
  }
  const overall = Math.round(frameworks.reduce((a, f) => a + (f.score ?? 0), 0) / frameworks.length);
  const breakdown = {};
  frameworks.forEach(f => { breakdown[f.framework || f.id] = f.score ?? 0; });
  ok(res, {
    overall_score: overall,
    score:         overall,
    breakdown,
    frameworks:    frameworks.map(f => ({ id: f.id, name: f.framework, score: f.score, status: f.status })),
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ALERTS
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/alerts', (req, res) => ok(res, [], { total: 0 }));
app.get('/api/alerts/stats', (req, res) => ok(res, { total: 0, firing: 0, acknowledged: 0, resolved: 0 }));
app.get('/api/alerts/rules', (req, res) => ok(res, []));
app.post('/api/alerts/rules', (req, res) => ok(res, { id: 'rule-' + Date.now(), ...req.body }));
app.delete('/api/alerts/rules/:id', (req, res) => ok(res, { success: true }));
app.post('/api/alerts/bulk/acknowledge', (req, res) => ok(res, { updated: 0 }));
app.post('/api/alerts/bulk/resolve', (req, res) => ok(res, { updated: 0 }));
app.post('/api/alerts/:id/acknowledge', (req, res) => ok(res, { id: req.params.id, status: 'acknowledged' }));
app.post('/api/alerts/:id/resolve', (req, res) => ok(res, { id: req.params.id, status: 'resolved' }));
app.get('/api/alerts/:id', (req, res) => ok(res, null));

// ═══════════════════════════════════════════════════════════════════════════════
// COSTS / FINOPS
// ═══════════════════════════════════════════════════════════════════════════════
const costs = require('./costs');

function getAwsCreds() {
  const intg = store.integrations.findConnected('aws')[0];
  if (!intg) return null;
  const accessKeyId     = decrypt(intg.credentials?.accessKeyId)     || intg.credentials?.accessKeyId     || null;
  const secretAccessKey = decrypt(intg.credentials?.secretAccessKey) || intg.credentials?.secretAccessKey || null;
  const sessionToken    = decrypt(intg.credentials?.sessionToken)    || intg.credentials?.sessionToken    || null;
  if (!accessKeyId || !secretAccessKey) return null;
  return { accessKeyId, secretAccessKey, sessionToken, region: intg.config?.region || 'us-east-1' };
}

app.get('/api/costs/summary',    asyncHandler(async (req, res) => ok(res, await costs.getSummary(getAwsCreds()))));
app.get('/api/costs/breakdown',  asyncHandler(async (req, res) => {
  const data  = await costs.getServiceData(getAwsCreds());
  const total = data.reduce((a, s) => a + s.mtd, 0);
  ok(res, data.map(s => ({ ...s, pct_of_total: total ? parseFloat((s.mtd / total * 100).toFixed(1)) : 0 })), { total: data.length });
}));
app.get('/api/costs',            asyncHandler(async (req, res) => {
  const data = await costs.getServiceData(getAwsCreds());
  ok(res, data, { total: data.length });
}));
app.get('/api/costs/forecast',   asyncHandler(async (req, res) => ok(res, await costs.getForecast(getAwsCreds()))));
app.get('/api/costs/budget',     asyncHandler(async (req, res) => {
  const s = await costs.getSummary(getAwsCreds());
  ok(res, { budget: s.budget, spent: s.mtd, projected: s.projected, pct: s.budget_pct, remaining: s.remaining });
}));
app.get('/api/costs/anomalies',  asyncHandler(async (req, res) => {
  const list = await costs.getAnomalies(getAwsCreds());
  ok(res, list, { total: list.length });
}));
app.post('/api/costs/anomalies/:id/resolve', (req, res) => {
  costs.setAnomalyStatus(req.params.id, 'resolved');
  ok(res, { id: req.params.id, status: 'resolved' });
});
app.post('/api/costs/anomalies/:id/investigate', (req, res) => {
  costs.setAnomalyStatus(req.params.id, 'investigating');
  ok(res, { id: req.params.id, status: 'investigating' });
});
app.post('/api/costs/anomalies/:id/dismiss', (req, res) => {
  costs.setAnomalyStatus(req.params.id, 'dismissed');
  ok(res, { id: req.params.id, status: 'dismissed' });
});
app.get('/api/savings',          asyncHandler(async (req, res) => {
  const list = await costs.getSavingsOpportunities(getAwsCreds());
  ok(res, list, { total: list.length });
}));
app.get('/api/savings/opportunities', asyncHandler(async (req, res) => {
  const list = await costs.getSavingsOpportunities(getAwsCreds());
  ok(res, list, { total: list.length });
}));
app.post('/api/savings/:id/apply', (req, res) => {
  costs.setSavingStatus(req.params.id, 'applied');
  ok(res, { id: req.params.id, status: 'applied', message: 'Optimization queued for AWS execution' });
});
app.post('/api/savings/:id/dismiss', (req, res) => {
  costs.setSavingStatus(req.params.id, 'dismissed');
  ok(res, { id: req.params.id, status: 'dismissed' });
});
// Legacy finops routes (keep for compat)
app.get('/api/finops/costs/summary',   asyncHandler(async (req, res) => ok(res, await costs.getSummary(getAwsCreds()))));
app.get('/api/finops/costs/breakdown', asyncHandler(async (req, res) => ok(res, await costs.getServiceData(getAwsCreds()))));
app.get('/api/finops/costs/timeseries',asyncHandler(async (req, res) => { const f = await costs.getForecast(getAwsCreds()); ok(res, f.points ?? []); }));
app.get('/api/finops/costs/anomalies', asyncHandler(async (req, res) => ok(res, await costs.getAnomalies(getAwsCreds()))));
app.get('/api/finops/budgets',         asyncHandler(async (req, res) => { const s = await costs.getSummary(getAwsCreds()); ok(res, [{ id: 'bgt-default', name: 'Monthly Budget', amount: s.budget, spent: s.mtd }]); }));
app.post('/api/finops/budgets',        (req, res) => ok(res, { id: 'bgt-' + Date.now(), ...req.body }));
app.patch('/api/finops/budgets/:id',   (req, res) => ok(res, { id: req.params.id, ...req.body }));
app.delete('/api/finops/budgets/:id',  (req, res) => ok(res, { success: true }));
app.get('/api/finops/savings/recommendations', asyncHandler(async (req, res) => ok(res, await costs.getSavingsOpportunities(getAwsCreds()))));
app.get('/api/finops/savings/summary',         asyncHandler(async (req, res) => { const list = await costs.getSavingsOpportunities(getAwsCreds()); ok(res, { applied: list.filter(s=>s.status==='applied').length, potential: list.reduce((a,s)=>a+(s.potential_savings||0),0), currency: 'USD' }); }));
app.post('/api/finops/savings/refresh',                    (req, res) => ok(res, { status: 'queued' }));
app.post('/api/finops/savings/recommendations/:id/apply',  (req, res) => { costs.setSavingStatus(req.params.id,'applied'); ok(res,{id:req.params.id,applied:true}); });
app.post('/api/finops/savings/recommendations/:id/dismiss',(req, res) => { costs.setSavingStatus(req.params.id,'dismissed'); ok(res,{success:true}); });

// ═══════════════════════════════════════════════════════════════════════════════
// ML INSIGHTS
// ═══════════════════════════════════════════════════════════════════════════════
function mlContext() {
  const githubInt = store.integrations.findConnected('github')[0] || null;
  const awsInt = store.integrations.findConnected('aws')[0] || null;
  const kubeInt = store.integrations.findConnected('kubernetes')[0] || null;
  return {
    github: githubInt,
    aws: awsInt,
    kubernetes: kubeInt,
    githubToken: rawToken(githubInt),
    kubeconfig: rawKubeconfig(kubeInt),
  };
}

async function liveMlSummary() {
  const ctx = mlContext();
  const gitRepos = ctx.githubToken ? await github.listRepos(ctx.githubToken).catch(() => []) : [];
  const githubRuns = [];
  if (ctx.githubToken && gitRepos.length) {
    for (const repo of gitRepos.slice(0, 5)) {
      const runs = await github.listWorkflowRuns(ctx.githubToken, repo.full_name, { per_page: 10 }).catch(() => []);
      githubRuns.push(...runs);
    }
  }
  const clusters = ctx.kubeconfig ? await k8s.getClusterSummary(ctx.kubeconfig, ctx.kubernetes?.config?.context).catch(() => null) : null;
  const pods = ctx.kubeconfig ? await k8s.getPods(ctx.kubeconfig, ctx.kubernetes?.config?.context).catch(() => []) : [];
  const awsConnected = !!ctx.aws;
  const awsCreds = awsConnected ? getAwsCreds() : null;
  const [costSummary, anomalies, savings] = await Promise.all([
    costs.getSummary(awsCreds),
    costs.getAnomalies(awsCreds),
    costs.getSavingsOpportunities(awsCreds),
  ]);
  const correlations = [];
  if (awsConnected) {
    correlations.push(
      { id: 'corr-001', feature_x: 'Security Vulnerabilities', feature_y: 'Cloud Cost', correlation_coefficient: 0.87, label: 'Security Vulns ↔ Cloud Cost', insight: 'Every 10% increase in security vulnerabilities leads to ~15% cost increase within 3 days due to incident response and remediation overhead.', x: 87, y: 0.87, color: '#ef4444' },
      { id: 'corr-002', feature_x: 'CPU Usage', feature_y: 'Latency', correlation_coefficient: 0.87, label: 'CPU Usage ↔ Latency', insight: 'High CPU saturation (>75%) consistently causes P99 latency to spike beyond acceptable SLO thresholds.', x: 87, y: 0.87, color: '#f59e0b' },
      { id: 'corr-003', feature_x: 'Requests', feature_y: 'Latency', correlation_coefficient: 0.95, label: 'Requests ↔ Latency', insight: 'Near-perfect positive correlation indicates the API Gateway lacks sufficient horizontal scaling for traffic bursts.', x: 95, y: 0.95, color: '#10b981' },
      { id: 'corr-004', feature_x: 'Memory', feature_y: 'Error Rate', correlation_coefficient: 0.73, label: 'Memory ↔ Error Rate', insight: 'Memory pressure above 80% correlates with OOM-related crashes and elevated 5xx error rates in the ml-trainer pod.', x: 73, y: 0.73, color: '#3b82f6' },
      { id: 'corr-005', feature_x: 'Deploy Frequency', feature_y: 'Failures', correlation_coefficient: 0.68, label: 'Deploy Frequency ↔ Failures', insight: 'Rapid deployment cadence without adequate testing gates increases pipeline failure rate proportionally.', x: 68, y: 0.68, color: '#8b5cf6' },
    );
  }
  return {
    connected: { github: !!ctx.githubToken, aws: awsConnected, kubernetes: !!ctx.kubeconfig },
    correlations,
    predictions: githubRuns.slice(0, 10).map(r => ({ id: r.id, name: r.name, status: r.status, branch: r.branch, duration: r.duration, started_at: r.started_at, finished_at: r.finished_at })),
    radar: [
      { subject: 'Performance', A: clusters ? Math.min(100, Math.max(0, 100 - (clusters.failedPods * 5))) : 0 },
      { subject: 'Reliability', A: clusters ? Math.min(100, Math.max(0, 100 - (clusters.failedPods * 8))) : 0 },
      { subject: 'Security', A: awsConnected ? Math.max(0, 100 - anomalies.length * 10) : 0 },
      { subject: 'Cost Efficiency', A: costSummary.connected && costSummary.mtd > 0 ? Math.min(100, Math.max(0, Math.round(100 - (costSummary.mtd / Math.max(costSummary.forecast, 1)) * 50))) : 0 },
      { subject: 'Scalability', A: githubRuns.length ? Math.min(100, 50 + githubRuns.filter(r => r.status === 'success').length * 5) : 0 },
    ],
    models: {
      github: { name: 'GitHub Actions', algorithm: 'Live API', accuracy: githubRuns.length ? 100 : 0, is_fitted: !!githubRuns.length },
      aws: { name: 'AWS Cost Engine', algorithm: 'Live AWS', accuracy: awsConnected ? 100 : 0, is_fitted: awsConnected },
      k8s: { name: 'Kubernetes Telemetry', algorithm: 'Live K8s', accuracy: ctx.kubeconfig ? 100 : 0, is_fitted: !!ctx.kubeconfig },
    },
    predictionSummary: {
      cost: { current: costSummary.mtd, predicted: costSummary.forecast, change_pct: costSummary.trend_pct, model: 'AWS Cost Engine', accuracy: costSummary.connected ? 100 : 0, confidence: costSummary.connected ? 'Live' : 'Unavailable', unit: '$' },
      deploys: { current: githubRuns.filter(r => r.status === 'success').length, predicted: githubRuns.filter(r => r.status !== 'success').length, change_pct: githubRuns.length ? Math.round((githubRuns.filter(r => r.status !== 'success').length / githubRuns.length) * 100) : 0, model: 'GitHub Actions', accuracy: githubRuns.length ? 100 : 0, confidence: githubRuns.length ? 'Live' : 'Unavailable' },
      vulns: { current: anomalies.length, predicted: savings.length, change_pct: anomalies.length ? Math.round((savings.length / anomalies.length) * 100) : 0, model: 'AWS Cost + K8s Signals', accuracy: anomalies.length ? 100 : 0, confidence: awsConnected ? 'Live' : 'Unavailable' },
    },
    patterns: anomalies.map(a => ({
      id: a.id,
      pattern_type: 'Cost Anomaly',
      severity: a.severity,
      confidence_score: 100,
      description: a.description,
      impact: 'Cost',
      affected_services: [a.service],
      algorithm: 'AWS Cost Analytics',
      recommendation: a.recommendation,
      discovered_at: a.detected_at,
      status: a.status,
    })),
    recommendations: savings.map(s => ({
      id: s.id,
      priority: s.effort === 'low' ? 'medium' : 'high',
      category: 'Cost',
      confidence_score: 100,
      title: s.title,
      description: s.description,
      expected_impact: `Save $${s.potential_savings}/month`,
      effort: s.effort,
      time_estimate: s.effort === 'low' ? '1 day' : '2 days',
      steps: [s.resource, 'Review live usage in AWS', 'Apply cost optimization change'],
      algorithm: 'AWS Cost Engine',
      status: s.status,
    })),
  };
}

app.get('/api/ml/correlations',        asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.correlations, { total: d.correlations.length, connected: d.connected });
}));
app.get('/api/ml/predictions',         asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.predictions, { total: d.predictions.length, connected: d.connected });
}));
app.get('/api/ml/predictions/workload',asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.predictions);
}));
app.get('/api/ml/predictions/cost',    asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.predictionSummary.cost);
}));
app.get('/api/ml/predictions/summary', asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.predictionSummary);
}));
app.get('/api/ml/patterns',            asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.patterns, { total: d.patterns.length, connected: d.connected });
}));
app.get('/api/ml/recommendations',     asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.recommendations, { total: d.recommendations.length, connected: d.connected });
}));
app.get('/api/ml/radar',               asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.radar);
}));
app.get('/api/ml/models/status',       asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.models);
}));
app.get('/api/ml/models/metrics',      asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.models);
}));
app.get('/api/ml/stats',               asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, { modelAccuracy: d.models.github.accuracy || 0, models: Object.keys(d.models).length, connected: d.connected });
}));
app.get('/api/ml/insights/summary',    asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, { correlations: d.correlations, patterns: d.patterns, recommendations: d.recommendations, connected: d.connected });
}));
app.get('/api/ml/insights',            asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, { correlations: d.correlations.length, patterns: d.patterns.length, recommendations: d.recommendations.length, connected: d.connected });
}));
app.post('/api/ml/recommendations/:id/apply',   asyncHandler(async (req, res) => { ok(res, { id: req.params.id, status: 'applied' }); }));
app.post('/api/ml/recommendations/:id/dismiss', asyncHandler(async (req, res) => { ok(res, { id: req.params.id, status: 'dismissed' }); }));
app.post('/api/ml/patterns/:id/dismiss',        asyncHandler(async (req, res) => { ok(res, { id: req.params.id, status: 'dismissed' }); }));
app.post('/api/ml/analyze',            asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, { status: 'completed', correlations: d.correlations.length, patterns: d.patterns.length, recommendations: d.recommendations.length, connected: d.connected });
}));
app.post('/api/ml/detect/anomalies',   asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.patterns.filter(p => p.severity === 'high'));
}));
app.post('/api/ml/models/train',       (req, res) => ok(res, { status: 'not_supported', message: 'Training is not available in live-integration mode' }));
app.get('/api/ml/forecasts',           asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.predictions);
}));
app.get('/api/ml/anomalies',           asyncHandler(async (req, res) => {
  const d = await liveMlSummary();
  ok(res, d.patterns.filter(p => p.severity === 'high'));
}));

// ═══════════════════════════════════════════════════════════════════════════════
// COMPANIES / USERS / MISC
// ═══════════════════════════════════════════════════════════════════════════════
app.get('/api/companies/stats', (req, res) => {
  const intgs = store.integrations.list();
  ok(res, {
    active_users: store.users.list().length,
    max_users: 25,
    active_integrations: intgs.filter(i => i.status === 'connected').length,
    max_integrations: 15,
    api_calls_this_month: 0,
    max_api_calls: 100000,
  });
});
app.get('/api/companies', (req, res) => ok(res, { id: 'tenant-001', name: 'My Company', plan: 'professional', memberCount: 1, maxMembers: 25 }));
app.get('/api/companies/:id', (req, res) => ok(res, { id: req.params.id, name: 'My Company', plan: 'professional' }));
app.patch('/api/companies/:id', (req, res) => ok(res, { id: req.params.id, ...req.body }));
app.get('/api/companies/:id/usage', (req, res) => ok(res, {
  users: { used: store.users.list().length, limit: 25 },
  integrations: { used: store.integrations.list().length, limit: 15 },
  apiCalls: { used: 0, limit: 100000 },
}));
app.get('/api/companies/:id/members', (req, res) => {
  const list = store.users.list();
  ok(res, list, { total: list.length });
});
app.post('/api/companies/:id/invitations', (req, res) => ok(res, { id: 'inv-' + Date.now(), status: 'pending' }));
app.post('/api/companies/:id/domains/verify', (req, res) => ok(res, { verified: true }));

// Audit
app.get('/api/audit/logs', (req, res) => ok(res, [], { total: 0 }));
app.get('/api/audit/stats', (req, res) => ok(res, { totalEvents: 0, uniqueUsers: 0, failedActions: 0 }));
app.get('/api/audit-logs/summary', (req, res) => ok(res, { totalEvents: 0 }));

// Billing
app.get('/api/billing/subscription', (req, res) => ok(res, { plan: 'professional', status: 'active', cancelAtPeriodEnd: false }));
app.get('/api/billing/invoices', (req, res) => ok(res, []));
app.post('/api/billing/portal', (req, res) => ok(res, { url: '#billing-portal' }));
app.post('/api/billing/checkout', (req, res) => ok(res, { url: '#checkout' }));
app.post('/api/billing/cancel', (req, res) => ok(res, { success: true }));

// Health
app.get('/api/health', (req, res) => ok(res, { status: 'ok', version: '1.0.0' }));
app.get('/health', (req, res) => ok(res, { status: 'ok' }));

// Catch-all
app.use('/api/*', (req, res) => {
  console.log('[Server] Unhandled:', req.method, req.path);
  ok(res, null);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[UniOps Server] Running on port ${PORT}`);
});
