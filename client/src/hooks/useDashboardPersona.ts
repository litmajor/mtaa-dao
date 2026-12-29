import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';

export type DashboardPersona = 'okedi' | 'yuki' | 'amara';

export interface PersonaData {
  persona: DashboardPersona;
  accountAge: number; // days since account creation
  totalBalance: number; // in USD
  daoCount: number;
  daoRoles: string[]; // ['member', 'proposer', 'admin']
  featuresUnlocked: string[];
  transactionCount: number;
}

/**
 * Hook to detect which user persona (Okedi, Yuki, Amara) should be shown
 * Based on account age, balance, DAO role, and feature adoption
 */
export function useDashboardPersona() {
  const { user, isLoading, identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const effectiveUserId = isTransitionSettled ? (userId ?? user?.id ?? null) : null;

  const [persona, setPersona] = useState<DashboardPersona>('okedi');
  const [personaData, setPersonaData] = useState<PersonaData | null>(null);
  const [loading, setLoading] = useState(true);

  const latestIdentityRef = useRef({ effectiveUserId, identityGeneration, isTransitionSettled });
  latestIdentityRef.current = { effectiveUserId, identityGeneration, isTransitionSettled };

  useEffect(() => {
    if (isLoading || !isTransitionSettled || !effectiveUserId) {
      setPersona('okedi');
      setPersonaData(null);
      setLoading(isLoading || !isTransitionSettled);
      return;
    }

    const controller = new AbortController();
    const capturedUserId = effectiveUserId;
    const capturedGeneration = identityGeneration;

    const isStillCurrent = () => {
      const latest = latestIdentityRef.current;
      return (
        !controller.signal.aborted &&
        latest.isTransitionSettled &&
        latest.effectiveUserId === capturedUserId &&
        latest.identityGeneration === capturedGeneration
      );
    };

    const detectPersona = async () => {
      try {
        setLoading(true);
        // Fetch persona detection data
        const response = await fetch('/api/users/persona-data', {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`${response.status}: ${response.statusText}`);
        }
        const payload = await response.json();

        if (!isStillCurrent()) return;
        
        if (!payload || typeof payload !== 'object') {
          console.error('Invalid persona data response');
          setPersona('okedi');
          setLoading(false);
          return;
        }

        const data = payload as PersonaData;
        setPersonaData(data);

        // Logic to determine persona
        let detectedPersona: DashboardPersona = 'okedi';

        // Amara: Advanced user (power user)
        // - Account age > 60 days OR
        // - Total balance > $5000 OR
        // - Has trading/arbitrage features unlocked OR
        // - Is an elder/proposer in multiple DAOs
        if (
          data.accountAge > 60 ||
          data.totalBalance > 5000 ||
          data.featuresUnlocked.includes('trading.dex') ||
          (data.daoRoles.includes('elder') || data.daoRoles.includes('proposer')) && data.daoCount > 2
        ) {
          detectedPersona = 'amara';
        }
        // Yuki: Intermediate user (community builder)
        // - Account age > 14 days AND
        // - Has joined a DAO OR
        // - Created a proposal OR
        // - Total balance > $1,000
        else if (
          (data.accountAge > 14 && (data.daoCount > 0 || data.daoRoles.includes('proposer'))) ||
          data.totalBalance > 1000
        ) {
          detectedPersona = 'yuki';
        }
        // Okedi: Beginner (default)
        // - Account age <= 14 days OR
        // - No DAOs joined yet OR
        // - Very low balance
        else {
          detectedPersona = 'okedi';
        }

        setPersona(detectedPersona);
      } catch (error) {
        if (
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError') ||
          !isStillCurrent()
        ) {
          return;
        }
        console.error('Failed to detect persona:', error);
        setPersona('okedi');
      } finally {
        if (isStillCurrent()) {
          setLoading(false);
        }
      }
    };

    void detectPersona();

    return () => {
      controller.abort();
    };
  }, [effectiveUserId, identityGeneration, isLoading, isTransitionSettled]);

  return {
    persona,
    personaData,
    loading,
  };
}
