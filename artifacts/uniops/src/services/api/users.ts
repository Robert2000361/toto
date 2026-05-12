import { apiClient } from './client';
import type { User } from '@/types/user';

interface ListParams {
  search?: string;
  role?: string;
  is_active?: boolean;
  page?: number;
  page_size?: number;
}

export const usersApi = {
  list: (params?: ListParams) =>
    apiClient.get<{ data: User[]; total: number }>('/users', { params }).then(r => r.data),

  get: (id: string) =>
    apiClient.get<User>(`/users/${id}`).then(r => r.data),

  update: (id: string, data: Partial<User>) =>
    apiClient.put<User>(`/users/${id}`, data).then(r => r.data),

  updateMe: (data: Partial<User>) =>
    apiClient.put<User>('/users/me', data).then(r => r.data),

  invite: (email: string, role: string) =>
    apiClient.post('/users/invite', { email, role }).then(r => r.data),

  deactivate: (id: string) =>
    apiClient.patch(`/users/${id}`, { is_active: false }).then(r => r.data),

  changePassword: (currentPassword: string, newPassword: string) =>
    apiClient.post('/users/me/change-password', { current_password: currentPassword, new_password: newPassword }).then(r => r.data),
};
