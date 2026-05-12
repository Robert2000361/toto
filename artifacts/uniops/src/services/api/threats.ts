import { apiClient } from './client';
import type { Threat, ThreatStats } from '@/types/threat';

interface ListParams {
  severity?: string;
  status?: string;
  category?: string;
  assignedTo?: string;
  page?: number;
  limit?: number;
  search?: string;
}

export const threatsApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: Threat[]; total: number }>('/threats', { params }).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<Threat>(`/threats/${id}`).then((r) => r.data),

  getStats: () =>
    apiClient.get<ThreatStats>('/threats/stats').then((r) => r.data),

  updateStatus: (id: string, status: Threat['status'], notes?: string) =>
    apiClient.patch<Threat>(`/threats/${id}/status`, { status, notes }).then((r) => r.data),

  assign: (id: string, userId: string) =>
    apiClient.patch<Threat>(`/threats/${id}/assign`, { userId }).then((r) => r.data),

  addComment: (id: string, comment: string) =>
    apiClient.post(`/threats/${id}/comments`, { comment }).then((r) => r.data),

  getTimeline: (id: string) =>
    apiClient.get(`/threats/${id}/timeline`).then((r) => r.data),

  bulkUpdate: (ids: string[], status: Threat['status']) =>
    apiClient.patch('/threats/bulk', { ids, status }).then((r) => r.data),
};
