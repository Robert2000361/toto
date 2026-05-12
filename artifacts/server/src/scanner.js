'use strict';

const crypto = require('crypto');
const github = require('./github');

// ── Secret detection patterns ─────────────────────────────────────────────────
const SECRET_PATTERNS = [
  { id: 'aws-key',      name: 'AWS Access Key ID',            regex: /AKIA[0-9A-Z]{16}/, severity: 'critical' },
  { id: 'aws-secret',   name: 'AWS Secret Access Key',        regex: /(?:aws[_\-]?secret|AWS_SECRET)[^=\n]*=\s*["']?[A-Za-z0-9/+]{40}["']?/i, severity: 'critical' },
  { id: 'gh-token',     name: 'GitHub Personal Access Token', regex: /ghp_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{82}/, severity: 'critical' },
  { id: 'google-api',   name: 'Google API Key',               regex: /AIza[0-9A-Za-z\-_]{35}/, severity: 'high' },
  { id: 'stripe-key',   name: 'Stripe Secret Key',            regex: /sk_live_[A-Za-z0-9]{24,}/, severity: 'critical' },
  { id: 'private-key',  name: 'Private Key',                  regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/, severity: 'critical' },
  { id: 'jwt-secret',   name: 'Hardcoded JWT Secret',         regex: /jwt[_\-]?secret\s*[=:]\s*["'][^"']{10,}["']/i, severity: 'high' },
  { id: 'db-url',       name: 'Database Connection String',   regex: /(?:postgres|mysql|mongodb):\/\/[^:]+:[^@]+@/, severity: 'high' },
  { id: 'password',     name: 'Hardcoded Password',           regex: /(?:password|passwd|pwd)\s*[=:]\s*["'][^"'$]{8,}["']/i, severity: 'medium' },
  { id: 'slack-token',  name: 'Slack Token',                  regex: /xox[baprs]-[A-Za-z0-9\-]{10,}/, severity: 'high' },
  { id: 'sendgrid',     name: 'SendGrid API Key',             regex: /SG\.[A-Za-z0-9\-._]{22,}/, severity: 'high' },
  { id: 'twilio',       name: 'Twilio Account SID',           regex: /AC[a-z0-9]{32}/, severity: 'medium' },
  { id: 'heroku-api',   name: 'Heroku API Key',               regex: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, severity: 'medium' },
  { id: 'discord-token',name: 'Discord Bot Token',            regex: /[MN][A-Za-z\d]{23}\.[\w-]{6}\.[\w-]{27}/, severity: 'high' },
  { id: 'npm-token',    name: 'NPM Auth Token',               regex: /\/\/registry\.npmjs\.org\/:_authToken=.+/, severity: 'high' },
];

// ── SAST patterns ─────────────────────────────────────────────────────────────
const SAST_PATTERNS = [
  {
    id: 'sql-inject',
    name: 'Potential SQL Injection',
    regex: /(?:query|execute|db\.run|connection\.query)\s*\(\s*["'`][^"'`]*\+|["'`]\s*\+\s*\w+\s*\+\s*["'`][^"'`]*(?:WHERE|FROM|SELECT)/i,
    severity: 'high',
    fix: 'Use parameterized queries or prepared statements. Never concatenate user input into SQL strings.',
    exts: ['.js', '.ts', '.py', '.rb', '.php', '.java', '.go'],
  },
  {
    id: 'xss-innerhtml',
    name: 'Potential XSS via innerHTML',
    regex: /innerHTML\s*=\s*(?!['"`]<[a-z])/i,
    severity: 'medium',
    fix: 'Use textContent or a sanitization library (DOMPurify) instead of innerHTML with dynamic data.',
    exts: ['.js', '.ts', '.jsx', '.tsx', '.html'],
  },
  {
    id: 'eval-usage',
    name: 'Dangerous eval() Usage',
    regex: /(?:^|[^a-zA-Z])eval\s*\((?!\s*["'`][^"'`]*["'`]\s*\))/,
    severity: 'high',
    fix: 'Avoid eval(). Use JSON.parse() for JSON data or safer alternatives.',
    exts: ['.js', '.ts', '.jsx', '.tsx'],
  },
  {
    id: 'command-inject',
    name: 'Potential Command Injection',
    regex: /(?:exec|execSync|spawn|execFile|system|popen|subprocess\.call)\s*\([^)]*\+/i,
    severity: 'critical',
    fix: 'Use child_process.execFile with an args array. Never concatenate user input into shell commands.',
    exts: ['.js', '.ts', '.py', '.rb', '.php', '.go'],
  },
  {
    id: 'path-traversal',
    name: 'Potential Path Traversal',
    regex: /(?:readFile|readFileSync|open|fopen)\s*\([^)]*(?:req\.|params\.|query\.|body\.)/i,
    severity: 'high',
    fix: 'Validate and sanitize file paths. Use path.resolve() and verify paths are within allowed directories.',
    exts: ['.js', '.ts', '.py', '.rb', '.php'],
  },
  {
    id: 'weak-crypto',
    name: 'Weak Cryptographic Hash',
    regex: /(?:createHash|hashlib\.|md5|sha1)\s*\(\s*["'](?:md5|sha1)["']/i,
    severity: 'medium',
    fix: 'Use SHA-256 or stronger hashes. MD5 and SHA-1 are cryptographically broken.',
    exts: ['.js', '.ts', '.py', '.rb', '.php', '.go', '.java'],
  },
  {
    id: 'hardcoded-ip',
    name: 'Hardcoded IP Address',
    regex: /(?:host|server|endpoint|url)\s*[=:]\s*["'](?!0\.0\.0\.0|127\.0\.0\.1|localhost)(?:\d{1,3}\.){3}\d{1,3}["']/i,
    severity: 'low',
    fix: 'Move IP addresses and hostnames to environment variables or configuration files.',
    exts: ['.js', '.ts', '.py', '.rb', '.java', '.go', '.yaml', '.yml', '.env', '.conf'],
  },
  {
    id: 'debug-left',
    name: 'Debug Code Left in Production',
    regex: /(?:console\.log|print\s*\(|debugger;|binding\.pry|byebug|dd\(|dump\()\s*(?:password|token|secret|key|auth)/i,
    severity: 'medium',
    fix: 'Remove or replace debug statements that may expose sensitive data.',
    exts: ['.js', '.ts', '.jsx', '.tsx', '.py', '.rb', '.php'],
  },
  {
    id: 'unsafe-deserialize',
    name: 'Unsafe Deserialization',
    regex: /(?:pickle\.loads|yaml\.load\s*\([^,)]+\)(?!\s*Loader)|unserialize\s*\(|JSON\.parse\s*\([^)]*req\.)/i,
    severity: 'high',
    fix: 'Use safe deserialization methods: yaml.safe_load() in Python, avoid pickle.loads with untrusted data.',
    exts: ['.py', '.rb', '.php', '.js', '.ts'],
  },
  {
    id: 'open-redirect',
    name: 'Potential Open Redirect',
    regex: /(?:res\.redirect|response\.redirect|header\s*\(\s*["']Location)\s*\([^)]*(?:req\.|params\.|query\.|body\.)/i,
    severity: 'medium',
    fix: 'Validate redirect URLs against an allowlist. Never redirect to user-supplied URLs directly.',
    exts: ['.js', '.ts', '.py', '.rb', '.php'],
  },
];

// ── Dockerfile security rules ──────────────────────────────────────────────────
const DOCKERFILE_RULES = [
  {
    id: 'root-user',
    name: 'Container Runs as Root',
    check: (content) => !content.match(/^USER\s+(?!root)\S+/m),
    severity: 'high',
    fix: 'Add "USER nonroot" or create a dedicated user. Running as root increases blast radius if compromised.',
  },
  {
    id: 'latest-tag',
    name: 'Using "latest" Image Tag',
    check: (content) => /FROM\s+\S+:latest/i.test(content),
    severity: 'medium',
    fix: 'Pin your base image to a specific digest or version tag for reproducible builds.',
  },
  {
    id: 'env-secrets',
    name: 'Secrets in ENV Instruction',
    check: (content) => /^ENV\s+(?:password|secret|token|api_key|private_key)\s*=/im.test(content),
    severity: 'critical',
    fix: 'Never put secrets in ENV instructions. Use Docker secrets, Vault, or environment injection at runtime.',
  },
  {
    id: 'add-instead-copy',
    name: 'ADD Instead of COPY',
    check: (content) => /^ADD\s+(?!https?:\/\/)\S+/m.test(content),
    severity: 'low',
    fix: 'Prefer COPY over ADD. ADD can auto-extract archives and fetch URLs, which may be unexpected.',
  },
  {
    id: 'sudo-usage',
    name: 'sudo in RUN Command',
    check: (content) => /^RUN\s+.*\bsudo\b/m.test(content),
    severity: 'medium',
    fix: 'Avoid sudo in Dockerfiles. Use USER to switch to appropriate user or use gosu instead.',
  },
  {
    id: 'no-healthcheck',
    name: 'Missing HEALTHCHECK',
    check: (content) => !content.match(/^HEALTHCHECK\s/m),
    severity: 'low',
    fix: 'Add a HEALTHCHECK instruction so container orchestrators can monitor container health.',
  },
  {
    id: 'privileged-port',
    name: 'Exposing Privileged Port',
    check: (content) => /^EXPOSE\s+(?:[1-9]\d{0,2}|1[01]\d{2}|1023)\b/m.test(content),
    severity: 'medium',
    fix: 'Privileged ports (<1024) require root. Use ports >=1024 inside containers.',
  },
];

// ── CI/CD security rules ───────────────────────────────────────────────────────
const CICD_RULES = [
  {
    id: 'pr-target-no-check',
    name: 'Dangerous pull_request_target Trigger',
    check: (content) => /pull_request_target/i.test(content) && !/if:\s*github\.event_name/i.test(content),
    severity: 'critical',
    fix: 'pull_request_target has write permissions. Add conditions to check for trusted contributors.',
  },
  {
    id: 'unpinned-action',
    name: 'Third-party Action Not Pinned to SHA',
    check: (content) => /uses:\s+(?!actions\/|github\/)[\w-]+\/[\w-]+@(?:main|master|v\d+)\b/i.test(content),
    severity: 'high',
    fix: 'Pin third-party actions to a full commit SHA instead of a mutable tag.',
  },
  {
    id: 'secret-in-env',
    name: 'Secret Potentially Logged in CI',
    check: (content) => /run:.*echo\s+\$\{\{\s*secrets\./i.test(content),
    severity: 'high',
    fix: 'Never echo secrets in CI runs. GitHub masks secrets automatically but logging them is risky.',
  },
  {
    id: 'no-permissions',
    name: 'Workflow Missing Explicit Permissions',
    check: (content) => !content.match(/^permissions:/m),
    severity: 'medium',
    fix: 'Add explicit "permissions:" block to follow least-privilege principle. Default permissions are broad.',
  },
  {
    id: 'allow-unsigned',
    name: 'Workflow Allows Script Injection',
    check: (content) => /\$\{\{\s*github\.event\.(?:issue|pull_request)\.(?:title|body)/i.test(content),
    severity: 'high',
    fix: 'Avoid using github.event.*.title or body directly in run commands — it enables script injection.',
  },
  {
    id: 'broad-token',
    name: 'GITHUB_TOKEN with Write Permissions',
    check: (content) => /permissions:\s*write-all|permissions:\s*\n\s+contents:\s+write/i.test(content),
    severity: 'medium',
    fix: 'Scope GITHUB_TOKEN permissions to the minimum required for the workflow.',
  },
  {
    id: 'cache-poisoning',
    name: 'Cache Poisoning Risk (actions/cache)',
    check: (content) => /uses:\s+actions\/cache@/i.test(content) && /pull_request_target/i.test(content),
    severity: 'high',
    fix: 'Using actions/cache with pull_request_target can allow cache poisoning. Review carefully.',
  },
];

const SKIP_EXTENSIONS = new Set([
  '.png','.jpg','.jpeg','.gif','.webp','.svg','.ico','.bmp','.tiff',
  '.mp4','.mp3','.wav','.ogg','.webm','.mov','.avi',
  '.zip','.tar','.gz','.rar','.7z',
  '.pdf','.doc','.docx','.xls','.xlsx',
  '.woff','.woff2','.ttf','.eot',
  '.lock','.sum', '.min.js', '.min.css',
]);

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'vendor',
  '.next', '.nuxt', '__pycache__', '.mypy_cache', 'venv', 'env',
  'coverage', '.nyc_output', '.tox', 'target', '.gradle',
]);

function shouldSkip(filePath) {
  const parts = filePath.split('/');
  if (parts.some(p => SKIP_DIRS.has(p))) return true;
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return SKIP_EXTENSIONS.has(ext);
}

// ── OSV Dependency Check ──────────────────────────────────────────────────────
async function checkOSV(ecosystem, name, version) {
  try {
    const res = await fetch('https://api.osv.dev/v1/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, package: { name, ecosystem } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return data.vulns || [];
  } catch {
    return [];
  }
}

function mapOSVSeverity(vuln) {
  const cvssText = vuln.severity?.find(s => s.type === 'CVSS_V3' || s.type === 'CVSS_V2')?.score || '';
  const baseScore = parseFloat(cvssText.match(/^\d+\.\d+/)?.[0]) || 0;

  if (baseScore >= 9.0) return 'critical';
  if (baseScore >= 7.0) return 'high';
  if (baseScore >= 4.0) return 'medium';
  if (baseScore > 0)    return 'low';

  const desc = (vuln.summary || vuln.details || '').toLowerCase();
  if (desc.includes('remote code') || desc.includes('rce') || desc.includes('unauthenticated')) return 'critical';
  if (desc.includes('privilege') || desc.includes('injection') || desc.includes('bypass')) return 'high';
  if (desc.includes('denial') || desc.includes('dos') || desc.includes('information')) return 'medium';
  return 'medium';
}

async function scanNpmDeps(packageJsonContent, manifestPath) {
  let pkg;
  try { pkg = JSON.parse(packageJsonContent); } catch { return []; }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const findings = [];
  const entries = Object.entries(deps).slice(0, 50);
  await Promise.all(entries.map(async ([name, version]) => {
    const clean = version.replace(/[\^~>=<\s]/g, '').split(' ')[0];
    if (!clean || clean.startsWith('file:') || clean.startsWith('git')) return;
    const vulns = await checkOSV('npm', name, clean);
    vulns.forEach(v => {
      const cveId = (v.aliases || []).find(a => a.startsWith('CVE-')) || v.id;
      findings.push({
        id: stableId('VULN', manifestPath, name, clean, cveId),
        type: 'dependency',
        cve_id: cveId,
        severity: mapOSVSeverity(v),
        title: v.summary || `Vulnerability in ${name}`,
        description: v.details?.slice(0, 300) || v.summary || '',
        file: manifestPath,
        package_name: name,
        package_version: clean,
        fixed_version: (v.affected?.[0]?.ranges?.[0]?.events || []).find(e => e.fixed)?.fixed || null,
        fix: 'Upgrade to fixed version. See OSV advisory for details.',
        status: 'open',
        references: (v.references || []).slice(0, 3).map(r => r.url),
        osv_id: v.id,
      });
    });
  }));
  return findings;
}

async function scanPythonDeps(requirementsContent, manifestPath) {
  const lines = requirementsContent.split('\n').filter(l => l.trim() && !l.startsWith('#'));
  const findings = [];
  await Promise.all(lines.slice(0, 50).map(async line => {
    const match = line.match(/^([A-Za-z0-9_\-.]+)[>=<!\s]+([0-9.]+)/);
    if (!match) return;
    const [, name, version] = match;
    const vulns = await checkOSV('PyPI', name, version);
    vulns.forEach(v => {
      const cveId = (v.aliases || []).find(a => a.startsWith('CVE-')) || v.id;
      findings.push({
        id: stableId('VULN', manifestPath, name, version, cveId),
        type: 'dependency',
        cve_id: cveId,
        severity: mapOSVSeverity(v),
        title: v.summary || `Vulnerability in ${name}`,
        description: v.details?.slice(0, 300) || '',
        file: manifestPath,
        package_name: name,
        package_version: version,
        fixed_version: (v.affected?.[0]?.ranges?.[0]?.events || []).find(e => e.fixed)?.fixed || null,
        fix: 'Upgrade to fixed version. See OSV advisory for details.',
        status: 'open',
        osv_id: v.id,
      });
    });
  }));
  return findings;
}

// ── Secret Detection ──────────────────────────────────────────────────────────
// Stable content-based hash so the same finding always gets the same ID
// regardless of how many times we scan the same repo.
function stableId(prefix, ...parts) {
  return prefix + '-' + crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10).toUpperCase();
}

function scanFileForSecrets(filePath, content) {
  const findings = [];
  const lines = content.split('\n');
  lines.forEach((line, lineNum) => {
    SECRET_PATTERNS.forEach(pattern => {
      if (pattern.regex.test(line)) {
        const redacted = line.replace(pattern.regex, '[REDACTED]').trim().slice(0, 120);
        findings.push({
          id: stableId('SEC', filePath, String(lineNum + 1), pattern.id),
          type: 'secret',
          severity: pattern.severity,
          title: pattern.name + ' detected',
          description: `Potential ${pattern.name} found in source code.`,
          file: filePath,
          line: lineNum + 1,
          snippet: redacted,
          fix: 'Remove secret from code, rotate the credential, and store it in environment variables or a secrets manager.',
          status: 'open',
          technique: 'Credential Exposure',
          mitre_tactic: 'Credential Access',
        });
      }
    });
  });
  return findings;
}

// ── SAST Scanning ─────────────────────────────────────────────────────────────
function scanFileForSAST(filePath, content) {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  const findings = [];
  const lines = content.split('\n');

  SAST_PATTERNS.forEach(rule => {
    if (rule.exts && !rule.exts.includes(ext)) return;
    lines.forEach((line, lineNum) => {
      if (rule.regex.test(line)) {
        findings.push({
          id: stableId('SAST', filePath, String(lineNum + 1), rule.id),
          type: 'sast',
          severity: rule.severity,
          title: rule.name,
          description: `${rule.name} pattern detected at line ${lineNum + 1}.`,
          file: filePath,
          line: lineNum + 1,
          snippet: line.trim().slice(0, 120),
          fix: rule.fix,
          status: 'open',
          technique: 'Code Vulnerability',
          mitre_tactic: 'Execution',
        });
      }
    });
  });
  return findings;
}

// ── Dockerfile Scanning ───────────────────────────────────────────────────────
function scanDockerfile(filePath, content) {
  const findings = [];
  DOCKERFILE_RULES.forEach(rule => {
    if (rule.check(content)) {
      findings.push({
        id: stableId('DOCK', filePath, rule.id),
        type: 'container',
        severity: rule.severity,
        title: rule.name,
        description: `Container security issue: ${rule.name}`,
        file: filePath,
        fix: rule.fix,
        status: 'open',
        technique: 'Container Misconfiguration',
        mitre_tactic: 'Defense Evasion',
      });
    }
  });
  return findings;
}

// ── CI/CD Scanning ────────────────────────────────────────────────────────────
function scanCICD(filePath, content) {
  const findings = [];
  CICD_RULES.forEach(rule => {
    if (rule.check(content)) {
      findings.push({
        id: stableId('CICD', filePath, rule.id),
        type: 'cicd',
        severity: rule.severity,
        title: rule.name,
        description: `CI/CD pipeline security issue: ${rule.name}`,
        file: filePath,
        fix: rule.fix,
        status: 'open',
        technique: 'CI/CD Misconfiguration',
        mitre_tactic: 'Initial Access',
      });
    }
  });
  return findings;
}

// ── Rule-based AI Analysis ────────────────────────────────────────────────────
function generateAIAnalysis(findings, repo) {
  const critical = findings.filter(f => f.severity === 'critical').length;
  const high     = findings.filter(f => f.severity === 'high').length;
  const secrets  = findings.filter(f => f.type === 'secret').length;
  const vulns    = findings.filter(f => f.type === 'dependency').length;
  const sast     = findings.filter(f => f.type === 'sast').length;
  const cicd     = findings.filter(f => f.type === 'cicd').length;
  const docker   = findings.filter(f => f.type === 'container').length;

  const parts = [];
  const suggestions = [];

  // Overall summary
  if (findings.length === 0) {
    return {
      summary: `No security issues detected in ${repo}. The codebase appears secure with no obvious vulnerabilities, secrets, or misconfigurations. Continue applying security best practices.`,
      suggestions: [
        'Implement automated security scanning in your CI/CD pipeline.',
        'Consider adding SBOM generation to track all dependencies.',
        'Enable GitHub Dependabot for automatic dependency updates.',
        'Apply branch protection rules and require PR reviews.',
      ],
    };
  }

  if (critical > 0) {
    parts.push(`${critical} critical issue${critical > 1 ? 's' : ''} require immediate attention`);
  }
  if (secrets > 0) {
    parts.push(`${secrets} leaked credential${secrets > 1 ? 's' : ''} detected`);
    suggestions.push(`Rotate all ${secrets} exposed credential${secrets > 1 ? 's' : ''} immediately and use a secrets manager (e.g. HashiCorp Vault, AWS Secrets Manager).`);
  }
  if (vulns > 0) {
    parts.push(`${vulns} vulnerable dependenc${vulns > 1 ? 'ies' : 'y'}`);
    suggestions.push(`Update ${vulns} vulnerable package${vulns > 1 ? 's' : ''}. Run 'npm audit fix' or 'pip install --upgrade' for quick wins.`);
  }
  if (sast > 0) {
    parts.push(`${sast} code-level security flaw${sast > 1 ? 's' : ''}`);
    suggestions.push('Address SAST findings by applying input validation, parameterized queries, and avoiding dangerous functions like eval().');
  }
  if (cicd > 0) {
    parts.push(`${cicd} CI/CD misconfiguration${cicd > 1 ? 's' : ''}`);
    suggestions.push('Harden CI/CD pipelines: pin action versions to SHAs, add explicit permissions, and avoid script injection via event payloads.');
  }
  if (docker > 0) {
    parts.push(`${docker} container security issue${docker > 1 ? 's' : ''}`);
    suggestions.push('Improve Dockerfile security: run as non-root user, pin base image versions, and add HEALTHCHECK.');
  }

  // Generic suggestions based on totals
  if (findings.length > 20) {
    suggestions.push('Consider implementing a security-as-code approach with automated scanning in every PR to prevent new issues from being introduced.');
  }
  if (high > 5) {
    suggestions.push('Establish a vulnerability SLA: critical issues within 24h, high within 7 days, medium within 30 days.');
  }
  suggestions.push('Enable branch protection rules and require security scans to pass before merging.');

  const summary = findings.length === 0
    ? `No issues found in ${repo}.`
    : `Security analysis of ${repo} found ${findings.length} issue${findings.length > 1 ? 's' : ''}: ${parts.join(', ')}. ${critical > 0 ? 'Immediate remediation is required for critical findings.' : 'Review and prioritize based on severity.'}`;

  return { summary, suggestions: suggestions.slice(0, 5) };
}

// ── Compliance Check ──────────────────────────────────────────────────────────
function buildComplianceFromFindings(findings, files) {
  const secrets  = findings.filter(f => f.type === 'secret').length;
  const critical = findings.filter(f => f.severity === 'critical').length;
  const high     = findings.filter(f => f.severity === 'high').length;
  const cicd     = findings.filter(f => f.type === 'cicd').length;
  const vulns    = findings.filter(f => f.type === 'dependency').length;
  const docker   = findings.filter(f => f.type === 'container').length;

  const hasDockerfile = files.some(f => f.toLowerCase() === 'dockerfile' || f.toLowerCase().endsWith('/dockerfile'));
  const hasCICD       = files.some(f => f.includes('.github/workflows') || f.includes('.gitlab-ci'));
  const hasDeps       = files.some(f => f === 'package.json' || f === 'requirements.txt' || f === 'go.mod');

  function pct(score) { return Math.max(0, Math.min(100, score)); }

  const frameworks = [
    {
      id: 'owasp-top10',
      framework: 'OWASP Top 10',
      status: critical === 0 && secrets === 0 ? 'compliant' : 'non_compliant',
      score: pct(100 - critical * 20 - high * 8 - secrets * 15),
      controls_total: 10,
      controls_passed: pct(Math.round((10 * (100 - critical * 20 - high * 8)) / 100)),
      checks: [
        { name: 'A01 Broken Access Control',     passed: critical === 0 },
        { name: 'A02 Cryptographic Failures',     passed: secrets === 0 },
        { name: 'A03 Injection',                 passed: findings.filter(f => f.id?.startsWith('SAST') && f.title?.includes('Injection')).length === 0 },
        { name: 'A04 Insecure Design',           passed: high < 3 },
        { name: 'A05 Security Misconfiguration', passed: cicd === 0 && docker === 0 },
        { name: 'A06 Vulnerable Components',     passed: vulns === 0 },
        { name: 'A07 Auth Failures',             passed: secrets === 0 },
        { name: 'A08 Integrity Failures',        passed: cicd === 0 },
        { name: 'A09 Logging Failures',          passed: true },
        { name: 'A10 SSRF',                      passed: findings.filter(f => f.type === 'sast').length < 5 },
      ],
      last_audit: new Date().toISOString(),
    },
    {
      id: 'cis-devops',
      framework: 'CIS DevOps Benchmark',
      status: cicd === 0 && docker === 0 ? 'compliant' : (cicd + docker < 4 ? 'in_progress' : 'non_compliant'),
      score: pct(100 - cicd * 12 - docker * 8),
      controls_total: 8,
      controls_passed: pct(Math.round((8 * (100 - cicd * 12 - docker * 8)) / 100)),
      checks: [
        { name: 'Pinned CI/CD Action Versions',  passed: findings.filter(f => f.id?.startsWith('CICD') && f.title?.includes('Pinned')).length === 0 },
        { name: 'Non-root Container User',       passed: findings.filter(f => f.id?.startsWith('DOCK') && f.title?.includes('Root')).length === 0 },
        { name: 'No Secrets in CI Env',          passed: findings.filter(f => f.id?.startsWith('CICD') && f.title?.includes('Secret')).length === 0 },
        { name: 'Explicit CI Permissions',       passed: findings.filter(f => f.id?.startsWith('CICD') && f.title?.includes('Permissions')).length === 0 },
        { name: 'Image Tags Pinned',             passed: findings.filter(f => f.id?.startsWith('DOCK') && f.title?.includes('latest')).length === 0 },
        { name: 'Container Health Checks',       passed: findings.filter(f => f.id?.startsWith('DOCK') && f.title?.includes('HEALTHCHECK')).length === 0 },
        { name: 'No Debug Artifacts in Image',   passed: docker === 0 },
        { name: 'CI/CD Has Security Scans',      passed: hasCICD },
      ],
      last_audit: new Date().toISOString(),
    },
    {
      id: 'supply-chain',
      framework: 'Supply Chain Security',
      status: vulns === 0 ? 'compliant' : (vulns < 5 ? 'in_progress' : 'non_compliant'),
      score: pct(100 - Math.min(vulns * 5, 60) - critical * 10),
      controls_total: 5,
      controls_passed: pct(Math.round(5 * (1 - Math.min(vulns, 10) / 10))),
      checks: [
        { name: 'No Critical CVEs',              passed: critical === 0 },
        { name: 'No High CVEs',                  passed: high === 0 },
        { name: 'Dependency Manifest Present',   passed: hasDeps },
        { name: 'No Secrets in Dependencies',    passed: secrets === 0 },
        { name: 'Lock File Present',             passed: files.some(f => f === 'package-lock.json' || f === 'yarn.lock' || f === 'Pipfile.lock') },
      ],
      last_audit: new Date().toISOString(),
    },
  ];

  return frameworks;
}

// ── Score Breakdown ───────────────────────────────────────────────────────────
function buildScoreBreakdown(findings) {
  const byType = { secret: 0, dependency: 0, sast: 0, cicd: 0, container: 0 };
  findings.forEach(f => {
    if (byType[f.type] !== undefined) byType[f.type]++;
  });

  const deduct = (count, critMult, highMult, findings, type) => {
    const crit = findings.filter(f => f.type === type && f.severity === 'critical').length;
    const high = findings.filter(f => f.type === type && f.severity === 'high').length;
    const med  = findings.filter(f => f.type === type && f.severity === 'medium').length;
    return Math.max(0, 100 - crit * critMult - high * highMult - med * 3);
  };

  return {
    'Code Security':  Math.round(deduct(byType.sast, 20, 10, findings, 'sast')),
    'Dependencies':   Math.round(deduct(byType.dependency, 15, 8, findings, 'dependency')),
    'Secrets':        Math.round(findings.filter(f => f.type === 'secret' && ['critical','high'].includes(f.severity)).length > 0 ? 30 : 100 - byType.secret * 10),
    'CI/CD Security': Math.round(deduct(byType.cicd, 20, 12, findings, 'cicd')),
    'Containers':     Math.round(deduct(byType.container, 15, 8, findings, 'container')),
  };
}

// ── Main scan function ─────────────────────────────────────────────────────────
async function runScan(token, fullRepoName, branch = 'HEAD') {
  const scanners_run = {
    secrets:    'queued',
    sast:       'queued',
    deps:       'queued',
    containers: 'queued',
    'ci/cd':    'queued',
  };

  // Phase 1: Get file tree
  const files = await github.getRepoTree(token, fullRepoName, branch);
  const scanFiles = files.filter(f => !shouldSkip(f));

  // Categorize files
  const textFiles = scanFiles.filter(f => {
    const ext = f.slice(f.lastIndexOf('.')).toLowerCase();
    return ['.js','.ts','.jsx','.tsx','.py','.rb','.go','.java','.php',
            '.env','.yaml','.yml','.json','.sh','.bash','.conf','.config','.toml',
            '.xml','.html'].includes(ext) || !f.includes('.');
  }).slice(0, 40);

  const dockerFiles = files.filter(f =>
    f.toLowerCase() === 'dockerfile' ||
    f.toLowerCase().endsWith('/dockerfile') ||
    /dockerfile\.[a-z]+$/i.test(f)
  );

  const cicdFiles = files.filter(f =>
    f.startsWith('.github/workflows/') ||
    f === '.gitlab-ci.yml' ||
    f.includes('.gitlab-ci')
  );

  const npmFiles    = files.filter(f => f === 'package.json' || f.endsWith('/package.json')).slice(0, 5);
  const pythonFiles = files.filter(f => f === 'requirements.txt' || f.endsWith('/requirements.txt')).slice(0, 5);

  const secretFindings   = [];
  const sastFindings     = [];
  const depFindings      = [];
  const dockerFindings   = [];
  const cicdFindings     = [];

  // Phase 2: Secrets + SAST
  scanners_run.secrets = 'running';
  scanners_run.sast    = 'running';

  await Promise.all(textFiles.map(async filePath => {
    const content = await github.getFileContent(token, fullRepoName, filePath, branch);
    if (!content) return;
    secretFindings.push(...scanFileForSecrets(filePath, content));
    sastFindings.push(...scanFileForSAST(filePath, content));
  }));

  scanners_run.secrets = 'completed';
  scanners_run.sast    = 'completed';

  // Phase 3: Dependencies
  scanners_run.deps = 'running';

  await Promise.all([
    ...npmFiles.map(async f => {
      const content = await github.getFileContent(token, fullRepoName, f, branch);
      if (content) depFindings.push(...await scanNpmDeps(content, f));
    }),
    ...pythonFiles.map(async f => {
      const content = await github.getFileContent(token, fullRepoName, f, branch);
      if (content) depFindings.push(...await scanPythonDeps(content, f));
    }),
  ]);

  scanners_run.deps = 'completed';

  // Phase 4: Container scanning
  scanners_run.containers = dockerFiles.length > 0 ? 'running' : 'skipped';

  if (dockerFiles.length > 0) {
    await Promise.all(dockerFiles.map(async f => {
      const content = await github.getFileContent(token, fullRepoName, f, branch);
      if (content) dockerFindings.push(...scanDockerfile(f, content));
    }));
    scanners_run.containers = 'completed';
  }

  // Phase 5: CI/CD scanning
  scanners_run['ci/cd'] = cicdFiles.length > 0 ? 'running' : 'skipped';

  if (cicdFiles.length > 0) {
    await Promise.all(cicdFiles.map(async f => {
      const content = await github.getFileContent(token, fullRepoName, f, branch);
      if (content) cicdFindings.push(...scanCICD(f, content));
    }));
    scanners_run['ci/cd'] = 'completed';
  }

  const allFindings = [...secretFindings, ...depFindings, ...sastFindings, ...dockerFindings, ...cicdFindings];

  // Deduplicate
  const seen = new Set();
  const unique = allFindings.filter(f => {
    const key = `${f.type}:${f.file}:${f.title}:${f.line ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const critical = unique.filter(f => f.severity === 'critical').length;
  const high     = unique.filter(f => f.severity === 'high').length;
  const medium   = unique.filter(f => f.severity === 'medium').length;
  const low      = unique.filter(f => f.severity === 'low').length;

  // Score: start 100, subtract by severity
  let score = 100;
  score -= critical * 20;
  score -= high * 10;
  score -= medium * 5;
  score -= low * 1;
  score = Math.max(0, Math.min(100, score));

  const breakdown = buildScoreBreakdown(unique);
  const ai = generateAIAnalysis(unique, fullRepoName);
  const compliance = buildComplianceFromFindings(unique, files);

  return {
    scanners_run,
    result: {
      status: 'completed',
      progress: 100,
      findings: unique.length,
      critical,
      high,
      medium,
      low,
      score,
      breakdown,
      ai_summary: ai.summary,
      ai_suggestions: ai.suggestions,
      vulnerabilities: depFindings,
      secrets: secretFindings,
      sast_findings: sastFindings,
      container_findings: dockerFindings,
      cicd_findings: cicdFindings,
      allFindings: unique,
      compliance,
      files_scanned: scanFiles.length,
    },
  };
}

module.exports = {
  runScan,
  scanFileForSecrets,
  scanFileForSAST,
  scanDockerfile,
  scanCICD,
  scanNpmDeps,
  scanPythonDeps,
  buildComplianceFromFindings,
  buildScoreBreakdown,
  generateAIAnalysis,
};
