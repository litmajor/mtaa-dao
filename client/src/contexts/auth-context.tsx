import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import authChannel from '../utils/authChannel';
import {
  applySignedOut,
  revalidateAuthSession,
  useAuth as useAuthStore,
  type IdentityTransitionState,
  type AuthSessionUser,
} from '../hooks/useAuth';
import type { UserRole } from './navigation-context';

/**
 * Authentication Context
 *
 * This is an ADAPTER over the single auth store in `hooks/useAuth.ts` (React Query cache keyed by
 * AUTH_QUERY_KEY, verified against GET /api/auth/user with httpOnly cookies). It does not hold its
 * own copy of the user, and it persists nothing to localStorage, so route guards in App.tsx, the
 * hook, and context consumers can never disagree about login/logout/role state.
 *
 * The provider's only own responsibilities are cross-tab sync and reacting to
 * `auth:session-invalid` events raised by authClient.
 */

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  roles?: UserRole | string[];
  firstName?: string;
  lastName?: string;
  phone?: string | null;
  avatar?: string;
  createdAt?: Date;
  lastLogin?: Date;
}

export interface AuthContextType {
  user: AuthUser | null;
  identityTransition: IdentityTransitionState;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  switchRole: (role: UserRole) => Promise<void>;
  clearError: () => void;
  refreshSession: () => Promise<void>;
}

export type { IdentityTransitionState } from '../hooks/useAuth';

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export async function handleAuthChannelEvent(
  queryClient: ReturnType<typeof useQueryClient>,
  event: { type: string },
): Promise<void> {
  if (event.type === 'logout') {
    await applySignedOut(queryClient);
  } else if (event.type === 'login') {
    await revalidateAuthSession(queryClient);
  }
}

const NAV_ROLES: UserRole[] = ['admin', 'manager', 'user', 'viewer'];

/**
 * The navigation layer only knows 'admin' | 'manager' | 'user' | 'viewer'. Server-side admin tiers
 * ('super_admin', legacy 'superUser') collapse to 'admin' here; the raw role stays on the hook's user.
 */
function toNavRole(user: AuthSessionUser): UserRole {
  const raw = user.role ?? (Array.isArray(user.roles) ? user.roles[0] : user.roles?.split(',')[0]) ?? 'user';
  const role = String(raw).trim();
  if (role === 'super_admin' || role === 'superUser') return 'admin';
  return (NAV_ROLES as string[]).includes(role) ? (role as UserRole) : 'user';
}

function toAuthUser(user: AuthSessionUser): AuthUser {
  const name = user.name || [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || 'User';
  return {
    id: user.id,
    name,
    email: user.email ?? '',
    role: toNavRole(user),
    roles: Array.isArray(user.roles) ? user.roles : undefined,
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    avatar: user.profilePicture ?? undefined,
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const store = useAuthStore();
  const [localError, setLocalError] = useState<string | null>(null);

  // Cross-tab sync + forced sign-out. Mounted once here (not in the hook) so listeners aren't duplicated
  // per component. Other tabs re-verify against the cookie session rather than trusting a broadcast payload.
  useEffect(() => {
    const unsubscribe = authChannel.onAuthMessage((event) => {
      void handleAuthChannelEvent(queryClient, event);
    });
    const handleSessionInvalid = () => {
      void applySignedOut(queryClient);
    };
    window.addEventListener('auth:session-invalid', handleSessionInvalid);
    return () => {
      unsubscribe();
      window.removeEventListener('auth:session-invalid', handleSessionInvalid);
    };
  }, [queryClient]);

  const { loginAsync, logoutAsync, refreshSession: storeRefresh, switchRole: storeSwitchRole } = store;

  const login = useCallback(async (email: string, password: string): Promise<void> => {
    setLocalError(null);
    try {
      await loginAsync({ email, password });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Login failed');
      throw err;
    }
  }, [loginAsync]);

  const logout = useCallback(async (): Promise<void> => {
    setLocalError(null);
    try {
      await logoutAsync();
    } catch (err) {
      // The store's onSettled already ended the local session; the API failure is non-fatal.
      console.error('Logout API error (local session cleared):', err);
    }
  }, [logoutAsync]);

  const switchRole = useCallback(async (role: UserRole): Promise<void> => {
    try {
      await storeSwitchRole(role);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Role switch failed');
      throw err;
    }
  }, [storeSwitchRole]);

  const refreshSession = useCallback(async (): Promise<void> => {
    try {
      await storeRefresh();
    } catch {
      // storeRefresh already signed the user out locally; nothing else to do.
    }
  }, [storeRefresh]);

  const clearError = useCallback((): void => setLocalError(null), []);

  const authUser = useMemo(() => (store.user ? toAuthUser(store.user) : null), [store.user]);

  const value = useMemo<AuthContextType>(() => ({
    user: authUser,
    identityTransition: store.identityTransition,
    isAuthenticated: store.isAuthenticated,
    isLoading: store.isLoading,
    error: localError ?? store.error,
    login,
    logout,
    switchRole,
    clearError,
    refreshSession,
  }), [authUser, store.identityTransition, store.isAuthenticated, store.isLoading, store.error, localError, login, logout, switchRole, clearError, refreshSession]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

/**
 * Hook to use authentication context
 */
export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    const hint = typeof window !== 'undefined' ? `location=${window.location.href}` : '';
    console.warn(`useAuth called outside AuthProvider. ${hint} Returning safe default.`);
    // Return a safe default to prevent crashes
    return {
      user: null,
      identityTransition: {
        userId: null,
        identityGeneration: 0,
        isTransitionSettled: false,
      },
      isAuthenticated: false,
      isLoading: true,
      error: null,
      login: async () => {
        throw new Error('AuthProvider not available');
      },
      logout: async () => {
        throw new Error('AuthProvider not available');
      },
      switchRole: async () => {
        throw new Error('AuthProvider not available');
      },
      clearError: () => {},
      refreshSession: async () => {
        throw new Error('AuthProvider not available');
      },
    };
  }
  return context;
};

/**
 * Hook to check if user is authenticated
 */
export const useIsAuthenticated = (): boolean => {
  const { isAuthenticated } = useAuth();
  return isAuthenticated;
};

/**
 * Hook to get current user
 */
export const useAuthUser = (): AuthUser | null => {
  const { user } = useAuth();
  return user;
};

/**
 * Hook to get user role
 */
export const useUserRole = (): UserRole | null => {
  const { user } = useAuth();
  return user?.role || null;
};

export default AuthContext;
