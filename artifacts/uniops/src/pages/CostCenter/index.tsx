import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  DollarSign, TrendingUp, TrendingDown, AlertTriangle,
  Lightbulb, RefreshCw, Cloud, Zap, Search,
  CheckCircle, XCircle, Loader2, X, ShieldAlert,
  BarChart2, ChevronUp, ChevronDown,
} from 'lucide-react';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell,
} from 'recharts';
import { clsx } from 'clsx';
import { useApi, apiPost } from '@/hooks/use-api';
import { useWebSocket } from '@/contexts/WebSocketContext';

type Tab = 'overview' | 'services' | 'forecast' | 'savings' | 'anomalies';

const COLORS = ['#3b82f6','#8b5cf6','#10b981','#f59e0b','#06b6d4','#ec4899','#f97316','#84cc16'];

const SEVERITY: Record<string, string> = {
  critical: 'bg-red-500/15 text-red-400 border border-red-500/25',
  high:     'bg-orange-500/15 text-orange-400 border border-orange-500/25',
  medium:   'bg-yellow-500/15 text-yellow-400 border border-yellow-500/25',
  low:      'bg-blue-500/15 text-blue-400 border border-blue-500/25',
};
const EFFORT: Record<string, string> = {
  low:    'bg-green-500/15 text-green-400 border border-green-500/25',
  medium: 'bg-yellow-500/15 text-yellow-400 border border-yellow-500/25',
  high:   'bg-red-500/15 text-red-400 border border-red-500/25',
};
const STATUS_STYLE: Record<string, string> = {
  open:          'bg-yellow-500/10 text-yellow-400',
  investigating: 'bg-blue-500/10 text-blue-400',
  resolved:      'bg-green-500/10 text-green-400',
  dismissed:     'bg-gray-500/10 text-gray-400',
};

