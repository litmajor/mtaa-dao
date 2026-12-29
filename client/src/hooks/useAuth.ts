import {
  CancelledError,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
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
export const AUTH_IDENTITY_QUERY_KEY = ["auth", "identity-transition"] as const;

export interface IdentityTransitionState {
  userId: string | null;
  identityGeneration: number;
  isTransitionSettled: boolean;
}

interface AuthIdentityRecord extends IdentityTransitionState {
  verifiedUserId: string | null;
  hasVerifiedIdentity: boolean;
  requestGeneration: number;
}

const INITIAL_AUTH_IDENTITY_RECORD: AuthIdentityRecord = {
  userId: null,
  identityGeneration: 0,
  isTransitionSettled: false,
  verifiedUserId: null,
  hasVerifiedIdentity: false,
  requestGeneration: 0,
};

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

export interface AuthResponse {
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
export async function applySignedOut(
  queryClient: QueryClient,
  requestGeneration = beginIdentityVerification(queryClient),
): Promise<boolean> {
  return publishVerifiedAuthResponse(
    queryClient,
    requestGeneration,
    { success: false },
    true,
  );
}

function toCache(user: AuthSessionUser): AuthResponse {
  // Tokens live in httpOnly cookies and are intentionally not readable from JS.
  return { success: true, data: { user, accessToken: '' } };
}

function getIdentityRecord(queryClient: QueryClient): AuthIdentityRecord {
  return queryClient.getQueryData<AuthIdentityRecord>(AUTH_IDENTITY_QUERY_KEY)
    ?? INITIAL_AUTH_IDENTITY_RECORD;
}

export function getIdentityTransitionState(queryClient: QueryClient): IdentityTransitionState {
  const { userId, identityGeneration, isTransitionSettled } = getIdentityRecord(queryClient);
  return { userId, identityGeneration, isTransitionSettled };
}

function setIdentityRecord(queryClient: QueryClient, record: AuthIdentityRecord): void {
  queryClient.setQueryData(AUTH_IDENTITY_QUERY_KEY, record);
}

function beginIdentityVerification(queryClient: QueryClient): number {
  const current = getIdentityRecord(queryClient);
  const requestGeneration = current.requestGeneration + 1;
  setIdentityRecord(queryClient, {
    ...current,
    userId: null,
    isTransitionSettled: false,
    requestGeneration,
  });
  return requestGeneration;
}

function settleIdentityVerificationFailure(
  queryClient: QueryClient,
  requestGeneration: number,
): void {
  const current = getIdentityRecord(queryClient);
  if (current.requestGeneration !== requestGeneration) return;

  // Keep the last verified identity for comparison, but require a successful retry before reuse.
  setIdentityRecord(queryClient, {
    ...current,
    userId: null,
    isTransitionSettled: true,
  });
}

function isAuthLifecycleQuery(queryKey: readonly unknown[]): boolean {
  return (
    (queryKey.length === AUTH_QUERY_KEY.length && queryKey[0] === AUTH_QUERY_KEY[0])
    || (
      queryKey.length === AUTH_IDENTITY_QUERY_KEY.length
      && queryKey[0] === AUTH_IDENTITY_QUERY_KEY[0]
      && queryKey[1] === AUTH_IDENTITY_QUERY_KEY[1]
    )
  );
}

async function clearNonAuthQueryState(queryClient: QueryClient): Promise<void> {
  const isNonAuthQuery = (query: { queryKey: readonly unknown[] }) =>
    !isAuthLifecycleQuery(query.queryKey);
  const cancellation = queryClient.cancelQueries({ predicate: isNonAuthQuery });
  queryClient.removeQueries({ predicate: isNonAuthQuery });
  await cancellation;
}

async function publishVerifiedAuthResponse(
  queryClient: QueryClient,
  requestGeneration: number,
  response: AuthResponse,
  forceClear = false,
): Promise<boolean> {
  let current = getIdentityRecord(queryClient);
  if (current.requestGeneration !== requestGeneration) return false;

  const nextUserId = response.success ? response.data?.user.id ?? null : null;
  const identityChanged = current.hasVerifiedIdentity
    && current.verifiedUserId !== nextUserId;

  if (forceClear || identityChanged) {
    await clearNonAuthQueryState(queryClient);
    current = getIdentityRecord(queryClient);
    if (current.requestGeneration !== requestGeneration) return false;
  }

  const nextRecord: AuthIdentityRecord = {
    userId: nextUserId,
    identityGeneration: current.identityGeneration + (identityChanged ? 1 : 0),
    isTransitionSettled: true,
    verifiedUserId: nextUserId,
    hasVerifiedIdentity: true,
    requestGeneration,
  };

  queryClient.setQueryData(AUTH_QUERY_KEY, response);
  setIdentityRecord(queryClient, nextRecord);
  return true;
}

export async function verifyAuthSession(queryClient: QueryClient): Promise<AuthResponse> {
  const requestGeneration = beginIdentityVerification(queryClient);

  try {
    const payload = await authClient.get<AuthSessionUser | { user: AuthSessionUser }>('/api/auth/user');
    const user = (payload as { user?: AuthSessionUser })?.user ?? payload as AuthSessionUser;
    if (!user || typeof user.id !== 'string' || user.id.length === 0) {
      throw new Error('Session verification did not return a valid user ID');
    }

    const response = toCache(user);
    const published = await publishVerifiedAuthResponse(queryClient, requestGeneration, response);
    if (!published) throw new CancelledError({ revert: true, silent: true });
    return response;
  } catch (error) {
    if (error instanceof AuthApiError && error.statusCode === 401) {
      const signedOut: AuthResponse = { success: false };
      const published = await publishVerifiedAuthResponse(queryClient, requestGeneration, signedOut);
      if (!published) throw new CancelledError({ revert: true, silent: true });
      return signedOut;
    }

    settleIdentityVerificationFailure(queryClient, requestGeneration);
    throw error;
  }
}

export async function revalidateAuthSession(queryClient: QueryClient): Promise<void> {
  beginIdentityVerification(queryClient);
  await queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY });
}

