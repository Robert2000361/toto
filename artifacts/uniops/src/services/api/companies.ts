import { apiClient } from './client';
import type { Company, CompanySettings, UsageStats } from '@/types/company';

export const companiesApi = {
  get: (id: string) =>
    apiClient.get<Company>(`/companies/${id}`).then((r) => r.data),

  update: (id: string, data: Partial<CompanySettings>) =>
    apiClient.patch<Company>(`/companies/${id}`, data).then((r) => r.data),

  getUsage: (id: string) =>
    apiClient.get<UsageStats>(`/companies/${id}/usage`).then((r) => r.data),

  uploadLogo: (id: string, file: File) => {
    const form = new FormData();
    form.append('logo', file);
    return apiClient.post<{ logoUrl: string }>(`/companies/${id}/logo`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }).then((r) => r.data);
  },

  verifyDomain: (id: string, domain: string) =>
    apiClient.post<{ verified: boolean; token: string }>(`/companies/${id}/domains/verify`, { domain }).then((r) => r.data),

  inviteMember: (id: string, payload: { email: string; role: string; teamId?: string }) =>
    apiClient.post(`/companies/${id}/invitations`, payload).then((r) => r.data),

  getMembers: (id: string) =>
    apiClient.get(`/companies/${id}/members`).then((r) => r.data),

  removeMember: (companyId: string, userId: string) =>
    apiClient.delete(`/companies/${companyId}/members/${userId}`),
};
