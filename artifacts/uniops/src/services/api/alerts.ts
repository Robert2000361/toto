import { apiClient } from './client';
import type { Alert } from '@/types/alert';

interface ListParams {
  severity?: string;
  status?: string;
  category?: string;
  page?: number;
  limit?: number;
  search?: string;
  startDate?: string;
  endDate?: string;
}

export const alertsApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: Alert[]; total: number }>('/alerts', { params }).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<Alert>(`/alerts/${id}`).then((r) => r.data),

  acknowledge: (id: string) =>
    apiClient.post<Alert>(`/alerts/${id}/acknowledge`).then((r) => r.data),

  resolve: (id: string, notes?: string) =>
    apiClient.post<Alert>(`/alerts/${id}/resolve`, { notes }).then((r) => r.data),

  snooze: (id: string, until: string) =>
    apiClient.post<Alert>(`/alerts/${id}/snooze`, { until }).then((r) => r.data),

  bulkAcknowledge: (ids: string[]) =>
    apiClient.post('/alerts/bulk/acknowledge', { ids }).then((r) => r.data),

  bulkResolve: (ids: string[]) =>
    apiClient.post('/alerts/bulk/resolve', { ids }).then((r) => r.data),

  getStats: () =>
    apiClient.get('/alerts/stats').then((r) => r.data),

  createRule: (rule: { name: string; condition: string; severity: string; channels: string[] }) =>
    apiClient.post('/alerts/rules', rule).then((r) => r.data),

  getRules: () =>
    apiClient.get('/alerts/rules').then((r) => r.data),

  deleteRule: (id: string) =>
    apiClient.delete(`/alerts/rules/${id}`),
};
