import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from './auth-context';
import { authClient } from '@/utils/authClient';
import { buildEnvironmentUrl } from '@/utils/environmentRoutes';

/**
 * Persona/Subprofile Context
 * Manages user's active subprofile (okedi/yuki/amara) with:
 * - Real-time switching between subprofiles
 * - Dashboard reorganization per subprofile
 * - Subprofile details and metadata
 * - Profile-specific preferences (expanded sections, scroll position, etc.)
 * - localStorage for immediate UI updates
 * - Backend API for persistent storage
 */

export type SubprofileType = 'okedi' | 'yuki' | 'amara';

export interface SubprofileDetails {
  id: SubprofileType;
  name: string;
  role: string;
  description: string;
  icon: string;
  color: string;
  focusAreas: string[];
  unlockPriorities: string[];
}

/**
 * Profile-specific preferences stored per subprofile
 * Allows dashboards to remember state across profile switches
 */
export interface SubprofilePreferences {
  expandedSections?: Record<string, boolean>; // Dashboard section expanded states
  scrollPosition?: number; // Dashboard scroll position
  selectedTab?: string; // Current tab in tabbed interfaces
  filters?: Record<string, any>; // Active filters
  sortOrder?: Record<string, 'asc' | 'desc'>; // Sort preferences per dashboard
  viewMode?: 'grid' | 'list' | 'compact'; // View preference
  customSettings?: Record<string, any>; // Profile-specific settings
}

interface PersonaContextType {
  activeSubprofile: SubprofileType | null;
  subprofileDetails: SubprofileDetails | null;
  preferences: SubprofilePreferences;
  isLoading: boolean;
  error: string | null;
  switchSubprofile: (subprofile: SubprofileType) => Promise<void>;
  refreshSubprofile: () => Promise<void>;
  updatePreferences: (key: keyof SubprofilePreferences, value: any) => void;
  getPreference: (key: keyof SubprofilePreferences) => any;
  clearError: () => void;
}

const PersonaContext = createContext<PersonaContextType | undefined>(undefined);

const SUBPROFILE_STORAGE_KEY_PREFIX = 'mtaa_dao_active_subprofile:v1:';
const SUBPROFILE_PREFERENCES_KEY_PREFIX = 'mtaa_dao_subprofile_preferences:v1:';
const SUBPROFILE_DETAILS_KEY_PREFIX = 'mtaa_dao_subprofile_details:v1:';

