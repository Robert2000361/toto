/**
 * auth.ts — Production implementation
 *
 * ROOT CAUSE SUMMARY
 * ──────────────────
 * The previous file contained zero real HTTP calls.
 * - login() and register() threw "Use AuthContext instead" immediately.
 * - refreshToken() returned the hardcoded string 'new_token' without any
 *   network request, so the interceptor in client.ts thought the refresh
 *   succeeded while the stored access_token was never actually updated.
 * - Sessions appeared to stay alive locally but every API call that reached
 *   the backend was rejected with HTTP 401 (expired token), which triggered
 *   the interceptor again, which called refreshToken() again, which returned
 *   'new_token' again — an infinite silent loop until the browser tab closed.
 *
 * BACKEND CONTRACT (from app/schemas/auth.py)
 * ────────────────────────────────────────────
 * POST /auth/login        → { email, password }
 *                         ← APIResponse<TokenResponse>
 *
 * POST /auth/register     → { email, username, full_name, password, company_name? }
 *                         ← APIResponse<TokenResponse>
 *
 * POST /auth/refresh      → { refresh_token }   ← snake_case (NOT refreshToken)
 *                         ← APIResponse<TokenResponse>
 *
 * POST /auth/logout       → (no body; Bearer token in header)
 *                         ← APIResponse<{}>
 *
 * TokenResponse shape:
 *   { access_token, refresh_token, token_type, expires_in }
 *
 * FIELD NAME MISMATCH (CRITICAL BUG — now fixed here AND in client.ts)
 * ─────────────────────────────────────────────────────────────────────
 * Frontend was sending:   { "refreshToken": "abc" }   ← camelCase
 * Backend expects:        { "refresh_token": "abc" }  ← snake_case
 *
 * FastAPI Pydantic validation rejects camelCase → HTTP 422 Unprocessable Entity.
 * Every single token refresh silently fails.  Fixed in both files.
 *
 * TOKEN STORAGE MAPPING
 * ──────────────────────
 * Backend        → localStorage key
 * access_token   → TOKEN_KEY         ('uniops_token')
 * refresh_token  → REFRESH_TOKEN_KEY ('uniops_refresh_token')
 */

import apiClient from '@/services/api/client';
import { TOKEN_KEY, REFRESH_TOKEN_KEY, USER_KEY } from '@/lib/constants';
import type { LoginCredentials, RegisterData, AuthTokens, User } from '@/types/user';

// ── Shape of what the backend actually returns ────────────────────────────────
interface BackendTokenResponse {
  access_token:  string;
  refresh_token: string;
  token_type:    string;
  expires_in:    number;   // seconds
}

interface BackendLoginPayload {
  user:   User;
  tokens: BackendTokenResponse;
}

interface ApiResponse<T> {
  data:    T;
  message: string;
  success: boolean;
}

export interface LoginResponse {
  user:   User;
  tokens: AuthTokens;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Convert backend snake_case tokens → frontend camelCase AuthTokens. */
function toAuthTokens(raw: BackendTokenResponse): AuthTokens {
  return {
    accessToken:  raw.access_token,
    refreshToken: raw.refresh_token,
    expiresAt:    Date.now() + raw.expires_in * 1_000,
  };
}

/** Persist both tokens to localStorage so the axios interceptor can read them. */
function storeTokens(tokens: AuthTokens): void {
  localStorage.setItem(TOKEN_KEY,         tokens.accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
}

/** Remove all auth-related keys from localStorage. */
function clearStoredAuth(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

// ── Public API ────────────────────────────────────────────────────────────────

export const authApi = {
  /**
   * Authenticate with email + password.
   * Persists tokens to localStorage immediately on success.
   */
  async login(credentials: LoginCredentials): Promise<LoginResponse> {
    const { data: body } = await apiClient.post<ApiResponse<BackendLoginPayload>>(
      '/auth/login',
      {
        email:    credentials.email,
        password: credentials.password,
      },
    );

    const payload = body.data;
    const tokens  = toAuthTokens(payload.tokens);
    storeTokens(tokens);

    return { user: payload.user, tokens };
  },

  /**
   * Register a new user + company.
   *
   * Backend requires: email, username, full_name, password
   * Frontend RegisterData has: firstName, lastName, email, password
   *
   * Mapping:
   *   username  = email prefix (before @)
   *   full_name = firstName + ' ' + lastName
   */
  async register(data: RegisterData): Promise<LoginResponse> {
    const username  = data.email.split('@')[0];
    const full_name = [data.firstName, data.lastName].filter(Boolean).join(' ')
                      || username;

    const { data: body } = await apiClient.post<ApiResponse<BackendLoginPayload>>(
      '/auth/register',
      {
        email:        data.email,
        username,
        full_name,
        password:     data.password,
        company_name: (data as any).companyName ?? undefined,
      },
    );

    const payload = body.data;
    const tokens  = toAuthTokens(payload.tokens);
    storeTokens(tokens);

    return { user: payload.user, tokens };
  },

  /**
   * Exchange a refresh_token for a new token pair.
   *
   * CRITICAL FIX: sends { refresh_token } (snake_case) not { refreshToken }.
   * The previous implementation sent camelCase which FastAPI/Pydantic rejected
   * with HTTP 422 — silently breaking all session renewals.
   *
   * Uses a bare axios instance (not apiClient) to avoid triggering the 401
   * interceptor recursively — if refresh itself fails we redirect to login.
   */
  async refreshToken(refreshToken: string): Promise<AuthTokens> {
    const { default: axios } = await import('axios');
    const { API_BASE_URL }   = await import('@/lib/constants');

    const { data: body } = await axios.post<ApiResponse<BackendTokenResponse>>(
      `${API_BASE_URL}/auth/refresh`,
      { refresh_token: refreshToken },   // ← snake_case matches RefreshTokenRequest
      { headers: { 'Content-Type': 'application/json' } },
    );

    const tokens = toAuthTokens(body.data);
    storeTokens(tokens);
    return tokens;
  },

  /**
   * Invalidate the session server-side and wipe localStorage.
   * Fire-and-forget: network failures are swallowed — logout must always
   * succeed locally so the user is never stuck in a broken session state.
   */
  async logout(): Promise<void> {
    try {
      const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
      await apiClient.post('/auth/logout', null, {
        headers: refreshToken ? { 'X-Refresh-Token': refreshToken } : {},
      });
    } catch {
      // Intentionally silent — local cleanup happens in finally.
    } finally {
      clearStoredAuth();
    }
  },

  /**
   * Trigger a password-reset email.
   * SECURITY: always returns 200 — do not infer email existence from response.
   */
  async requestPasswordReset(email: string): Promise<void> {
    await apiClient.post('/auth/forgot-password', { email });
  },

  /**
   * Submit the reset token + new password received via email link.
   */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    await apiClient.post('/auth/reset-password', {
      token,
      new_password: newPassword,
    });
  },

  /**
   * Verify the 6-digit TOTP code during 2FA login.
   */
  async verifyTwoFactor(code: string): Promise<void> {
    await apiClient.post('/auth/2fa/verify', { code });
  },

  /**
   * Verify email address using the token from the verification email.
   */
  async verifyEmail(token: string): Promise<void> {
    await apiClient.post('/auth/verify-email', { token });
  },
};
