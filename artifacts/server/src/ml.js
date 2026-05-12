'use strict';

const _recStatus = {}; // { [id]: 'pending' | 'applied' | 'dismissed' }
const _patStatus = {}; // { [id]: 'active' | 'dismissed' }

function getCorrelations() {
  return [
    {
      id: 'corr-001',
      feature_x: 'Security Vulnerabilities',
      feature_y: 'Cloud Cost',
      correlation_coefficient: 0.87,
      label: 'Security Vulns ↔ Cloud Cost',
      insight: 'Every 10% increase in security vulnerabilities leads to ~15% cost increase within 3 days due to incident response and remediation overhead.',
      color: '#ef4444',
      x: 87, y: 0.87,
    },
    {
      id: 'corr-002',
      feature_x: 'CPU Usage',
      feature_y: 'Latency',
      correlation_coefficient: 0.87,
      label: 'CPU Usage ↔ Latency',
      insight: 'High CPU saturation (>75%) consistently causes P99 latency to spike beyond acceptable SLO thresholds.',
      color: '#f59e0b',
      x: 75, y: 0.87,
    },
    {
      id: 'corr-003',
      feature_x: 'Request Volume',
      feature_y: 'Latency',
      correlation_coefficient: 0.95,
      label: 'Requests ↔ Latency',
      insight: 'Near-perfect positive correlation indicates the API Gateway lacks sufficient horizontal scaling for traffic bursts.',
      color: '#10b981',
      x: 95, y: 0.95,
    },
    {
      id: 'corr-004',
      feature_x: 'Memory Usage',
      feature_y: 'Error Rate',
      correlation_coefficient: 0.73,
      label: 'Memory ↔ Error Rate',
      insight: 'Memory pressure above 80% correlates with OOM-related crashes and elevated 5xx error rates in the ml-trainer pod.',
      color: '#3b82f6',
      x: 80, y: 0.73,
    },
    {
      id: 'corr-005',
      feature_x: 'Deploy Frequency',
      feature_y: 'Pipeline Failures',
      correlation_coefficient: 0.68,
      label: 'Deploy Frequency ↔ Failures',
      insight: 'Rapid deployment cadence without adequate testing gates increases pipeline failure rate proportionally.',
      color: '#8b5cf6',
      x: 65, y: 0.68,
    },
  ];
}

function getRadarData() {
  return [
    { subject: 'Performance',    A: 82 },
    { subject: 'Reliability',    A: 88 },
    { subject: 'Security',       A: 76 },
    { subject: 'Cost Efficiency',A: 85 },
    { subject: 'Scalability',    A: 79 },
  ];
}

function getModelStatus() {
  return {
    workload_predictor: { name: 'LSTM Workload Predictor', algorithm: 'LSTM', accuracy: 92, is_fitted: true, trained_at: new Date(Date.now() - 2 * 86400000).toISOString() },
    cost_forecaster:    { name: 'Random Forest Cost Forecaster', algorithm: 'Random Forest', accuracy: 94, is_fitted: true, trained_at: new Date(Date.now() - 86400000).toISOString() },
    anomaly_detector:   { name: 'Isolation Forest Detector', algorithm: 'Isolation Forest', accuracy: 88, is_fitted: true, trained_at: new Date(Date.now() - 3 * 86400000).toISOString() },
    threat_classifier:  { name: 'XGBoost Threat Classifier', algorithm: 'XGBoost', accuracy: 91, is_fitted: true, trained_at: new Date(Date.now() - 4 * 86400000).toISOString() },
  };
}

