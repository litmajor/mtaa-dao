import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { AuthApiError, authClient } from "@/utils/authClient";
import authChannel from "@/utils/authChannel";

/**
 * SINGLE SOURCE OF TRUTH for auth state.
 *
 * The verified session lives in the React Query cache under AUTH_QUERY_KEY (populated from
 * GET /api/auth/user; credentials are httpOnly cookies). Everything reads from there:
 *  - this hook (route guards and most components)
 *  - `contexts/auth-context.tsx`, which is a thin adapter over this same store
 * Identity, role and superuser status are never persisted in or trusted from localStorage.
 */
export const AUTH_QUERY_KEY = ["/api/auth/user"] as const;

export interface AuthSessionUser {
  id: string;
  email: string | null;
  phone: string | null;
  username: string;
  name?: string | null;
  firstName: string;
  lastName: string;
  roles?: string | string[];
  role?: string;
  walletAddress?: string | null;
  isEmailVerified?: boolean;
  isPhoneVerified?: boolean;
  profilePicture?: string | null;
  // Optional extended properties used across the app
  isSuperUser?: boolean;
  isAdmin?: boolean;
  currentDaoId?: string;
  daoId?: string;
  daos?: string[];
  token?: string | null;
}

interface AuthResponse {
  success: boolean;
  data?: {
    user: AuthSessionUser;
    accessToken: string;
  };
  error?: {
    message: string;
  };
}

interface RegistrationResponse {
  success: boolean;
  message?: string;
  data?: {
    user?: AuthSessionUser;
    csrfToken?: string;
  };
  error?: string | { message?: string };
}

/* ------------------------------------------------------------------ */
/* Role helpers (derive from the verified /api/auth/user payload only) */
/* ------------------------------------------------------------------ */

// Mirrors server `requireRole('super_admin', 'admin')` on /api/admin.
// 'superUser' is the legacy role string still issued by server/routes/admin.ts admin-login.
const ADMIN_ROLES = ['admin', 'super_admin', 'superUser'];
const SUPER_ROLES = ['super_admin', 'superUser'];

function roleList(user: AuthSessionUser | null | undefined): string[] {
  if (!user) return [];
  const raw: unknown[] = [];
  if (user.role) raw.push(user.role);
  if (Array.isArray(user.roles)) raw.push(...user.roles);
  else if (typeof user.roles === 'string') raw.push(...user.roles.split(','));
  return raw.map((r) => String(r).trim()).filter(Boolean);
}

export function isAdminUser(user: AuthSessionUser | null | undefined): boolean {
  if (!user) return false;
  return user.isSuperUser === true || user.isAdmin === true || roleList(user).some((r) => ADMIN_ROLES.includes(r));
}

export function isSuperUser(user: AuthSessionUser | null | undefined): boolean {
  if (!user) return false;
  return user.isSuperUser === true || roleList(user).some((r) => SUPER_ROLES.includes(r));
}

/**
 * Mark the session as signed out everywhere in this tab: drops all cached server data
 * and pins the auth query to a signed-out result (no network call, no refetch loop).
 */
export function applySignedOut(queryClient: QueryClient): void {
  queryClient.clear();
  queryClient.setQueryData<AuthResponse>(AUTH_QUERY_KEY as unknown as unknown[], { success: false });
}

function toCache(user: AuthSessionUser): AuthResponse {
  // Tokens live in httpOnly cookies and are intentionally not readable from JS.
  return { success: true, data: { user, accessToken: '' } };
}

