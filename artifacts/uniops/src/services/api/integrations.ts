import { apiClient } from './client';
import type { Integration } from '@/types/integration';

export const integrationsApi = {
  list: () =>
    apiClient.get<{ data: Integration[]; total?: number } | Integration[]>('/integrations')
      .then((r) => {
        // Backend returns { data: [...], total: N } — unwrap the inner array
        const body = r.data as any;
        return Array.isArray(body) ? body : (body?.data ?? []) as Integration[];
      }),

  get: (id: string) =>
    apiClient.get<Integration>(`/integrations/${id}`).then((r) => r.data),

  create: (data: Partial<Integration>) =>
    apiClient.post<Integration>('/integrations', data).then((r) => r.data),

  update: (id: string, data: Partial<Integration>) =>
    apiClient.patch<Integration>(`/integrations/${id}`, data).then((r) => r.data),

  delete: (id: string) =>
    apiClient.delete(`/integrations/${id}`),

  testConnection: (id: string) =>
    apiClient.post<{ success: boolean; message: string }>(`/integrations/${id}/test`).then((r) => r.data),

  syncNow: (id: string) =>
    apiClient.post(`/integrations/${id}/sync`).then((r) => r.data),

  connectGitHub: (code: string) =>
    apiClient.post<Integration>('/integrations/github/callback', { code }).then((r) => r.data),

  connectGitLab: (code: string) =>
    apiClient.post<Integration>('/integrations/gitlab/callback', { code }).then((r) => r.data),

  connectAWS: (payload: { roleArn: string; externalId: string; region: string }) =>
    apiClient.post<Integration>('/integrations/aws', payload).then((r) => r.data),

  connectGCP: (payload: { projectId: string; serviceAccountKey: string }) =>
    apiClient.post<Integration>('/integrations/gcp', payload).then((r) => r.data),

  connectAzure: (payload: { tenantId: string; clientId: string; clientSecret: string; subscriptionId: string }) =>
    apiClient.post<Integration>('/integrations/azure', payload).then((r) => r.data),

  connectKubernetes: (kubeconfig: string, clusterName: string) =>
    apiClient.post<Integration>('/integrations/kubernetes', { kubeconfig, clusterName }).then((r) => r.data),

  connectSlack: (webhookUrl: string, channel: string) =>
    apiClient.post<Integration>('/integrations/slack', { webhookUrl, channel }).then((r) => r.data),

  connectTeams: (webhookUrl: string) =>
    apiClient.post<Integration>('/integrations/teams', { webhookUrl }).then((r) => r.data),
};