export function getSubprofileStorageKey(userId: string): string {
  return `${SUBPROFILE_STORAGE_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

export function getSubprofileDetailsStorageKey(userId: string): string {
  return `${SUBPROFILE_DETAILS_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

export function getSubprofilePreferencesStorageKey(userId: string, subprofile: SubprofileType): string {
  return `${SUBPROFILE_PREFERENCES_KEY_PREFIX}${encodeURIComponent(userId)}:${subprofile}`;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/**
 * PersonaProvider Component
 * Wraps app to provide subprofile context to all children
 */
export function PersonaProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const effectiveUserId = isAuthenticated && isTransitionSettled ? userId : null;

  const [activeSubprofile, setActiveSubprofile] = useState<SubprofileType | null>(null);
  const [subprofileDetails, setSubprofileDetails] = useState<SubprofileDetails | null>(null);
  const [preferences, setPreferences] = useState<SubprofilePreferences>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshAbortRef = useRef<AbortController | null>(null);
  const switchAbortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const latestIdentityRef = useRef({
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
  });
  latestIdentityRef.current = {
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
  };

  const isCurrentIdentity = useCallback(
    (capturedUserId: string, capturedGeneration: number, signal?: AbortSignal) => {
      const latest = latestIdentityRef.current;
      return (
        !signal?.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration
      );
    },
    []
  );

  /**
   * Load preferences for a specific subprofile
   */
  const loadPreferencesForProfile = useCallback((targetUserId: string | null, subprofile: SubprofileType) => {
    if (!targetUserId) return {};
    try {
      const stored = localStorage.getItem(getSubprofilePreferencesStorageKey(targetUserId, subprofile));
      return stored ? JSON.parse(stored) : {};
    } catch (err) {
      console.error(`Failed to load preferences for ${subprofile}:`, err);
      return {};
    }
  }, []);

  /**
   * Save preferences for a specific subprofile
   */
  const savePreferencesForProfile = useCallback((targetUserId: string | null, subprofile: SubprofileType, prefs: SubprofilePreferences) => {
    if (!targetUserId) return;
    try {
      localStorage.setItem(getSubprofilePreferencesStorageKey(targetUserId, subprofile), JSON.stringify(prefs));
    } catch (err) {
      console.error(`Failed to save preferences for ${subprofile}:`, err);
    }
  }, []);

  /**
   * Update a specific preference
   */
  const updatePreferences = useCallback((key: keyof SubprofilePreferences, value: any) => {
    setPreferences((prev) => {
      const updated = { ...prev, [key]: value };
      // Save to localStorage immediately
      if (activeSubprofile && effectiveUserId) {
        savePreferencesForProfile(effectiveUserId, activeSubprofile, updated);
      }
      return updated;
    });
  }, [activeSubprofile, effectiveUserId, savePreferencesForProfile]);

  /**
   * Get a specific preference value
   */
  const getPreference = useCallback((key: keyof SubprofilePreferences) => {
    return preferences[key];
  }, [preferences]);

  /**
   * Fetch current active subprofile from backend
   */
  const refreshSubprofile = useCallback(async () => {
    refreshAbortRef.current?.abort();
    refreshAbortRef.current = null;
    requestIdRef.current += 1;
    const capturedRequestId = requestIdRef.current;

    if (!effectiveUserId) {
      setActiveSubprofile(null);
      setSubprofileDetails(null);
      setPreferences({});
      setIsLoading(false);
      setError(null);
      return;
    }

    const capturedUserId = effectiveUserId;
    const capturedGeneration = identityGeneration;
    const controller = new AbortController();
    refreshAbortRef.current = controller;

    try {
      setIsLoading(true);
      setError(null);

      const data = await authClient.get<{
        activeSubprofile: SubprofileType | null;
        details: SubprofileDetails | null;
      }>('/api/personas/subprofile/active', {
        signal: controller.signal,
      });

      if (
        !isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal) ||
        requestIdRef.current !== capturedRequestId
      ) {
        return;
      }

      const subprofileKey = getSubprofileStorageKey(capturedUserId);
      const detailsKey = getSubprofileDetailsStorageKey(capturedUserId);

      // Store in user-scoped localStorage for immediate availability
      if (data.activeSubprofile) {
        localStorage.setItem(subprofileKey, data.activeSubprofile);
      } else {
        localStorage.removeItem(subprofileKey);
      }
      setActiveSubprofile(data.activeSubprofile);
      if (data.details) {
        localStorage.setItem(detailsKey, JSON.stringify(data.details));
      } else {
        localStorage.removeItem(detailsKey);
      }
      setSubprofileDetails(data.details);
      setPreferences(
        data.activeSubprofile ? loadPreferencesForProfile(capturedUserId, data.activeSubprofile) : {}
      );
    } catch (err) {
      if (
        isAbortError(err) ||
        !isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal) ||
        requestIdRef.current !== capturedRequestId
      ) {
        return;
      }

      const errorMessage = err instanceof Error ? err.message : 'Failed to refresh subprofile';
      setError(errorMessage);
      console.error('Subprofile refresh error:', err);

      // Fall back to current user's namespaced localStorage only
      const stored = localStorage.getItem(getSubprofileStorageKey(capturedUserId));
      if (stored) {
        setActiveSubprofile(stored as SubprofileType);
        const storedDetails = localStorage.getItem(getSubprofileDetailsStorageKey(capturedUserId));
        if (storedDetails) {
          setSubprofileDetails(JSON.parse(storedDetails));
        }
      }
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
      if (
        isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal) &&
        requestIdRef.current === capturedRequestId
      ) {
        setIsLoading(false);
      }
    }
  }, [effectiveUserId, identityGeneration, isCurrentIdentity, loadPreferencesForProfile]);

  /**
   * Switch to a different subprofile
   */
  const switchSubprofile = useCallback(
    async (subprofile: SubprofileType) => {
      if (!effectiveUserId) {
        const authError = new Error('Sign in to switch personas');
        setError(authError.message);
        throw authError;
      }
      if (activeSubprofile === subprofile) return;

      switchAbortRef.current?.abort();
      const capturedUserId = effectiveUserId;
      const capturedGeneration = identityGeneration;
      const controller = new AbortController();
      switchAbortRef.current = controller;

      setIsLoading(true);
      setError(null);
      try {
        const response = await authClient.fetch('/api/personas/subprofile/switch', {
          method: 'POST',
          body: JSON.stringify({ subprofile }),
          signal: controller.signal,
        });

        if (!isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal)) {
          return;
        }

        const data = await response.json().catch(() => undefined) as {
          activeSubprofile?: SubprofileType;
          details?: SubprofileDetails | null;
          error?: string | { message?: string };
        } | undefined;

        if (!isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal)) {
          return;
        }

        if (!response.ok) {
          const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
          throw new Error(message || `Failed to switch persona: ${response.statusText}`);
        }
        if (data?.activeSubprofile !== subprofile) {
          throw new Error('The server did not confirm the requested persona');
        }

        setActiveSubprofile(subprofile);
        setPreferences(loadPreferencesForProfile(capturedUserId, subprofile));
        localStorage.setItem(getSubprofileStorageKey(capturedUserId), subprofile);
        if (data.details) {
          localStorage.setItem(getSubprofileDetailsStorageKey(capturedUserId), JSON.stringify(data.details));
          setSubprofileDetails(data.details);
        }

        // Trigger dashboard reorganization
        window.dispatchEvent(new CustomEvent('subprofile-changed', { detail: { subprofile } }));
      } catch (err) {
        if (
          isAbortError(err) ||
          !isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal)
        ) {
          return;
        }
        const errorMessage = err instanceof Error ? err.message : 'Failed to switch subprofile';
        setError(errorMessage);
        console.error('Subprofile switch error:', err);
        throw err;
      } finally {
        if (switchAbortRef.current === controller) {
          switchAbortRef.current = null;
        }
        if (isCurrentIdentity(capturedUserId, capturedGeneration, controller.signal)) {
          setIsLoading(false);
        }
      }
    },
    [effectiveUserId, identityGeneration, activeSubprofile, isCurrentIdentity, loadPreferencesForProfile]
  );

  /**
   * Clear error state
   */
  const clearError = useCallback(() => {
    setError(null);
  }, []);

  /**
   * Load subprofile on mount and identity transitions
   */
  useEffect(() => {
    switchAbortRef.current?.abort();

    if (!effectiveUserId) {
      refreshAbortRef.current?.abort();
      setActiveSubprofile(null);
      setSubprofileDetails(null);
      setPreferences({});
      setIsLoading(false);
      setError(null);
      return;
    }

    // Check current user's namespaced localStorage first for immediate load
    const storedSubprofile = localStorage.getItem(getSubprofileStorageKey(effectiveUserId)) as SubprofileType | null;
    const storedDetails = localStorage.getItem(getSubprofileDetailsStorageKey(effectiveUserId));

    if (storedSubprofile) {
      setActiveSubprofile(storedSubprofile);
      if (storedDetails) {
        setSubprofileDetails(JSON.parse(storedDetails));
      }
      // Load preferences for this profile
      const profilePrefs = loadPreferencesForProfile(effectiveUserId, storedSubprofile);
      setPreferences(profilePrefs);
    } else {
      setActiveSubprofile(null);
      setSubprofileDetails(null);
      setPreferences({});
    }

    // Then sync with backend
    void refreshSubprofile();

    return () => {
      refreshAbortRef.current?.abort();
      switchAbortRef.current?.abort();
    };
  }, [effectiveUserId, identityGeneration, refreshSubprofile, loadPreferencesForProfile]);

  const value: PersonaContextType = {
    activeSubprofile,
    subprofileDetails,
    preferences,
    isLoading,
    error,
    switchSubprofile,
    refreshSubprofile,
    updatePreferences,
    getPreference,
    clearError,
  };

  return (
    <PersonaContext.Provider value={value}>
      {children}
    </PersonaContext.Provider>
  );
}

