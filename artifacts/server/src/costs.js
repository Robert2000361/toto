'use strict';

const {
  CostExplorerClient,
  GetCostAndUsageCommand,
  GetCostForecastCommand,
  GetAnomaliesCommand,
  GetRightsizingRecommendationCommand,
} = require('@aws-sdk/client-cost-explorer');

// In-memory status overrides (session-scoped – survive until server restart)
const _anomalyStatus = {};
const _savingStatus  = {};

// ── Helpers ────────────────────────────────────────────────────────────────────
function dateStr(d) {
  return d.toISOString().slice(0, 10);
}
function startOfMonth() {
  const d = new Date();
  return dateStr(new Date(d.getFullYear(), d.getMonth(), 1));
}
function todayStr() {
  return dateStr(new Date());
}
function tomorrowStr() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return dateStr(d);
}
function startOfNextMonth() {
  const d = new Date();
  return dateStr(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}
function startOfYear() {
  return `${new Date().getFullYear()}-01-01`;
}
function daysInMonth() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
}
function dayOfMonth() {
  return new Date().getDate();
}

function makeClient(creds) {
  return new CostExplorerClient({
    region: creds.region || 'us-east-1',
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      ...(creds.sessionToken ? { sessionToken: creds.sessionToken } : {}),
    },
  });
}

// ── getServiceData ─────────────────────────────────────────────────────────────
async function getServiceData(creds) {
  if (!creds) return [];
  const client = makeClient(creds);
  const today  = todayStr();
  const start  = startOfMonth();
  // Cost Explorer End must be strictly after Start; if today == start (1st of month), shift by 1 day
  const end = today > start ? today : tomorrowStr();
  try {
    const res = await client.send(new GetCostAndUsageCommand({
      TimePeriod: { Start: start, End: end },
      Granularity: 'MONTHLY',
      Metrics: ['UnblendedCost'],
      GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
    }));
    const groups = res.ResultsByTime?.[0]?.Groups ?? [];
    return groups
      .map((g, i) => {
        const service = g.Keys?.[0] ?? 'Unknown';
        const raw     = parseFloat(g.Metrics?.UnblendedCost?.Amount ?? '0');
        const mtd     = parseFloat(raw.toFixed(6));
        return { id: `svc-${i}`, service, provider: 'aws', mtd, prev_mtd: 0, change_pct: 0 };
      })
      .filter(s => s.mtd >= 0.000001)
      .sort((a, b) => b.mtd - a.mtd);
  } catch (e) {
    console.error('[costs] getServiceData error:', e.message);
    return [];
  }
}

// ── getSummary ─────────────────────────────────────────────────────────────────
async function getSummary(creds) {
  const empty = { mtd: 0, forecast: 0, budget: null, trend_pct: null, daily_avg: 0, projected: 0, ytd: 0, remaining: null, budget_pct: null, connected: false };
  if (!creds) return empty;

  try {
    const client   = makeClient(creds);
    const services = await getServiceData(creds);
    const mtd      = Math.round(services.reduce((a, s) => a + s.mtd, 0) * 100) / 100;
    const dom      = dayOfMonth();
    const dim      = daysInMonth();
    const daily    = dom > 0 ? mtd / dom : 0;

    // YTD spend
    let ytd = mtd;
    try {
      const ytdRes = await client.send(new GetCostAndUsageCommand({
        TimePeriod: { Start: startOfYear(), End: todayStr() > startOfYear() ? todayStr() : tomorrowStr() },
        Granularity: 'MONTHLY',
        Metrics: ['UnblendedCost'],
      }));
      ytd = (ytdRes.ResultsByTime ?? []).reduce((a, r) => a + parseFloat(r.Total?.UnblendedCost?.Amount ?? '0'), 0);
      ytd = Math.round(ytd * 100) / 100;
    } catch {}

    // Month-end forecast via Cost Explorer
    let forecast = Math.round(daily * dim * 100) / 100;
    const nextMonthStart = startOfNextMonth();
    const tomorrow       = tomorrowStr();
    if (tomorrow < nextMonthStart) {
      try {
        const fRes = await client.send(new GetCostForecastCommand({
          TimePeriod: { Start: tomorrow, End: nextMonthStart },
          Metric: 'UNBLENDED_COST',
          Granularity: 'MONTHLY',
        }));
        const remaining = parseFloat(fRes.Total?.Amount ?? '0');
        forecast = Math.round((mtd + remaining) * 100) / 100;
      } catch {}
    }

    return {
      mtd,
      forecast,
      budget: null,
      trend_pct: null,
      daily_avg: Math.round(daily * 100) / 100,
      projected: forecast,
      ytd,
      remaining: null,
      budget_pct: null,
      connected: true,
    };
  } catch (e) {
    console.error('[costs] getSummary error:', e.message);
    return { ...arguments[0] !== undefined ? { connected: true } : {}, mtd: 0, forecast: 0, budget: null, trend_pct: null, daily_avg: 0, projected: 0, ytd: 0, remaining: null, budget_pct: null, connected: true };
  }
}

