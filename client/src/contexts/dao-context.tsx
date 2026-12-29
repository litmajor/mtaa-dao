import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { authClient } from '@/utils/authClient';
import AuthContext from '@/contexts/auth-context';

export type DaoRole = 'member' | 'proposer' | 'admin' | 'elder';

export interface DaoSummary {
  id: string;
  name: string;
  description?: string;
  imageUrl?: string;
  avatar?: string;
  role: DaoRole;
  memberCount?: number;
  treasuryUSD?: number;
  treasuryBalance?: number;
  isJoined?: boolean;
  isPrimary?: boolean;
  joinedAt?: string;
  createdAt?: string;
  recentActivity?: string;
  gradient?: string;
  type?: string;
}

export type DaoMembershipState =
  | { status: 'loading' }
  | { status: 'ready'; daos: DaoSummary[] }
  | { status: 'stale'; daos: DaoSummary[]; error: string | null }
  | { status: 'error'; error: string };

export type DaoSelectionState =
  | { status: 'none' }
  | { status: 'loading'; daoId: string }
  | { status: 'authorized'; daoId: string }
  | { status: 'invalid'; daoId: string; reason: string };

interface DaoContextValue {
  daos: DaoSummary[];
  selectedDaoId: string | null;
  selectedDao: DaoSummary | null;
  isLoading: boolean;
  error: string | null;
  membershipState: DaoMembershipState;
  selectionState: DaoSelectionState;
  refreshDaos: () => Promise<void>;
  selectDao: (daoId: string) => void;
  clearSelectedDao: () => void;
}

const DaoContext = createContext<DaoContextValue | undefined>(undefined);

const STORAGE_KEY_PREFIX = 'mtaa_dao_selected_dao_id:v1:';

export function getDaoStorageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

type DaoApiValue = Record<string, unknown> | null | undefined;

function normalizeDao(dao: DaoApiValue): DaoSummary {
  const id = String(dao?.id ?? dao?.daoId ?? '');
  const rawMemberCount = dao?.memberCount ?? dao?.membersCount;
  const memberCount =
    typeof rawMemberCount === 'number' && Number.isFinite(rawMemberCount)
      ? rawMemberCount
      : typeof rawMemberCount === 'string' &&
          rawMemberCount.trim() !== '' &&
          Number.isFinite(Number(rawMemberCount))
        ? Number(rawMemberCount)
        : undefined;

  return {
    id,
    name: String(dao?.name ?? 'Untitled DAO'),
    description: typeof dao?.description === 'string' ? dao.description : '',
    imageUrl: typeof dao?.imageUrl === 'string' ? dao.imageUrl : typeof dao?.avatar === 'string' ? dao.avatar : undefined,
    avatar: typeof dao?.avatar === 'string' ? dao.avatar : typeof dao?.imageUrl === 'string' ? dao.imageUrl : undefined,
    role: (String(dao?.userRole ?? dao?.role ?? 'member') as DaoRole),
    memberCount,
    treasuryUSD: Number(dao?.treasuryUSD ?? dao?.treasuryBalance ?? dao?.treasury ?? 0),
    treasuryBalance: Number(dao?.treasuryBalance ?? dao?.treasuryUSD ?? dao?.treasury ?? 0),
    isJoined: Boolean(dao?.isJoined ?? true),
    isPrimary: Boolean(dao?.isPrimary ?? false),
    joinedAt: typeof dao?.joinedAt === 'string' ? dao.joinedAt : undefined,
    createdAt: typeof dao?.createdAt === 'string' ? dao.createdAt : undefined,
    recentActivity: typeof dao?.recentActivity === 'string' ? dao.recentActivity : undefined,
    gradient: typeof dao?.gradient === 'string' ? dao.gradient : undefined,
    type: typeof dao?.type === 'string' ? dao.type : undefined,
  };
}

function extractDaoList(response: unknown): DaoApiValue[] {
  if (Array.isArray(response)) {
    return response;
  }
  if (response && typeof response === 'object' && Array.isArray((response as { daos?: unknown }).daos)) {
    return (response as { daos: DaoApiValue[] }).daos;
  }
  throw new Error('Unexpected DAO membership response');
}