/**
 * Hook to use Persona context
 * Must be used within PersonaProvider
 */
export function usePersona(): PersonaContextType {
  const context = useContext(PersonaContext);
  if (context === undefined) {
    throw new Error('usePersona must be used within a PersonaProvider');
  }
  return context;
}

/**
 * Hook to get active subprofile only
 */
export function useActiveSubprofile(): SubprofileType | null {
  const { activeSubprofile } = usePersona();
  return activeSubprofile;
}

/**
 * Hook to get subprofile details only
 */
export function useSubprofileDetails(): SubprofileDetails | null {
  const { subprofileDetails } = usePersona();
  return subprofileDetails;
}

/**
 * Hook to access and update profile-specific preferences
 * Example: const { preferences, updatePreferences } = useSubprofilePreferences();
 */
export function useSubprofilePreferences() {
  const { preferences, updatePreferences, getPreference } = usePersona();
  return {
    preferences,
    updatePreferences,
    getPreference,
    // Convenience methods for common operations
    setExpandedSection: (sectionId: string, expanded: boolean) => {
      updatePreferences('expandedSections', {
        ...(preferences.expandedSections || {}),
        [sectionId]: expanded,
      });
    },
    isExpanded: (sectionId: string) => {
      return preferences.expandedSections?.[sectionId] ?? true; // default expanded
    },
    setScrollPosition: (position: number) => {
      updatePreferences('scrollPosition', position);
    },
    getScrollPosition: () => {
      return preferences.scrollPosition ?? 0;
    },
    setSelectedTab: (tab: string) => {
      updatePreferences('selectedTab', tab);
    },
    getSelectedTab: () => {
      return preferences.selectedTab;
    },
  };
}

/**
 * Shared explicit environment switch action:
 * persists the server subprofile preference and navigates to the canonical
 * environment URL only after server confirmation.
 */
export function useEnvironmentSwitch() {
  const { switchSubprofile, isLoading, error } = usePersona();
  const navigate = useNavigate();

  const switchEnvironment = useCallback(
    async (
      environment: SubprofileType,
      options?: { replace?: boolean; navigate?: boolean },
    ) => {
      await switchSubprofile(environment);
      if (options?.navigate !== false) {
        navigate(buildEnvironmentUrl(environment), {
          replace: options?.replace ?? false,
        });
      }
    },
    [navigate, switchSubprofile],
  );

  return {
    switchEnvironment,
    isSwitching: isLoading,
    error,
  };
}
