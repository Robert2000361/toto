import { apiClient } from './client';
import type { Vulnerability, VulnerabilityStats } from '@/types/vulnerability';

interface ListParams {
  severity?: string;
  status?: string;
  type?: string;
  assetType?: string;
  page?: number;
  limit?: number;
  search?: string;
}

export const vulnerabilitiesApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: Vulnerability[]; total: number }>('/security/vulnerabilities', { params }).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<Vulnerability>(`/security/vulnerabilities/${id}`).then((r) => r.data),

  getStats: () =>
    apiClient.get<VulnerabilityStats>('/security/vulnerabilities/stats').then((r) => r.data),

  updateStatus: (id: string, status: Vulnerability['status'], notes?: string) =>
    apiClient.patch<Vulnerability>(`/security/vulnerabilities/${id}/status`, { status, notes }).then((r) => r.data),

  assign: (id: string, userId: string) =>
    apiClient.patch<Vulnerability>(`/security/vulnerabilities/${id}/assign`, { userId }).then((r) => r.data),

  scan: (integrationId: string) =>
    apiClient.post('/security/vulnerabilities/scan', { integrationId }).then((r) => r.data),

  exportReport: (params?: ListParams, format: 'pdf' | 'csv' | 'json' = 'pdf') =>
    apiClient.get('/security/vulnerabilities/export', { params: { ...params, format }, responseType: 'blob' }).then((r) => r.data),

  bulkUpdateStatus: (ids: string[], status: Vulnerability['status']) =>
    apiClient.patch('/security/vulnerabilities/bulk', { ids, status }).then((r) => r.data),
};