// ── getForecast ────────────────────────────────────────────────────────────────
async function getForecast(creds) {
  const empty = { points: [], accuracy: null, eom_forecast: 0, budget: null, over_budget: null, insight: null, connected: false };
  if (!creds) return empty;

  try {
    const client = makeClient(creds);
    const today  = new Date();
    const start  = startOfMonth();
    const todayS = todayStr();
    const nextM  = startOfNextMonth();
    const end    = todayS > start ? todayS : tomorrowStr();
    const dim    = daysInMonth();

    // Daily actuals for this month
    const actualRes = await client.send(new GetCostAndUsageCommand({
      TimePeriod: { Start: start, End: end },
      Granularity: 'DAILY',
      Metrics: ['UnblendedCost'],
    }));

    // Build cumulative actual points
    let cumAct = 0;
    const actualByDay = {};
    for (const period of actualRes.ResultsByTime ?? []) {
      const day   = new Date(period.TimePeriod.Start).getDate();
      const amt   = parseFloat(period.Total?.UnblendedCost?.Amount ?? '0');
      cumAct += amt;
      actualByDay[day] = Math.round(cumAct * 100) / 100;
    }

    const mtdTotal = cumAct;
    const domNow   = today.getDate();
    const daily    = domNow > 0 ? mtdTotal / domNow : 0;

    // Forecast for remaining days
    let eom_forecast = Math.round(daily * dim * 100) / 100;
    let forecastPts  = {};

    const tomorrow = tomorrowStr();
    if (tomorrow < nextM) {
      try {
        const fRes = await client.send(new GetCostForecastCommand({
          TimePeriod: { Start: tomorrow, End: nextM },
          Metric: 'UNBLENDED_COST',
          Granularity: 'DAILY',
        }));
        let cumPred = mtdTotal;
        for (const period of fRes.ForecastResultsByTime ?? []) {
          const day  = new Date(period.TimePeriod.Start).getDate();
          const amt  = parseFloat(period.MeanValue ?? '0');
          cumPred += amt;
          forecastPts[day] = Math.round(cumPred * 100) / 100;
        }
        eom_forecast = Math.round(cumPred * 100) / 100;
      } catch {}
    }

    // Merge into per-day points
    const points = [];
    for (let d = 1; d <= dim; d++) {
      points.push({
        day:       d,
        date:      new Date(today.getFullYear(), today.getMonth(), d).toISOString().slice(0, 10),
        actual:    actualByDay[d] ?? null,
        predicted: forecastPts[d] ?? (d <= domNow ? (actualByDay[d] ?? null) : Math.round(daily * d * 100) / 100),
      });
    }

    return {
      points,
      accuracy:     null,
      eom_forecast,
      budget:       null,
      over_budget:  null,
      insight:      null,
      connected:    true,
    };
  } catch (e) {
    console.error('[costs] getForecast error:', e.message);
    return { points: [], accuracy: null, eom_forecast: 0, budget: null, over_budget: null, insight: null, connected: true };
  }
}

