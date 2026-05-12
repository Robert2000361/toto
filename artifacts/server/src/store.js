'use strict';
const fs = require('fs');
const crypto = require('crypto');

const path = require('path');
const STORE_FILE = process.env.STORE_FILE || path.join(__dirname, '..', 'uniops-store.json');

let _integrations = [];
let _scans        = new Map();
let _threatStatus = {};   // { [threatId]: 'resolved' | 'suppressed' }
let _users = [
  {
    id: 'usr-001', email: 'admin@demo.io', firstName: 'Admin', lastName: 'User',
    displayName: 'Admin User', role: 'admin', status: 'active',
    companyId: 'tenant-001', permissions: [{ resource: '*', actions: ['read','write','delete','admin'] }],
    createdAt: new Date(Date.now() - 90 * 86400000).toISOString(),
    updatedAt: new Date().toISOString(), twoFactorEnabled: false, emailVerified: true,
  },
];

function load() {
  try {
    const raw  = fs.readFileSync(STORE_FILE, 'utf8');
    const data = JSON.parse(raw);
    _integrations = data.integrations || [];
    _threatStatus = data.threatStatus  || {};
    // Re-hydrate scans from persisted array
    const scansArr = data.scans || [];
    _scans = new Map(scansArr.map(s => [s.id, s]));
  } catch {}
}

function save() {
  try {
    const scansArr = [];
    _scans.forEach(s => scansArr.push(s));
    fs.writeFileSync(STORE_FILE, JSON.stringify({
      integrations: _integrations,
      threatStatus: _threatStatus,
      scans: scansArr,
    }, null, 2));
  } catch {}
}

// ── Integration catalog seeds ─────────────────────────────────────────────────
const INTEGRATION_SEEDS = [
  { type: 'github',     name: 'GitHub',     status: 'disconnected', description: 'Repositories, Actions CI/CD pipelines' },
  { type: 'gitlab',     name: 'GitLab',     status: 'disconnected', description: 'GitLab CI/CD and repository monitoring' },
  { type: 'kubernetes', name: 'Kubernetes', status: 'disconnected', description: 'Cluster monitoring, pods and deployments' },
  { type: 'aws',        name: 'Amazon Web Services', status: 'disconnected', description: 'EC2, S3, RDS, and 200+ AWS services' },
  { type: 'gcp',        name: 'Google Cloud', status: 'disconnected', description: 'GKE, Cloud Run, BigQuery and more' },
  { type: 'azure',      name: 'Microsoft Azure', status: 'disconnected', description: 'AKS, Azure Monitor and Azure services' },
  { type: 'slack',      name: 'Slack',      status: 'disconnected', description: 'Send alerts and reports to Slack channels' },
];

function seedDefaults() {
  const existingTypes = new Set(_integrations.map(i => i.type || i.provider));
  INTEGRATION_SEEDS.forEach(seed => {
    if (!existingTypes.has(seed.type)) {
      _integrations.push({
        id: 'int-' + seed.type,
        type: seed.type,
        provider: seed.type,
        name: seed.name,
        status: 'disconnected',
        description: seed.description,
        credentials: {},
        config: {},
        createdAt: new Date().toISOString(),
        lastSync: null,
      });
    }
  });
}

load();
seedDefaults();

// ── Integrations ──────────────────────────────────────────────────────────────
const integrations = {
  list() { return _integrations; },
  get(id) { return _integrations.find(i => i.id === id) || null; },
  findByProvider(provider) { return _integrations.filter(i => i.provider === provider); },
  findConnected(provider) {
    return _integrations.filter(i => i.provider === provider && i.status === 'connected');
  },
  create(data) {
    const integration = {
      id: 'int-' + crypto.randomUUID().slice(0, 8),
      status: 'connected',
      createdAt: new Date().toISOString(),
      lastSync: new Date().toISOString(),
      ...data,
    };
    _integrations.push(integration);
    save();
    return integration;
  },
  update(id, data) {
    const idx = _integrations.findIndex(i => i.id === id);
    if (idx === -1) return null;
    _integrations[idx] = { ..._integrations[idx], ...data, updatedAt: new Date().toISOString() };
    save();
    return _integrations[idx];
  },
  delete(id) {
    _integrations = _integrations.filter(i => i.id !== id);
    save();
  },
};

// ── Scans ─────────────────────────────────────────────────────────────────────
const scans = {
  get(id) { return _scans.get(id) || null; },
  set(id, data) { _scans.set(id, data); save(); },
  update(id, data) {
    const existing = _scans.get(id) || {};
    _scans.set(id, { ...existing, ...data });
    save();
    return _scans.get(id);
  },
  list() {
    const arr = [];
    _scans.forEach(s => arr.push(s));
    return arr.sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  },
};

// ── Threat status overrides (resolve / suppress) ──────────────────────────────
const threatStatus = {
  get(id)         { return _threatStatus[id] || null; },
  set(id, status) { _threatStatus[id] = status; save(); },
  all()           { return _threatStatus; },
};

// ── Users ─────────────────────────────────────────────────────────────────────
const users = {
  findByEmail(email) { return _users.find(u => u.email === email) || null; },
  get(id) { return _users.find(u => u.id === id) || null; },
  list() { return _users; },
  upsert(email, data) {
    let user = _users.find(u => u.email === email);
    if (user) {
      Object.assign(user, data);
    } else {
      user = { id: 'usr-' + crypto.randomUUID().slice(0, 8), email, ...data };
      _users.push(user);
    }
    return user;
  },
};

module.exports = { integrations, scans, users, threatStatus };
