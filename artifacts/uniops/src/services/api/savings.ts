import { apiClient } from './client';
import type { SavingsRecommendation } from '@/types/cost';

interface ListParams {
  provider?: string;
  category?: string;
  effort?: string;
  applied?: boolean;
}

export const savingsApi = {
  list: (params?: ListParams) =>
    apiClient.get<SavingsRecommendation[]>('/finops/savings/recommendations', { params }).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<SavingsRecommendation>(`/finops/savings/recommendations/${id}`).then((r) => r.data),

  apply: (id: string) =>
    apiClient.post<SavingsRecommendation>(`/finops/savings/recommendations/${id}/apply`).then((r) => r.data),

  dismiss: (id: string, reason?: string) =>
    apiClient.post(`/finops/savings/recommendations/${id}/dismiss`, { reason }).then((r) => r.data),

  getTotalSavings: () =>
    apiClient.get<{ applied: number; potential: number; currency: string }>('/finops/savings/summary').then((r) => r.data),

  refresh: () =>
    apiClient.post('/finops/savings/refresh').then((r) => r.data),
};
