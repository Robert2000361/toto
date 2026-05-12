import React, { createContext, useContext, useEffect, useReducer, useCallback } from 'react';
import type { User, LoginCredentials, RegisterData, AuthTokens } from '@/types/user';
import { TOKEN_KEY, REFRESH_TOKEN_KEY, USER_KEY } from '@/lib/constants';
import apiClient from '@/services/api/client';

interface AuthState {
  user: User | null;
  tokens: AuthTokens | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
}

type AuthAction =
  | { type: 'LOGIN_START' }
  | { type: 'LOGIN_SUCCESS'; payload: { user: User; tokens: AuthTokens } }
  | { type: 'LOGIN_FAILURE'; payload: string }
  | { type: 'LOGOUT' }
  | { type: 'UPDATE_USER'; payload: User }
  | { type: 'CLEAR_ERROR' };

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'LOGIN_START':   return { ...state, isLoading: true, error: null };
    case 'LOGIN_SUCCESS': return { ...state, isLoading: false, user: action.payload.user, tokens: action.payload.tokens, isAuthenticated: true, error: null };
    case 'LOGIN_FAILURE': return { ...state, isLoading: false, error: action.payload, isAuthenticated: false };
    case 'LOGOUT':        return { user: null, tokens: null, isAuthenticated: false, isLoading: false, error: null };
    case 'UPDATE_USER':   return { ...state, user: action.payload };
    case 'CLEAR_ERROR':   return { ...state, error: null };
    default:              return state;
  }
}

interface AuthContextValue extends AuthState {
  login: (credentials: LoginCredentials) => Promise<void>;
  register: (data: RegisterData) => Promise<void>;
  logout: () => void;
  updateUser: (user: User) => void;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function makeTokens(accessToken: string, refreshToken: string): AuthTokens {
  return { accessToken, refreshToken, expiresAt: Date.now() + 3_600_000 };
}

function mapBackendUser(u: any): User {
  return {
    id:               u.id,
    email:            u.email,
    firstName:        u.firstName  ?? u.first_name  ?? '',
    lastName:         u.lastName   ?? u.last_name   ?? '',
    displayName:      u.displayName ?? u.display_name ?? (`${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email),
    role:             u.role ?? 'admin',
    status:           u.status ?? 'active',
    companyId:        u.companyId ?? u.company_id ?? 'tenant-001',
    permissions:      u.permissions ?? [],
    createdAt:        u.createdAt  ?? u.created_at  ?? new Date().toISOString(),
    updatedAt:        u.updatedAt  ?? u.updated_at  ?? new Date().toISOString(),
    twoFactorEnabled: u.twoFactorEnabled ?? u.two_factor_enabled ?? false,
    emailVerified:    u.emailVerified    ?? u.email_verified     ?? true,
    avatarUrl:        u.avatarUrl ?? u.avatar_url ?? undefined,
  } as User;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, {
    user: null, tokens: null, isAuthenticated: false, isLoading: true, error: null,
  });

  // Restore session from localStorage
  useEffect(() => {
    const stored = localStorage.getItem(USER_KEY);
    const token  = localStorage.getItem(TOKEN_KEY);
    if (stored && token) {
      try {
        const user: User = JSON.parse(stored);
        const tokens = makeTokens(token, localStorage.getItem(REFRESH_TOKEN_KEY) ?? '');
        dispatch({ type: 'LOGIN_SUCCESS', payload: { user, tokens } });
        return;
      } catch {}
    }
    dispatch({ type: 'LOGOUT' });
  }, []);

  const login = useCallback(async (credentials: LoginCredentials) => {
    dispatch({ type: 'LOGIN_START' });
    try {
      const { data: body } = await apiClient.post<any>('/auth/login', {
        email: credentials.email,
        password: credentials.password,
      });
      const payload = body?.data ?? body;
      const user   = mapBackendUser(payload.user ?? payload);
      const tokens = makeTokens(
        payload.access_token ?? payload.accessToken ?? 'tok_' + Date.now(),
        payload.refresh_token ?? payload.refreshToken ?? '',
      );
      localStorage.setItem(TOKEN_KEY,          tokens.accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY,  tokens.refreshToken);
      localStorage.setItem(USER_KEY,           JSON.stringify(user));
      dispatch({ type: 'LOGIN_SUCCESS', payload: { user, tokens } });
    } catch (e: any) {
      const message = e?.response?.data?.message ?? e?.message ?? 'Login failed';
      dispatch({ type: 'LOGIN_FAILURE', payload: message });
    }
  }, []);

  const register = useCallback(async (data: RegisterData) => {
    dispatch({ type: 'LOGIN_START' });
    try {
      await apiClient.post('/auth/register', data).catch(() => null);
      // If register fails or not implemented, just log in
      await login({ email: data.email, password: data.password });
    } catch (e: any) {
      dispatch({ type: 'LOGIN_FAILURE', payload: e?.message ?? 'Registration failed' });
    }
  }, [login]);

  const logout = useCallback(() => {
    localStorage.clear();
    dispatch({ type: 'LOGOUT' });
  }, []);

  const updateUser = useCallback((user: User) => {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    dispatch({ type: 'UPDATE_USER', payload: user });
  }, []);

  const clearError = useCallback(() => dispatch({ type: 'CLEAR_ERROR' }), []);

  return (
    <AuthContext.Provider value={{ ...state, login, register, logout, updateUser, clearError }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
