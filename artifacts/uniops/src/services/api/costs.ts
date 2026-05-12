import { apiClient } from './client';
import type { CostMetric, CostBreakdown, CostDataPoint, BudgetAlert } from '@/types/cost';

interface CostParams {
  provider?: string;
  period?: string;
  startDate?: string;
  endDate?: string;
  groupBy?: 'service' | 'provider' | 'region' | 'tag';
}

export const costsApi = {
  getSummary: (params?: CostParams) =>
    apiClient.get<CostMetric>('/finops/costs/summary', { params }).then((r) => r.data),

  getBreakdown: (params?: CostParams) =>
    apiClient.get<CostBreakdown[]>('/finops/costs/breakdown', { params }).then((r) => r.data),

  getTimeSeries: (params?: CostParams) =>
    apiClient.get<CostDataPoint[]>('/finops/costs/timeseries', { params }).then((r) => r.data),

  getBudgets: () =>
    apiClient.get<BudgetAlert[]>('/finops/budgets').then((r) => r.data),

  createBudget: (data: Partial<BudgetAlert>) =>
    apiClient.post<BudgetAlert>('/finops/budgets', data).then((r) => r.data),

  updateBudget: (id: string, data: Partial<BudgetAlert>) =>
    apiClient.patch<BudgetAlert>(`/finops/budgets/${id}`, data).then((r) => r.data),

  deleteBudget: (id: string) =>
    apiClient.delete(`/finops/budgets/${id}`),

  getAnomalies: (params?: CostParams) =>
    apiClient.get('/finops/costs/anomalies', { params }).then((r) => r.data),

  exportReport: (params?: CostParams, format: 'pdf' | 'csv' = 'pdf') =>
    apiClient.get('/finops/costs/export', { params: { ...params, format }, responseType: 'blob' }).then((r) => r.data),
};
