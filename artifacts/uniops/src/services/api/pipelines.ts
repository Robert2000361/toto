import { apiClient } from './client';
import type { Pipeline, PipelineStats } from '@/types/pipeline';

interface ListParams {
  page?: number;
  limit?: number;
  status?: string;
  repository?: string;
  branch?: string;
  integrationId?: string;
  search?: string;
}

export const pipelinesApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: Pipeline[]; total: number }>('/pipelines', { params }).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<Pipeline>(`/pipelines/${id}`).then((r) => r.data),

  getStats: () =>
    apiClient.get<PipelineStats>('/pipelines/stats').then((r) => r.data),

  retry: (id: string) =>
    apiClient.post<Pipeline>(`/pipelines/${id}/retry`).then((r) => r.data),

  cancel: (id: string) =>
    apiClient.post(`/pipelines/${id}/cancel`).then((r) => r.data),

  getLogs: (id: string, stageId: string, jobId: string) =>
    apiClient.get<{ lines: string[] }>(`/pipelines/${id}/stages/${stageId}/jobs/${jobId}/logs`).then((r) => r.data),

  getHistory: (repository: string, branch?: string, limit = 20) =>
    apiClient.get<Pipeline[]>('/pipelines/history', { params: { repository, branch, limit } }).then((r) => r.data),
};
