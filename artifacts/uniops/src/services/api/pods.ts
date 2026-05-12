import { apiClient } from './client';
import type { Pod, ClusterSummary } from '@/types/pod';

interface ListParams {
  namespace?: string;
  phase?: string;
  node?: string;
  search?: string;
  integrationId?: string;
}

export const podsApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: Pod[]; total: number }>('/kubernetes/pods', { params }).then((r) => r.data),

  get: (namespace: string, name: string) =>
    apiClient.get<Pod>(`/kubernetes/pods/${namespace}/${name}`).then((r) => r.data),

  getLogs: (namespace: string, name: string, container?: string, tail = 100) =>
    apiClient.get<{ lines: string[] }>(`/kubernetes/pods/${namespace}/${name}/logs`, {
      params: { container, tail },
    }).then((r) => r.data),

  delete: (namespace: string, name: string) =>
    apiClient.delete(`/kubernetes/pods/${namespace}/${name}`),

  exec: (namespace: string, name: string, command: string, container?: string) =>
    apiClient.post<{ output: string }>(`/kubernetes/pods/${namespace}/${name}/exec`, { command, container }).then((r) => r.data),

  getMetrics: (namespace: string, name: string) =>
    apiClient.get(`/kubernetes/pods/${namespace}/${name}/metrics`).then((r) => r.data),

  getClusterSummary: (integrationId?: string) =>
    apiClient.get<ClusterSummary>('/kubernetes/cluster', { params: { integrationId } }).then((r) => r.data),

  getNamespaces: () =>
    apiClient.get<string[]>('/kubernetes/namespaces').then((r) => r.data),
};