export function useAuth() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const { data: authData, isLoading: queryIsLoading, error, refetch } = useQuery<AuthResponse, unknown>({
    queryKey: AUTH_QUERY_KEY,
    queryFn: () => verifyAuthSession(queryClient),
    retry: false,
    staleTime: 5 * 60 * 1000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const { data: identityRecord = INITIAL_AUTH_IDENTITY_RECORD } = useQuery<AuthIdentityRecord>({
    queryKey: AUTH_IDENTITY_QUERY_KEY,
    queryFn: () => getIdentityRecord(queryClient),
    enabled: false,
    initialData: INITIAL_AUTH_IDENTITY_RECORD,
    staleTime: Infinity,
  });

  const loginMutation = useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      const requestGeneration = beginIdentityVerification(queryClient);
      try {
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

        return { payload: await res.json(), requestGeneration };
      } catch (error) {
        settleIdentityVerificationFailure(queryClient, requestGeneration);
        throw error;
      }
    },
    onSuccess: async ({ payload, requestGeneration }) => {
      if (payload.success && payload.data?.user) {
        const published = await publishVerifiedAuthResponse(
          queryClient,
          requestGeneration,
          toCache(payload.data.user),
        );
        if (!published) return;
        // Other tabs re-verify against the cookie session instead of trusting a broadcast payload.
        authChannel.postAuthMessage({ type: 'login', payload: {} });
      } else {
        settleIdentityVerificationFailure(queryClient, requestGeneration);
      }
      navigate("/dashboard");
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      // Use authClient which ensures cookies are sent
      return authClient.post("/api/auth/logout", {});
    },
    onMutate: () => beginIdentityVerification(queryClient),
    // onSettled (not onSuccess): the local session must end even if the API call fails.
    onSettled: async (_data, _error, _variables, requestGeneration) => {
      const signedOut = await applySignedOut(queryClient, requestGeneration);
      if (!signedOut) return;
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
      const requestGeneration = beginIdentityVerification(queryClient);
      try {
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

        return { payload, requestGeneration };
      } catch (error) {
        settleIdentityVerificationFailure(queryClient, requestGeneration);
        throw error;
      }
    },
    onSuccess: async ({ payload, requestGeneration }) => {
      if (payload.success && payload.data?.user) {
        const published = await publishVerifiedAuthResponse(
          queryClient,
          requestGeneration,
          toCache(payload.data.user),
        );
        if (!published) return;
        navigate("/dashboard");
      } else {
        settleIdentityVerificationFailure(queryClient, requestGeneration);
      }
    },
  });

  /** Re-verify the session against the server (e.g. right after an out-of-band login like admin-login). */
  const refetchUser = async (): Promise<AuthSessionUser | null> => {
    const result = await refetch();
    const user = result.data?.data?.user ?? null;
    const identity = getIdentityTransitionState(queryClient);
    return identity.isTransitionSettled && identity.userId === (user?.id ?? null)
      ? user
      : null;
  };

  /** Rotate the access cookie, then re-read the verified user. Signs out locally if refresh fails. */
  const refreshSession = async (): Promise<void> => {
    const requestGeneration = beginIdentityVerification(queryClient);
    try {
      await authClient.post('/api/auth/refresh-token');
      await refetchUser();
    } catch (err) {
      const signedOut = await applySignedOut(queryClient, requestGeneration);
      if (signedOut) authChannel.postAuthMessage({ type: 'logout', payload: {} });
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
    const identity = getIdentityRecord(queryClient);
    if (identity.hasVerifiedIdentity && identity.verifiedUserId !== user.id) {
      const requestGeneration = beginIdentityVerification(queryClient);
      await publishVerifiedAuthResponse(queryClient, requestGeneration, toCache(user));
    } else {
      queryClient.setQueryData(AUTH_QUERY_KEY, toCache(user));
    }
    return user;
  };

  const sessionUser = authData?.success ? authData.data?.user ?? null : null;
  const identityTransition: IdentityTransitionState = {
    userId: identityRecord.userId,
    identityGeneration: identityRecord.identityGeneration,
    isTransitionSettled: identityRecord.isTransitionSettled,
  };
  const identityMatchesSession = identityTransition.isTransitionSettled
    && identityTransition.userId === (sessionUser?.id ?? null);
  const user = identityMatchesSession ? sessionUser : null;
  const isLoading = queryIsLoading || !identityTransition.isTransitionSettled;

  return {
    user,
    identityTransition,
    // Credentials are httpOnly cookies: there is no JS-readable access token. Callers must send
    // `credentials: 'include'` (or use authClient) instead of an Authorization header.
    token: null as string | null,
    isLoading: isLoading,
    isAuthenticated: !!user,
    isAdmin: isAdminUser(user),
    isSuperUser: isSuperUser(user),
    // error from useQuery may be unknown; normalize safely
    error: error instanceof CancelledError ? null : ((error as any)?.message as string) || null,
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
    registrationMessage: registerMutation.data?.payload.message ?? null,
    registrationError: registerMutation.error instanceof Error
      ? registerMutation.error.message
      : null,
  };
}