function getPredictions() {
  const now = Date.now();
  const baseLoad = 4800;
  const points = [];
  for (let i = -24; i <= 24; i++) {
    const ts    = now + i * 3600000;
    const hour  = new Date(ts).getHours();
    const daily = 0.55 + 0.45 * Math.sin(((hour - 6) / 24) * 2 * Math.PI + 0.5);
    const trend = i > 0 ? 1 + (i / 24) * 0.3 : 1;
    const noise = 0.93 + (Math.abs(Math.sin(i * 7.3)) * 0.14);
    const actual    = i <= 0 ? Math.round(baseLoad * daily * noise) : null;
    const predicted = Math.round(baseLoad * daily * trend * 0.98);
    points.push({
      hour: i,
      label: i === 0 ? 'Now' : i < 0 ? `${Math.abs(i)}h ago` : `+${i}h`,
      timestamp: new Date(ts).toISOString(),
      actual,
      predicted,
    });
  }
  return points;
}

function getPredictionSummary() {
  return {
    workload: { current: 4800, predicted: 6240, change_pct: 30,  model: 'LSTM',             accuracy: 92, confidence: 'High',   action: 'Consider scaling API Gateway before peak hours at +12h' },
    cost:     { current: 415,  predicted: 485,  change_pct: 17,  model: 'Random Forest',    accuracy: 94, confidence: 'High',   unit: '$' },
    deploys:  { current: 8,    predicted: 6,    change_pct: -25, model: 'XGBoost',          accuracy: 78, confidence: 'Medium', label: 'Deploy Failures' },
    vulns:    { current: 3,    predicted: 5,    change_pct: 67,  model: 'Isolation Forest', accuracy: 85, confidence: 'High',   label: 'Vulnerabilities' },
  };
}

function getPatterns() {
  const raw = [
    {
      id: 'PAT-001', pattern_type: 'Periodic Spike', severity: 'medium', confidence_score: 94,
      description: 'Traffic spikes every Friday between 2–5 PM UTC. Pattern detected for 6 consecutive weeks with 94% regularity.',
      impact: 'Performance', affected_services: ['API Gateway', 'Frontend'],
      algorithm: 'Time Series Decomposition',
      recommendation: 'Create a pre-scaling alert rule to add capacity 30 min before Friday 2 PM UTC.',
      discovered_at: new Date(Date.now() - 3 * 86400000).toISOString(),
    },
    {
      id: 'PAT-002', pattern_type: 'Resource Leak', severity: 'high', confidence_score: 88,
      description: 'Memory usage in ml-trainer pod increases 5% daily without corresponding workload increase. Likely memory leak in data preprocessing pipeline.',
      impact: 'Cost + Performance', affected_services: ['ml-trainer'],
      algorithm: 'Isolation Forest',
      recommendation: 'Restart pod and apply patch for data buffer not released after batch processing.',
      discovered_at: new Date(Date.now() - 86400000).toISOString(),
    },
    {
      id: 'PAT-003', pattern_type: 'Cost Drift', severity: 'low', confidence_score: 91,
      description: 'RDS storage costs increase 3% MoM without measurable usage change. Likely caused by incremental backup accumulation.',
      impact: 'Cost', affected_services: ['RDS Databases'],
      algorithm: 'Time Series Analysis',
      recommendation: 'Investigate RDS automated backup retention policy and snapshot lifecycle rules.',
      discovered_at: new Date(Date.now() - 7 * 86400000).toISOString(),
    },
    {
      id: 'PAT-004', pattern_type: 'Pipeline Anomaly', severity: 'high', confidence_score: 86,
      description: 'Pipeline failure rate spikes 3× every time more than 3 PRs are merged within a 1-hour window. Indicates missing merge queue or integration test bottleneck.',
      impact: 'Reliability', affected_services: ['CI Pipeline', 'GitHub Actions'],
      algorithm: 'Isolation Forest',
      recommendation: 'Enable merge queue in GitHub to serialize builds and prevent test interference.',
      discovered_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    },
  ];
  return raw.map(p => ({ ...p, status: _patStatus[p.id] || 'active' }));
}

