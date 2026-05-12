import axios from 'axios';
import { API_BASE_URL, TOKEN_KEY, REFRESH_TOKEN_KEY } from '@/lib/constants';
import { AppError } from '@/lib/error-handler';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && !original._retry) {
      original._retry = true;
      const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (refreshToken) {
        try {
          const { data } = await axios.post(`${API_BASE_URL}/auth/refresh`, { refresh_token: refreshToken });
          localStorage.setItem(TOKEN_KEY, data.access_token ?? data.accessToken);
          if (data.refresh_token ?? data.refreshToken) {
            localStorage.setItem(REFRESH_TOKEN_KEY, data.refresh_token ?? data.refreshToken);
          }
          original.headers.Authorization = `Bearer ${data.access_token ?? data.accessToken}`;
          return apiClient(original);
        } catch {
          localStorage.clear();
          window.location.href = '/auth/login';
        }
      }
    }
    const message = error.response?.data?.message ?? error.message ?? 'Unknown error';
    const code    = error.response?.data?.code    ?? 'UNKNOWN';
    const status  = error.response?.status        ?? 500;
    return Promise.reject(new AppError(message, code, status, error.response?.data?.details));
  },
);

export default apiClient;