export function useAuth() {
  // React Query's QueryClient typings in this repo are slightly different; narrow to any where we call imperative methods
  const queryClient = useQueryClient() as any;
  const navigate = useNavigate();

  const queryFn = async (): Promise<AuthResponse> => {
    try {
      // /api/auth/user responds with { success, data: { user } }; authClient unwraps `data`.
      const payload = await authClient.get<AuthSessionUser | { user: AuthSessionUser }>("/api/auth/user");
      const user = (payload as { user?: AuthSessionUser })?.user ?? (payload as AuthSessionUser);
      return toCache(user);
    } catch (err) {
      if (err instanceof AuthApiError && err.statusCode === 401) {
        return { success: false };
      }
      throw err;
    }
  };

  // Build options as `any` to allow use of older/newer react-query option names
  const queryOptions: any = {
    queryKey: AUTH_QUERY_KEY,
    queryFn,
    // A missing session is a normal signed-out state, not a transient query failure.
    retry: false,
    staleTime: 5 * 60 * 1000, // 5 minutes
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  };

  const { data: authData, isLoading, error, refetch } = useQuery<AuthResponse, unknown>(queryOptions as any);

  const loginMutation = useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      // Login endpoint returns CSRF token in response + sets cookies
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || "Login failed");
      }

      return res.json();
    },
    onSuccess: (data) => {
      if (data.success && data.data?.user) {
        queryClient.setQueryData(AUTH_QUERY_KEY, toCache(data.data.user));
        // Other tabs re-verify against the cookie session instead of trusting a broadcast payload.
        authChannel.postAuthMessage({ type: 'login', payload: {} });
      }
      navigate("/dashboard");
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      // Use authClient which ensures cookies are sent
      return authClient.post("/api/auth/logout", {});
    },
    // onSettled (not onSuccess): the local session must end even if the API call fails.
    onSettled: () => {
      applySignedOut(queryClient);
      authChannel.postAuthMessage({ type: 'logout', payload: {} });
      navigate("/login", { replace: true });
    },
  });

  const registerMutation = useMutation({
    mutationFn: async ({ email, password, name, walletAddress }: {
      email: string;
      password: string;
      name: string;
      walletAddress?: string;
    }) => {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: 'include',
        body: JSON.stringify({ email, password, name, walletAddress }),
      });

      const payload = await res.json() as RegistrationResponse;
      if (!res.ok) {
        const message = typeof payload.error === 'string'
          ? payload.error
          : payload.error?.message;
        throw new Error(message || "Registration failed");
      }

      return payload;
    },
    onSuccess: (data) => {
      if (data.success && data.data?.user) {
        queryClient.setQueryData(AUTH_QUERY_KEY, toCache(data.data.user));
        navigate("/dashboard");
      }
    },
  });

  /** Re-verify the session against the server (e.g. right after an out-of-band login like admin-login). */
  const refetchUser = async (): Promise<AuthSessionUser | null> => {
    const result = await refetch();
    return result.data?.data?.user ?? null;
  };

  /** Rotate the access cookie, then re-read the verified user. Signs out locally if refresh fails. */
  const refreshSession = async (): Promise<void> => {
    try {
      await authClient.post('/api/auth/refresh-token');
      await refetchUser();
    } catch (err) {
      applySignedOut(queryClient);
      authChannel.postAuthMessage({ type: 'logout', payload: {} });
      throw err;
    }
  };

  /**
   * NOTE: POST /api/auth/switch-role is not implemented in server/ at the time of writing,
   * so this will reject until the backend route exists. Kept so callers keep a single code path.
   */
  const switchRole = async (role: string): Promise<AuthSessionUser> => {
    const updated = await authClient.post<AuthSessionUser | { user: AuthSessionUser }>('/api/auth/switch-role', { role });
    const user = (updated as { user?: AuthSessionUser })?.user ?? (updated as AuthSessionUser);
    queryClient.setQueryData(AUTH_QUERY_KEY, toCache(user));
    return user;
  };

  const user = authData?.data?.user ?? null;

  return {
    user,
    // Credentials are httpOnly cookies: there is no JS-readable access token. Callers must send
    // `credentials: 'include'` (or use authClient) instead of an Authorization header.
    token: null as string | null,
    isLoading: isLoading,
    isAuthenticated: !!user,
    isAdmin: isAdminUser(user),
    isSuperUser: isSuperUser(user),
    // error from useQuery may be unknown; normalize safely
    error: ((error as any)?.message as string) || null,
    login: loginMutation.mutate,
    loginAsync: loginMutation.mutateAsync,
    logout: logoutMutation.mutate,
    logoutAsync: logoutMutation.mutateAsync,
    register: registerMutation.mutate,
    refreshSession,
    refetchUser,
    switchRole,
    isLoginLoading: loginMutation.isPending,
    isLogoutLoading: logoutMutation.isPending,
    isRegisterLoading: registerMutation.isPending,
    registrationMessage: registerMutation.data?.message ?? null,
    registrationError: registerMutation.error instanceof Error
      ? registerMutation.error.message
      : null,
  };
}