// ── Confirm Dialog ─────────────────────────────────────────────────────────────
function ConfirmDialog({ open, title, description, confirmLabel, onConfirm, onCancel, loading }: {
  open: boolean; title: string; description: string; confirmLabel: string;
  onConfirm: () => void; onCancel: () => void; loading: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onCancel} />
      <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }}
        className="relative z-10 w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{ background: 'hsl(230 15% 8%)', borderColor: 'hsl(230 15% 16%)' }}>
        <div className="flex items-start gap-3 mb-5">
          <div className="p-2 rounded-lg bg-green-500/10 flex-shrink-0 mt-0.5">
            <Lightbulb className="w-4 h-4 text-green-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white mb-1">{title}</h3>
            <p className="text-xs text-gray-400 leading-relaxed">{description}</p>
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button onClick={onCancel} disabled={loading}
            className="px-4 py-2 text-xs rounded-lg border text-gray-400 hover:text-white transition-colors"
            style={{ borderColor: 'hsl(230 15% 20%)' }}>Cancel</button>
          <button onClick={onConfirm} disabled={loading}
            className="px-4 py-2 text-xs rounded-lg font-semibold flex items-center gap-1.5 bg-green-600 hover:bg-green-700 text-white transition-all disabled:opacity-60">
            {loading && <Loader2 className="w-3 h-3 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

// ── Gauge component ────────────────────────────────────────────────────────────
function BudgetGauge({ pct }: { pct: number }) {
  const clamped = Math.min(pct, 130);
  const color   = pct > 100 ? '#ef4444' : pct > 80 ? '#f59e0b' : '#10b981';
  const angle   = -135 + (clamped / 130) * 270;
  return (
    <div className="flex flex-col items-center">
      <svg width="140" height="90" viewBox="0 0 140 90">
        <path d="M 15 85 A 55 55 0 0 1 125 85" fill="none" stroke="hsl(230 15% 14%)" strokeWidth="12" strokeLinecap="round" />
        <path d="M 15 85 A 55 55 0 0 1 125 85" fill="none" stroke={color} strokeWidth="12" strokeLinecap="round"
          strokeDasharray={`${Math.min((clamped / 130), 1) * 172} 172`} />
        <g transform={`rotate(${angle}, 70, 85)`}>
          <line x1="70" y1="85" x2="70" y2="40" stroke="white" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="70" cy="85" r="4" fill="white" />
        </g>
      </svg>
      <div className="text-center -mt-2">
        <span className="text-2xl font-bold" style={{ color }}>{pct}%</span>
        <p className="text-xs text-muted-foreground mt-0.5">of budget used</p>
      </div>
    </div>
  );
}

// ── Custom tooltip ─────────────────────────────────────────────────────────────
function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border px-3 py-2 text-xs shadow-xl" style={{ background: 'hsl(230 18% 10%)', borderColor: 'hsl(230 15% 14%)' }}>
      <p className="text-muted-foreground mb-1">{label}</p>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground capitalize">{p.name}:</span>
          <span className="font-medium text-foreground">${(p.value ?? 0).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

// ── Not connected banner ───────────────────────────────────────────────────────
function NotConnectedBanner() {
  return (
    <div className="card-base py-12 text-center space-y-3">
      <Cloud className="w-10 h-10 text-muted-foreground mx-auto" />
      <p className="text-sm font-semibold text-foreground">No cloud provider connected</p>
      <p className="text-xs text-muted-foreground">Connect AWS in <strong>Settings → Integrations</strong> to start seeing real cost data.</p>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
export default function CostCenter() {
  const [tab, setTab]             = useState<Tab>('overview');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [toast, setToast]         = useState<{ ok: boolean; msg: string } | null>(null);
  const [confirm, setConfirm]     = useState<{ title: string; description: string; confirmLabel: string; action: () => Promise<void> } | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const { data: summaryRaw,   loading: sLoad,   refetch: refetchSummary }   = useApi<any>('/costs/summary');
  const { data: breakdownRaw, loading: bLoad,   refetch: refetchBreakdown } = useApi<any>('/costs/breakdown');
  const { data: forecastRaw,  loading: fLoad,   refetch: refetchForecast }  = useApi<any>('/costs/forecast');
  const { data: anomaliesRaw, loading: aLoad,   refetch: refetchAnomalies } = useApi<any>('/costs/anomalies');
  const { data: savingsRaw,   loading: svLoad,  refetch: refetchSavings }   = useApi<any>('/savings');

  // ── Live WebSocket updates ─────────────────────────────────────────────────
  const { subscribe } = useWebSocket();
  useEffect(() => {
    // cost.anomaly_detected → new anomaly arrived from AWS Cost Anomaly Detection
    const unsubAnomaly = subscribe('cost.anomaly_detected', () => {
      refetchAnomalies();
      refetchSummary();
    });
    // ml.insight → correlations updated (may affect forecast)
    const unsubML = subscribe('ml.insight', () => {
      refetchForecast();
    });
    return () => { unsubAnomaly(); unsubML(); };
  }, [subscribe, refetchAnomalies, refetchSummary, refetchForecast]);

  const summary   = summaryRaw ?? summaryRaw?.data ?? {};
  const breakdown: any[] = (Array.isArray(breakdownRaw) ? breakdownRaw : breakdownRaw?.data) ?? [];
  const forecast  = forecastRaw ?? forecastRaw?.data ?? {};
  const anomalies: any[] = (Array.isArray(anomaliesRaw) ? anomaliesRaw : anomaliesRaw?.data) ?? [];
  const savings:   any[] = (Array.isArray(savingsRaw)   ? savingsRaw   : savingsRaw?.data) ?? [];

  const connected = summary?.connected === true || (summary?.connected !== false && summary?.mtd > 0);

  // Auto-refresh every 30s
  const refetchAll = useCallback(() => {
    refetchSummary(); refetchBreakdown(); refetchForecast(); refetchAnomalies(); refetchSavings();
  }, [refetchSummary, refetchBreakdown, refetchForecast, refetchAnomalies, refetchSavings]);

  useEffect(() => {
    intervalRef.current = setInterval(refetchAll, 30_000);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [refetchAll]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    refetchAll();
    await new Promise(r => setTimeout(r, 800));
    setIsRefreshing(false);
  };

  const showToast = (ok: boolean, msg: string) => {
    setToast({ ok, msg });
    setTimeout(() => setToast(null), 5000);
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setConfirmLoading(true);
    try {
      await confirm.action();
    } finally {
      setConfirmLoading(false);
      setConfirm(null);
    }
  };

  // Donut chart data
  const total = breakdown.reduce((a: number, s: any) => a + (s.mtd ?? 0), 0);
  const donutData = breakdown
    .sort((a: any, b: any) => b.mtd - a.mtd)
    .slice(0, 7)
    .map((s: any, i: number) => ({ name: s.service, value: s.mtd, color: COLORS[i % COLORS.length] }));

  const openAnomalies = anomalies.filter((a: any) => !['resolved','dismissed'].includes(a.status));
  const pendingSavings = savings.filter((s: any) => s.status === 'pending');
  const totalPotential = pendingSavings.reduce((a: number, s: any) => a + (s.potential_savings ?? 0), 0);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'overview',  label: 'Overview' },
    { id: 'services',  label: 'By Service' },
    { id: 'forecast',  label: 'Forecast' },
    { id: 'savings',   label: `Savings${totalPotential ? ` · $${Math.round(totalPotential / 1000)}k` : ''}` },
    { id: 'anomalies', label: `Anomalies${openAnomalies.length ? ` (${openAnomalies.length})` : ''}` },
  ];

  const fmtUsd = (n: number | null | undefined) => {
    if (n == null) return '—';
    if (Math.abs(n) >= 1000) return `$${(n / 1000).toFixed(1)}k`;
    if (Math.abs(n) >= 1)    return `$${n.toFixed(2)}`;
    if (n === 0)              return '$0.00';
    return `$${n.toFixed(6)}`;
  };
  const cards = [
    {
      title: 'Monthly Spend',
      value: connected ? fmtUsd(summary?.mtd ?? 0) : '—',
      sub:   connected ? 'Month-to-date (live AWS)' : 'Connect AWS to see spend',
      icon: DollarSign, color: 'text-blue-400', bg: 'bg-blue-500/10',
      trend: 0,
    },
    {
      title: 'Projected Month-End',
      value: connected ? fmtUsd(summary?.projected ?? 0) : '—',
      sub:   connected && summary?.daily_avg != null ? `${fmtUsd(summary.daily_avg)} daily avg` : '',
      icon: BarChart2, color: 'text-yellow-400',
      bg: 'bg-yellow-500/10',
    },
    {
      title: 'Cost Anomalies',
      value: !sLoad && !aLoad ? (openAnomalies.length > 0 ? openAnomalies.length : connected ? '0' : '—') : '…',
      sub:   `${openAnomalies.filter((a: any) => ['critical','high'].includes(a.severity)).length} high severity`,
      icon: AlertTriangle, color: openAnomalies.length ? 'text-red-400' : 'text-muted-foreground', bg: 'bg-red-500/10',
    },
    {
      title: 'Potential Savings',
      value: totalPotential ? fmtUsd(totalPotential) : connected ? '—' : '—',
      sub:   `${pendingSavings.length} opportunities`,
      icon: Lightbulb, color: 'text-green-400', bg: 'bg-green-500/10',
    },
  ];

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>

      {/* Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}
            className={clsx('fixed top-4 right-4 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl border',
              toast.ok ? 'bg-green-500/10 border-green-500/20 text-green-400' : 'bg-red-500/10 border-red-500/20 text-red-400')}>
            {toast.ok ? <CheckCircle className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
            {toast.msg}
            <button onClick={() => setToast(null)} className="ml-1 opacity-60 hover:opacity-100"><X className="w-3.5 h-3.5" /></button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirm dialog */}
      <AnimatePresence>
        {confirm && (
          <ConfirmDialog open={!!confirm} title={confirm.title} description={confirm.description}
            confirmLabel={confirm.confirmLabel} onConfirm={runConfirm} onCancel={() => setConfirm(null)} loading={confirmLoading} />
        )}
      </AnimatePresence>

      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">FinOps Center</h1>
          <p className="page-subtitle">Cloud spend analysis, anomaly detection &amp; cost optimization</p>
        </div>
        <button onClick={handleRefresh} className="action-btn" disabled={isRefreshing}>
          <RefreshCw className={clsx('w-4 h-4', isRefreshing && 'animate-spin')} />
          {isRefreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Metric cards */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 mb-5">
        {cards.map((c, i) => (
          <motion.div key={c.title} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }}
            className="card-base flex items-center gap-4">
            <div className={clsx('w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0', c.bg)}>
              <c.icon className={clsx('w-5 h-5', c.color)} />
            </div>
            <div className="min-w-0">
              <div className="text-xl font-bold text-foreground">{sLoad ? '…' : c.value}</div>
              <div className="text-xs text-muted-foreground">{c.title}</div>
              {c.sub && (
                <div className={clsx('text-xs mt-0.5', (c as any).trend > 0 ? 'text-red-400' : (c as any).trend < 0 ? 'text-green-400' : 'text-muted-foreground')}>
                  {c.sub}
                </div>
              )}
            </div>
          </motion.div>
        ))}
      </div>

      {/* Tabs */}
      <div className="tab-bar mb-5">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} className={clsx('tab-btn', tab === t.id && 'active')}>{t.label}</button>
        ))}
      </div>

      {/* ── OVERVIEW ───────────────────────────────────────────────────────────── */}
      {tab === 'overview' && (
        <div className="space-y-4">
          {!connected && !sLoad && <NotConnectedBanner />}
          {(connected || sLoad) && (
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              {/* Donut chart */}
              <div className="xl:col-span-2 card-base">
                <h2 className="text-sm font-semibold text-foreground mb-4">Spend by Service (MTD)</h2>
                {bLoad ? (
                  <div className="h-48 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
                ) : donutData.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">No service breakdown available.</p>
                ) : (
                  <div className="flex items-center gap-6">
                    <ResponsiveContainer width={200} height={200}>
                      <PieChart>
                        <Pie data={donutData} cx="50%" cy="50%" innerRadius={55} outerRadius={85} paddingAngle={2} dataKey="value">
                          {donutData.map((e, i) => <Cell key={i} fill={e.color} />)}
                        </Pie>
                        <Tooltip content={<ChartTooltip />} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="flex-1 space-y-2">
                      {donutData.map(s => (
                        <div key={s.name} className="flex items-center justify-between text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: s.color }} />
                            <span className="text-muted-foreground truncate">{s.name}</span>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                            <div className="w-16 h-1.5 rounded-full bg-border overflow-hidden">
                              <div className="h-full rounded-full" style={{ width: `${total ? Math.min((s.value / total) * 100, 100) : 0}%`, background: s.color }} />
                            </div>
                            <span className="font-medium text-foreground w-14 text-right">${s.value.toLocaleString()}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Spend summary */}
              <div className="card-base flex flex-col">
                <h2 className="text-sm font-semibold text-foreground mb-4">Spend Summary</h2>
                {sLoad ? (
                  <div className="flex-1 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
                ) : (
                  <div className="flex-1 space-y-3">
                    {[
                      { label: 'Spent MTD',          value: summary?.mtd      != null ? `$${(summary.mtd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—', color: 'text-blue-400' },
                      { label: 'Projected Month-End', value: summary?.projected != null ? `$${(summary.projected).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—', color: 'text-yellow-400' },
                      { label: 'Daily Average',       value: summary?.daily_avg != null ? `$${(summary.daily_avg).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—', color: 'text-foreground' },
                      { label: 'Year-to-Date',        value: summary?.ytd      != null ? `$${(summary.ytd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—', color: 'text-foreground' },
                    ].map(r => (
                      <div key={r.label} className="flex justify-between items-center py-2 border-b border-border last:border-0">
                        <span className="text-xs text-muted-foreground">{r.label}</span>
                        <span className={clsx('text-sm font-semibold', r.color)}>{r.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Additional stats row */}
          {connected && !sLoad && anomalies.length > 0 && (
            <div className="card-base border-yellow-500/20 bg-yellow-500/5 flex items-center gap-3 text-sm">
              <AlertTriangle className="w-4 h-4 text-yellow-400 flex-shrink-0" />
              <span className="text-yellow-300 font-medium">{openAnomalies.length} active cost anomaly{openAnomalies.length !== 1 ? 'ies' : ''} detected by AWS</span>
              <button onClick={() => setTab('anomalies')} className="ml-auto text-xs text-yellow-400 hover:text-yellow-300 underline underline-offset-2">View →</button>
            </div>
          )}
        </div>
      )}

      {/* ── BY SERVICE ────────────────────────────────────────────────────────── */}
      {tab === 'services' && (
        <div className="card-base">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-foreground">Cost by Service — MTD</h2>
            <span className="text-xs text-muted-foreground">Total: <span className="text-foreground font-medium">${total.toLocaleString()}</span></span>
          </div>
          {!connected && !bLoad ? <NotConnectedBanner /> : bLoad ? (
            <div className="h-32 flex items-center justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
          ) : breakdown.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No service data.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="text-left pb-3 font-medium">Service</th>
                    <th className="text-left pb-3 font-medium">Provider</th>
                    <th className="text-right pb-3 font-medium">Cost (MTD)</th>
                    <th className="text-right pb-3 font-medium">vs Last Period</th>
                    <th className="text-right pb-3 font-medium">% of Total</th>
                    <th className="pb-3 w-28"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {breakdown
                    .sort((a: any, b: any) => b.mtd - a.mtd)
                    .map((svc: any, i: number) => (
                      <tr key={svc.id ?? i} className="hover:bg-accent/30 transition-colors">
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                            <span className="font-medium text-foreground">{svc.service}</span>
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-orange-500/10 text-orange-400 border border-orange-500/20 uppercase font-semibold">
                            {svc.provider ?? 'aws'}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-right font-semibold text-foreground">
                          ${(svc.mtd ?? 0).toLocaleString()}
                        </td>
                        <td className="py-3 pr-4 text-right">
                          <span className={clsx('inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold',
                            (svc.change_pct ?? 0) > 0
                              ? 'bg-red-500/10 text-red-400 border border-red-500/20'
                              : 'bg-green-500/10 text-green-400 border border-green-500/20')}>
                            {(svc.change_pct ?? 0) > 0 ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                            {Math.abs(svc.change_pct ?? 0)}%
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-right text-muted-foreground">
                          {svc.pct_of_total ?? (total ? Math.round((svc.mtd / total) * 1000) / 10 : 0)}%
                        </td>
                        <td className="py-3">
                          <div className="w-full h-1.5 rounded-full bg-border overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${total ? Math.min((svc.mtd / total) * 100, 100) : 0}%`, background: COLORS[i % COLORS.length] }} />
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── FORECAST ─────────────────────────────────────────────────────────── */}
      {tab === 'forecast' && (
        <div className="space-y-4">
          {!connected && !fLoad ? <NotConnectedBanner /> : (
            <>
              <div className="card-base">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-sm font-semibold text-foreground">Actual vs Predicted Spend</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">ML model (Random Forest) · Accuracy: {forecast?.accuracy ?? '—'}%</p>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    {[{ label: 'Actual', color: '#3b82f6' }, { label: 'Predicted', color: '#8b5cf6' }].map(l => (
                      <div key={l.label} className="flex items-center gap-1.5">
                        <span className="w-3 h-0.5 rounded" style={{ background: l.color }} />
                        <span className="text-muted-foreground">{l.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
                {fLoad ? (
                  <div className="h-64 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
                ) : (
                  <ResponsiveContainer width="100%" height={260}>
                    <AreaChart data={forecast?.points ?? []} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                      <defs>
                        <linearGradient id="gradActual" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="gradPredicted" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.2} />
                          <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(230 15% 14%)" />
                      <XAxis dataKey="day" tick={{ fill: 'hsl(215 16% 47%)', fontSize: 10 }} tickLine={false} axisLine={false}
                        tickFormatter={(v) => `Day ${v}`} interval={4} />
                      <YAxis tick={{ fill: 'hsl(215 16% 47%)', fontSize: 10 }} tickLine={false} axisLine={false}
                        tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`} width={44} />
                      <Tooltip content={<ChartTooltip />} />
                      <Area type="monotone" dataKey="actual" name="Actual" stroke="#3b82f6" strokeWidth={2} fill="url(#gradActual)" connectNulls={false} dot={false} />
                      <Area type="monotone" dataKey="predicted" name="Predicted" stroke="#8b5cf6" strokeWidth={2} fill="url(#gradPredicted)" dot={false} strokeDasharray="5 4" />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>

              {/* Forecast summary + AI insight */}
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                {[
                  { label: 'Model Accuracy',      value: `${forecast?.accuracy ?? '—'}%`, color: 'text-green-400' },
                  { label: 'End-of-Month Forecast', value: forecast?.eom_forecast ? `$${forecast.eom_forecast.toLocaleString()}` : '—', color: 'text-yellow-400' },
                  {
                    label: 'Budget Status',
                    value: forecast?.over_budget == null ? '—' : forecast.over_budget ? 'Over Budget' : 'Within Budget',
                    color: forecast?.over_budget ? 'text-red-400' : 'text-green-400',
                  },
                ].map(s => (
                  <div key={s.label} className="card-base text-center">
                    <div className={clsx('text-xl font-bold', s.color)}>{fLoad ? '…' : s.value}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">{s.label}</div>
                  </div>
                ))}
              </div>

              {forecast?.insight && (
                <div className="card-base flex gap-3">
                  <Zap className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-semibold text-foreground mb-0.5">AI Cost Insight</p>
                    <p className="text-xs text-muted-foreground leading-relaxed">{forecast.insight}</p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── SAVINGS ──────────────────────────────────────────────────────────── */}
      {tab === 'savings' && (
        <div className="space-y-3">
          {!connected && !svLoad ? <NotConnectedBanner /> : svLoad ? (
            <div className="card-base flex items-center gap-2 text-sm text-muted-foreground p-6">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading savings opportunities…
            </div>
          ) : savings.length === 0 ? (
            <div className="card-base py-10 text-center">
              <Lightbulb className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No savings opportunities identified. Connect AWS to discover optimizations.</p>
            </div>
          ) : (
            savings.map((s: any) => (
              <motion.div key={s.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                className={clsx('card-base transition-opacity', s.status === 'dismissed' && 'opacity-40')}>
                <div className="flex items-start gap-4">
                  <div className="w-9 h-9 rounded-lg bg-green-500/10 flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Lightbulb className="w-4 h-4 text-green-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <h3 className="text-sm font-semibold text-foreground">{s.title}</h3>
                      {s.effort && (
                        <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold', EFFORT[s.effort] ?? EFFORT.medium)}>
                          {s.effort} effort
                        </span>
                      )}
                      {s.status === 'applied' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-400 border border-green-500/20 font-semibold">Applied</span>
                      )}
                      {s.status === 'dismissed' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-500/10 text-gray-400 border border-gray-500/20 font-semibold">Dismissed</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{s.description}</p>
                    {s.resource && <p className="text-[11px] text-gray-500 font-mono mt-1 truncate">{s.resource}</p>}
                    <div className="flex items-center gap-3 mt-3 flex-wrap">
                      <span className="text-green-400 font-bold text-sm">${Math.round(s.potential_savings ?? 0).toLocaleString()}<span className="text-xs font-normal text-muted-foreground">/mo</span></span>
                      {s.status === 'pending' && (
                        <>
                          <button
                            onClick={() => setConfirm({
                              title: `Apply: ${s.title}`,
                              description: `This will execute the AWS optimization for "${s.resource ?? s.title}". Estimated saving: $${Math.round(s.potential_savings ?? 0).toLocaleString()}/mo.`,
                              confirmLabel: 'Apply on AWS',
                              action: async () => {
                                await apiPost(`/savings/${s.id}/apply`, {});
                                refetchSavings();
                                showToast(true, `Optimization queued: ${s.title}`);
                              },
                            })}
                            className="text-xs px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 hover:bg-green-500/20 border border-green-500/20 transition-colors flex items-center gap-1.5">
                            <CheckCircle className="w-3 h-3" /> Apply
                          </button>
                          <button
                            onClick={() => setConfirm({
                              title: `Dismiss: ${s.title}`,
                              description: `Dismiss this saving opportunity? You can always refresh to restore it.`,
                              confirmLabel: 'Dismiss',
                              action: async () => {
                                await apiPost(`/savings/${s.id}/dismiss`, {});
                                refetchSavings();
                                showToast(true, 'Opportunity dismissed');
                              },
                            })}
                            className="text-xs px-3 py-1.5 rounded-lg bg-gray-500/10 text-gray-400 hover:bg-gray-500/20 border border-gray-500/20 transition-colors flex items-center gap-1.5">
                            <X className="w-3 h-3" /> Dismiss
                          </button>
                        </>
                      )}
                      {s.status === 'applied' && (
                        <div className="flex items-center gap-1.5 text-xs text-green-400">
                          <CheckCircle className="w-3.5 h-3.5" /> Applied on AWS
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
            ))
          )}
        </div>
      )}

      {/* ── ANOMALIES ────────────────────────────────────────────────────────── */}
      {tab === 'anomalies' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">{anomalies.length} anomalies detected · {openAnomalies.length} active</p>
          </div>
          {!connected && !aLoad ? <NotConnectedBanner /> : aLoad ? (
            <div className="card-base flex items-center gap-2 text-sm text-muted-foreground p-6">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading anomalies…
            </div>
          ) : anomalies.length === 0 ? (
            <div className="card-base py-10 text-center">
              <ShieldAlert className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No cost anomalies detected. Costs are within expected ranges.</p>
            </div>
          ) : (
            anomalies.map((a: any) => (
              <motion.div key={a.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                className={clsx('card-base transition-opacity', ['resolved','dismissed'].includes(a.status) && 'opacity-40')}>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    {a.severity && (
                      <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold', SEVERITY[a.severity] ?? SEVERITY.medium)}>
                        {a.severity}
                      </span>
                    )}
                    <span className="text-sm font-semibold text-foreground">{a.service}</span>
                    {a.deviation_pct && (
                      <span className="text-xs text-red-400 font-medium">+{Math.round(a.deviation_pct)}% deviation</span>
                    )}
                  </div>
                  <span className={clsx('text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0', STATUS_STYLE[a.status] ?? STATUS_STYLE.open)}>
                    {a.status}
                  </span>
                </div>

                <p className="text-xs text-muted-foreground mb-3">{a.description}</p>

                {/* Expected vs Actual */}
                <div className="flex items-center gap-6 mb-3 text-xs">
                  {a.expected_amount != null && (
                    <div>
                      <span className="text-muted-foreground">Expected: </span>
                      <span className="text-foreground font-medium">${Math.round(a.expected_amount).toLocaleString()}</span>
                    </div>
                  )}
                  {a.actual_amount != null && (
                    <div>
                      <span className="text-muted-foreground">Actual: </span>
                      <span className="text-red-400 font-semibold">${Math.round(a.actual_amount).toLocaleString()}</span>
                    </div>
                  )}
                  {a.actual_amount && a.expected_amount && (
                    <div className="text-red-400 font-medium">
                      +${(Math.round(a.actual_amount) - Math.round(a.expected_amount)).toLocaleString()} over
                    </div>
                  )}
                </div>

                {/* Root cause */}
                {a.root_cause && (
                  <div className="p-3 rounded-lg mb-3 text-xs" style={{ background: 'hsl(230 15% 10%)' }}>
                    <p className="text-muted-foreground font-medium mb-0.5">Root Cause</p>
                    <p className="text-foreground leading-relaxed">{a.root_cause}</p>
                  </div>
                )}

                {/* Recommendation */}
                {a.recommendation && (
                  <p className="text-xs text-green-400 mb-3">
                    <span className="font-medium">Recommendation: </span>{a.recommendation}
                  </p>
                )}

                {/* Actions */}
                {!['resolved','dismissed'].includes(a.status) && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {a.status !== 'investigating' && (
                      <button
                        onClick={() => setConfirm({
                          title: `Investigate: ${a.service}`,
                          description: `Mark this anomaly as under investigation. The team will be notified to investigate the root cause.`,
                          confirmLabel: 'Start Investigation',
                          action: async () => {
                            await apiPost(`/costs/anomalies/${a.id}/investigate`, {});
                            refetchAnomalies();
                            showToast(true, `Investigation started for ${a.service}`);
                          },
                        })}
                        className="text-xs px-3 py-1.5 rounded-lg bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 border border-blue-500/20 transition-colors flex items-center gap-1.5">
                        <Search className="w-3 h-3" /> Investigate
                      </button>
                    )}
                    <button
                      onClick={() => setConfirm({
                        title: `Resolve Anomaly: ${a.service}`,
                        description: `Mark this cost anomaly as resolved. Confirm that the root cause has been addressed.`,
                        confirmLabel: 'Mark Resolved',
                        action: async () => {
                          await apiPost(`/costs/anomalies/${a.id}/resolve`, {});
                          refetchAnomalies();
                          showToast(true, `Anomaly resolved: ${a.service}`);
                        },
                      })}
                      className="text-xs px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 hover:bg-green-500/20 border border-green-500/20 transition-colors flex items-center gap-1.5">
                      <CheckCircle className="w-3 h-3" /> Resolve
                    </button>
                    <button
                      onClick={async () => {
                        await apiPost(`/costs/anomalies/${a.id}/dismiss`, {});
                        refetchAnomalies();
                        showToast(true, 'Anomaly dismissed');
                      }}
                      className="text-xs px-3 py-1.5 rounded-lg bg-gray-500/10 text-gray-400 hover:bg-gray-500/20 border border-gray-500/20 transition-colors flex items-center gap-1.5">
                      <X className="w-3 h-3" /> Dismiss
                    </button>
                  </div>
                )}
              </motion.div>
            ))
          )}
        </div>
      )}
    </motion.div>
  );
}
