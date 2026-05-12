import { apiClient } from './client';
import type { WorkloadForecast, MetricCorrelation, AnomalyDetection, MLPattern, MLRecommendation, MLInsightSummary } from '@/types/ml';

export const mlApi = {
  getSummary: () =>
    apiClient.get<MLInsightSummary>('/ml/insights/summary').then((r) => r.data),

  getForecasts: (metricNames?: string[], horizonHours = 48) =>
    apiClient.get<WorkloadForecast[]>('/ml/forecasts', { params: { metrics: metricNames?.join(','), horizon: horizonHours } }).then((r) => r.data),

  getForecast: (id: string) =>
    apiClient.get<WorkloadForecast>(`/ml/forecasts/${id}`).then((r) => r.data),

  getCorrelations: (metrics?: string[], minStrength?: number) =>
    apiClient.get<MetricCorrelation[]>('/ml/correlations', { params: { metrics: metrics?.join(','), minStrength } }).then((r) => r.data),

  getAnomalies: (params?: { startDate?: string; endDate?: string; metric?: string; severity?: string }) =>
    apiClient.get<AnomalyDetection[]>('/ml/anomalies', { params }).then((r) => r.data),

  getPatterns: () =>
    apiClient.get<MLPattern[]>('/ml/patterns').then((r) => r.data),

  getRecommendations: () =>
    apiClient.get<MLRecommendation[]>('/ml/recommendations').then((r) => r.data),

  applyRecommendation: (id: string) =>
    apiClient.post<MLRecommendation>(`/ml/recommendations/${id}/apply`).then((r) => r.data),

  triggerTraining: (modelType?: string) =>
    apiClient.post('/ml/models/train', { modelType }).then((r) => r.data),

  getModelMetrics: () =>
    apiClient.get('/ml/models/metrics').then((r) => r.data),
};