// ── getAnomalies ───────────────────────────────────────────────────────────────
async function getAnomalies(creds) {
  if (!creds) return [];
  const client = makeClient(creds);
  // Look back 90 days for anomalies; end must be today or earlier
  const since = dateStr(new Date(Date.now() - 90 * 86400000));
  const until = todayStr();
  try {
    const res = await client.send(new GetAnomaliesCommand({
      DateInterval: { StartDate: since, EndDate: until },
      MaxResults: 50,
    }));
    return (res.Anomalies ?? []).map((a, i) => {
      const svc      = a.RootCauses?.[0]?.Service ?? 'AWS';
      const expected = parseFloat(a.Impact?.ExpectedSpend  ?? '0');
      const actual   = parseFloat(a.Impact?.TotalActualSpend ?? '0');
      const devPct   = expected > 0 ? Math.round(((actual - expected) / expected) * 1000) / 10 : 0;
      const diff     = actual - expected;
      let severity   = 'low';
      if (diff > 500 || devPct > 100) severity = 'high';
      else if (diff > 100 || devPct > 50) severity = 'medium';
      const id = a.AnomalyId ?? `anm-${i}`;
      return {
        id,
        service:          svc,
        provider:         'aws',
        severity,
        description:      `Anomalous spend detected in ${svc}. Actual $${actual.toFixed(2)} vs expected $${expected.toFixed(2)}.`,
        expected_amount:  Math.round(expected * 100) / 100,
        actual_amount:    Math.round(actual   * 100) / 100,
        deviation_pct:    devPct,
        root_cause:       a.RootCauses?.map(r => [r.Service, r.Region, r.UsageType].filter(Boolean).join(' / ')).join('; ') || null,
        recommendation:   null,
        detected_at:      a.AnomalyStartDate ?? new Date().toISOString(),
        status:           _anomalyStatus[id] ?? 'open',
      };
    });
  } catch (e) {
    console.error('[costs] getAnomalies error:', e.message);
    return [];
  }
}

// ── getSavingsOpportunities ────────────────────────────────────────────────────
async function getSavingsOpportunities(creds) {
  if (!creds) return [];
  const client = makeClient(creds);
  try {
    const res = await client.send(new GetRightsizingRecommendationCommand({
      Service: 'AmazonEC2',
      Configuration: { RecommendationTarget: 'CROSS_INSTANCE_FAMILY', BenefitsConsidered: false },
    }));
    const recs = res.RightsizingRecommendations ?? [];
    return recs.slice(0, 10).map((r, i) => {
      const current  = r.CurrentInstance;
      const mod      = r.ModifyRecommendationDetail?.TargetInstances?.[0];
      const savings  = parseFloat(mod?.EstimatedMonthlySavings ?? r.RightsizingType === 'TERMINATE' ? (r.CurrentInstance?.MonthlyCost ?? 0) : 0);
      const id = `sav-${i}`;
      const title = r.RightsizingType === 'TERMINATE'
        ? `Terminate Idle Instance: ${current?.ResourceId ?? 'unknown'}`
        : `Rightsize Instance: ${current?.ResourceId ?? 'unknown'}`;
      const fromType = current?.ResourceDetails?.EC2ResourceDetails?.InstanceType ?? 'current type';
      const toType   = mod?.ResourceDetails?.EC2ResourceDetails?.InstanceType ?? 'smaller type';
      const description = r.RightsizingType === 'TERMINATE'
        ? `Instance ${current?.ResourceId} has been idle with low utilization. Consider terminating if no longer needed.`
        : `Downsize from ${fromType} to ${toType} based on utilization. Estimated ${Math.round((parseFloat(mod?.EstimatedMonthlySavings ?? '0') / (parseFloat(current?.MonthlyCost ?? '1') || 1)) * 100)}% cost reduction.`;
      return {
        id,
        title,
        category:          r.RightsizingType === 'TERMINATE' ? 'stop_instance' : 'rightsizing',
        effort:            'medium',
        description,
        resource:          `EC2: ${current?.ResourceId ?? ''}${current?.ResourceDetails?.EC2ResourceDetails?.Region ? ' (' + current.ResourceDetails.EC2ResourceDetails.Region + ')' : ''}`,
        potential_savings: Math.round(savings * 100) / 100,
        status:            _savingStatus[id] ?? 'pending',
      };
    });
  } catch (e) {
    if (e.message?.includes('opt-in')) {
      console.info('[costs] Rightsizing recommendations not opted-in — returning empty.');
    } else {
      console.error('[costs] getSavingsOpportunities error:', e.message);
    }
    return [];
  }
}

module.exports = {
  getSummary,
  getServiceData,
  getForecast,
  getAnomalies,
  getSavingsOpportunities,
  setAnomalyStatus(id, status) { _anomalyStatus[id] = status; },
  setSavingStatus(id, status)  { _savingStatus[id]  = status; },
};