export function DaoProvider({
  children,
  userId,
  initialDaoId: _initialDaoId,
}: {
  children: React.ReactNode;
  userId?: string;
  initialDaoId?: string | null;
}) {
  const authContext = useContext(AuthContext);
  const identityTransition = authContext
    ? authContext.identityTransition
    : {
        userId: userId ?? null,
        identityGeneration: 0,
        isTransitionSettled: Boolean(userId),
      };
  const effectiveUserId = identityTransition.isTransitionSettled
    ? identityTransition.userId ?? userId ?? null
    : null;
  const identityGeneration = identityTransition.identityGeneration;
  const isTransitionSettled = identityTransition.isTransitionSettled;

  const [membershipState, setMembershipState] = useState<DaoMembershipState>(() =>
    effectiveUserId ? { status: 'loading' } : { status: 'ready', daos: [] }
  );
  const [selectionState, setSelectionState] = useState<DaoSelectionState>({ status: 'none' });
  const pendingCandidateDaoIdRef = useRef<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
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

  const persistSelectedDao = useCallback((targetUserId: string | null, daoId: string | null) => {
    if (typeof window === 'undefined' || !targetUserId) return;

    const storageKey = getDaoStorageKey(targetUserId);
    if (daoId) {
      localStorage.setItem(storageKey, daoId);
    } else {
      localStorage.removeItem(storageKey);
    }
  }, []);

  const isCurrentIdentityAndRequest = useCallback(
    (capturedUserId: string, capturedGeneration: number, capturedRequestId: number, signal?: AbortSignal) => {
      const latest = latestIdentityRef.current;
      return (
        !signal?.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration &&
        requestIdRef.current === capturedRequestId
      );
    },
    []
  );

  const refreshDaos = useCallback(async () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestIdRef.current += 1;
    const capturedRequestId = requestIdRef.current;

    if (!isTransitionSettled || !effectiveUserId) {
      pendingCandidateDaoIdRef.current = null;
      setMembershipState(isTransitionSettled ? { status: 'ready', daos: [] } : { status: 'loading' });
      setSelectionState({ status: 'none' });
      return;
    }

    const capturedUserId = effectiveUserId;
    const capturedGeneration = identityGeneration;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const storageKey = getDaoStorageKey(capturedUserId);
    const savedDaoId = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;
    const candidateDaoId = pendingCandidateDaoIdRef.current ?? savedDaoId ?? null;

    setMembershipState((current) => {
      if (current.status === 'ready') {
        return { status: 'stale', daos: current.daos, error: null };
      }
      if (current.status === 'stale') {
        return { ...current, error: null };
      }
      return { status: 'loading' };
    });
    setSelectionState((current) => {
      if (current.status === 'authorized') return current;
      return candidateDaoId ? { status: 'loading', daoId: candidateDaoId } : { status: 'none' };
    });

    try {
      const response = await authClient.get<{ daos?: any[] } | any[]>('/api/users/my-daos', {
        signal: controller.signal,
      });

      if (!isCurrentIdentityAndRequest(capturedUserId, capturedGeneration, capturedRequestId, controller.signal)) {
        return;
      }

      const list = extractDaoList(response);
      const normalized = list
        .map((entry: DaoApiValue) => normalizeDao(entry))
        .filter((dao: DaoSummary) => Boolean(dao.id));

      setMembershipState({ status: 'ready', daos: normalized });

      const activeCandidate = pendingCandidateDaoIdRef.current ?? savedDaoId ?? null;
      pendingCandidateDaoIdRef.current = null;

      if (!activeCandidate) {
        setSelectionState({ status: 'none' });
        return;
      }

      if (normalized.some((dao) => dao.id === activeCandidate)) {
        setSelectionState({ status: 'authorized', daoId: activeCandidate });
        persistSelectedDao(capturedUserId, activeCandidate);
      } else {
        persistSelectedDao(capturedUserId, null);
        setSelectionState({
          status: 'invalid',
          daoId: activeCandidate,
          reason: 'Selected DAO is unavailable or membership was revoked',
        });
      }
    } catch (err) {
      if (
        isAbortError(err) ||
        !isCurrentIdentityAndRequest(capturedUserId, capturedGeneration, capturedRequestId, controller.signal)
      ) {
        return;
      }
      console.error('Failed to load your groups:', err);
      const message = err instanceof Error ? err.message : 'Failed to load your groups';
      setMembershipState((current) => {
        if (current.status === 'ready') {
          return { status: 'stale', daos: current.daos, error: message };
        }
        if (current.status === 'stale') {
          return { ...current, error: message };
        }
        return { status: 'error', error: message };
      });
      setSelectionState((current) => {
        if (current.status === 'authorized') return current;
        const failedCandidate = pendingCandidateDaoIdRef.current ?? savedDaoId ?? null;
        return failedCandidate
          ? { status: 'invalid', daoId: failedCandidate, reason: message }
          : { status: 'none' };
      });
      pendingCandidateDaoIdRef.current = null;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }, [effectiveUserId, identityGeneration, isCurrentIdentityAndRequest, isTransitionSettled, persistSelectedDao]);

  useEffect(() => {
    pendingCandidateDaoIdRef.current = null;
    setMembershipState(isTransitionSettled && !effectiveUserId ? { status: 'ready', daos: [] } : { status: 'loading' });
    setSelectionState({ status: 'none' });
    void refreshDaos();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [effectiveUserId, isTransitionSettled, refreshDaos]);

  const daos = useMemo(
    () =>
      membershipState.status === 'ready' || membershipState.status === 'stale'
        ? membershipState.daos
        : [],
    [membershipState]
  );

  const selectedDaoId = useMemo(
    () => (selectionState.status === 'authorized' ? selectionState.daoId : null),
    [selectionState]
  );

  const isLoading = membershipState.status === 'loading';
  const error =
    membershipState.status === 'error'
      ? membershipState.error
      : membershipState.status === 'stale'
        ? membershipState.error
        : null;

  useEffect(() => {
    if (!isTransitionSettled || !effectiveUserId) return;
    const expectedKey = getDaoStorageKey(effectiveUserId);

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== expectedKey) return;
      const nextValue = event.newValue || null;
      if (!nextValue) {
        pendingCandidateDaoIdRef.current = null;
        setSelectionState({ status: 'none' });
        return;
      }
      if (membershipState.status !== 'ready') {
        pendingCandidateDaoIdRef.current = nextValue;
        setSelectionState({ status: 'loading', daoId: nextValue });
        return;
      }
      if (membershipState.daos.some((dao) => dao.id === nextValue)) {
        setSelectionState({ status: 'authorized', daoId: nextValue });
      } else {
        setSelectionState({
          status: 'invalid',
          daoId: nextValue,
          reason: 'Selected DAO is unavailable or membership was revoked',
        });
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [effectiveUserId, isTransitionSettled, membershipState]);

  const selectedDao = useMemo(() => {
    if (!selectedDaoId) return null;
    return daos.find((dao) => dao.id === selectedDaoId) || null;
  }, [daos, selectedDaoId]);

  const selectDao = useCallback((daoId: string) => {
    if (!isTransitionSettled || !effectiveUserId) return;
    const trimmed = daoId.trim();
    if (!trimmed) {
      pendingCandidateDaoIdRef.current = null;
      setSelectionState({ status: 'none' });
      persistSelectedDao(effectiveUserId, null);
      return;
    }

    if (membershipState.status === 'loading') {
      pendingCandidateDaoIdRef.current = trimmed;
      setSelectionState({ status: 'loading', daoId: trimmed });
      return;
    }

    if (membershipState.status === 'error') {
      setSelectionState({ status: 'invalid', daoId: trimmed, reason: membershipState.error });
      return;
    }

    if (membershipState.daos.some((dao) => dao.id === trimmed)) {
      pendingCandidateDaoIdRef.current = null;
      setSelectionState({ status: 'authorized', daoId: trimmed });
      persistSelectedDao(effectiveUserId, trimmed);
    } else {
      pendingCandidateDaoIdRef.current = null;
      persistSelectedDao(effectiveUserId, null);
      setSelectionState({
        status: 'invalid',
        daoId: trimmed,
        reason: 'You are not an active member of this DAO',
      });
    }
  }, [effectiveUserId, isTransitionSettled, membershipState, persistSelectedDao]);

  const clearSelectedDao = useCallback(() => {
    pendingCandidateDaoIdRef.current = null;
    setSelectionState({ status: 'none' });
    persistSelectedDao(effectiveUserId, null);
  }, [effectiveUserId, persistSelectedDao]);

  const value = useMemo<DaoContextValue>(() => ({
    daos,
    selectedDaoId,
    selectedDao,
    isLoading,
    error,
    membershipState,
    selectionState,
    refreshDaos,
    selectDao,
    clearSelectedDao,
  }), [daos, error, isLoading, membershipState, refreshDaos, clearSelectedDao, selectDao, selectedDao, selectedDaoId, selectionState]);

  return <DaoContext.Provider value={value}>{children}</DaoContext.Provider>;
}

export function useDaoContext() {
  const context = useContext(DaoContext);
  if (!context) {
    throw new Error('useDaoContext must be used within a DaoProvider');
  }
  return context;
}

export default DaoContext;