function getRecommendations() {
  const raw = [
    {
      id: 'REC-001', priority: 'critical', category: 'Cost', confidence_score: 96,
      title: 'Purchase RDS Reserved Instances',
      description: 'Current on-demand RDS usage (4× db.r5.xlarge) has been running at >85% for 45+ days. 1-year RI purchase saves 40%.',
      expected_impact: 'Save $2,850/month',
      effort: 'low', time_estimate: '1 day',
      steps: [
        'Analyze current RDS usage patterns (confirmed: 45 days >85% utilization)',
        'Navigate to RDS Reserved Instances console and select 1-year No Upfront plan',
        'Apply purchase for 4× db.r5.xlarge in us-east-1',
      ],
      algorithm: 'Random Forest + Cost Analysis',
    },
    {
      id: 'REC-002', priority: 'high', category: 'Performance', confidence_score: 92,
      title: 'Add Horizontal Auto-scaling for API Gateway',
      description: 'Correlated with PAT-001 (Friday traffic spikes), the API Gateway lacks auto-scaling rules. P99 latency hits 2.4s during peaks.',
      expected_impact: 'Reduce peak latency by 35%',
      effort: 'medium', time_estimate: '2 hours',
      steps: [
        'Create Target Tracking Scaling Policy based on RequestCountPerTarget',
        'Set scale-out threshold at 1,000 req/target with 2-minute cooldown',
        'Set scale-in threshold at 400 req/target with 5-minute cooldown',
      ],
      algorithm: 'Time Series + Correlation Analysis',
    },
    {
      id: 'REC-003', priority: 'high', category: 'Security', confidence_score: 98,
      title: 'Update npm Packages with Known Vulnerabilities',
      description: 'SAST scan identified 12 CVEs in production dependencies: 2 critical (CVE-2024-21890, CVE-2024-38361), 4 high, 6 medium.',
      expected_impact: 'Fix 12 CVEs including 2 critical RCE vulnerabilities',
      effort: 'medium', time_estimate: '3 days',
      steps: [
        'Run `npm audit fix` for auto-patchable packages (estimated 8/12)',
        'Manually update lodash →4.17.21 and path-to-regexp →6.3.0',
        'Update CI pipeline to fail on high+ CVEs going forward',
      ],
      algorithm: 'XGBoost Threat Classifier',
    },
    {
      id: 'REC-004', priority: 'medium', category: 'Cost', confidence_score: 89,
      title: 'Enable S3 Intelligent-Tiering for Analytics Buckets',
      description: '3 S3 buckets (4.2 TB combined) show access patterns consistent with Intelligent-Tiering eligibility — objects not accessed for 30+ days.',
      expected_impact: 'Save $680/month on storage costs',
      effort: 'low', time_estimate: '30 minutes',
      steps: [
        'Enable S3 Intelligent-Tiering on prod-logs-bucket, analytics-data, ml-training-data',
        'Set monitoring tier minimum object size to 128 KB',
      ],
      algorithm: 'Cost Drift Analysis + Usage Pattern',
    },
    {
      id: 'REC-005', priority: 'medium', category: 'Reliability', confidence_score: 87,
      title: 'Enable GitHub Merge Queue',
      description: 'Correlated with PAT-004 (pipeline anomaly): 3+ simultaneous merges cause 3× spike in pipeline failures. Merge queue serializes builds.',
      expected_impact: 'Reduce pipeline failure rate by 60%',
      effort: 'low', time_estimate: '1 hour',
      steps: [
        'Enable merge queue in GitHub repository settings',
        'Set merge method to Squash and require 1 status check',
      ],
      algorithm: 'Pattern Correlation Engine',
    },
  ];
  return raw.map(r => ({ ...r, status: _recStatus[r.id] || 'pending' }));
}

module.exports = {
  getCorrelations,
  getRadarData,
  getModelStatus,
  getPredictions,
  getPredictionSummary,
  getPatterns,
  getRecommendations,
  setRecStatus(id, status) { _recStatus[id] = status; },
  setPatStatus(id, status) { _patStatus[id] = status; },
};
