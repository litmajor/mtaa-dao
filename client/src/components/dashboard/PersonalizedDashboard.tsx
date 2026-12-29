import React, { useState, useEffect, useCallback, useRef } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { buildEnvironmentUrl, resolveEnvironmentRoute } from "@/utils/environmentRoutes";
import { WorkspaceHeader } from "@/components/layouts/WorkspaceHeader";
import OkediDashboard from "./OkediDashboard";
import { AmaraDashboard } from "./AmaraDashboard";
import { AmaraDashboardSkeleton } from "./AmaraDashboardSkeleton";
import { MtaaHome } from "./MtaaHome";

/**
 * PersonalizedDashboard / Environment Dispatcher
 *
 * Route precedence (Phase 5):
 * - `/dashboard` with no `environment` query renders Mtaa Home entry shell.
 * - `/dashboard?environment=okedi|amara` renders that explicit environment without mutating preference.
 * - `/dashboard?environment=yuki` redirects to `/trading`.
 * - Unknown `?environment=...` renders a deliberate invalid-environment state.
 */
export function PersonalizedDashboard() {
  const location = useLocation();
  const { identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;

  const resolved = resolveEnvironmentRoute(location.pathname, location.search);
  const activeEnvironment = resolved.kind === "environment" ? resolved.environment : null;

  const [dashboardData, setDashboardData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const latestIdentityRef = useRef({ userId, identityGeneration, isTransitionSettled });
  latestIdentityRef.current = { userId, identityGeneration, isTransitionSettled };

  const loadDashboardData = useCallback(async () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestIdRef.current += 1;
    const capturedRequestId = requestIdRef.current;

    if (!isTransitionSettled || !userId || activeEnvironment !== "amara") {
      setDashboardData(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const capturedUserId = userId;
    const capturedGeneration = identityGeneration;

    const isStillCurrent = () => {
      const latest = latestIdentityRef.current;
      return (
        !controller.signal.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration &&
        requestIdRef.current === capturedRequestId
      );
    };

    try {
      setLoading(true);
      const response = await fetch(`/api/dashboard/${activeEnvironment}`, {
        method: "GET",
        credentials: "include",
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = (await response.text()) || response.statusText;
        throw new Error(`${response.status}: ${text}`);
      }
      const payload = await response.json();
      if (!isStillCurrent()) return;
      setDashboardData(payload?.data ?? payload);
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === "AbortError") ||
        (error instanceof Error && error.name === "AbortError") ||
        !isStillCurrent()
      ) {
        return;
      }
      console.error("Failed to load dashboard data:", error);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isStillCurrent()) {
        setLoading(false);
      }
    }
  }, [activeEnvironment, identityGeneration, isTransitionSettled, userId]);

  useEffect(() => {
    setDashboardData(null);
    if (!isTransitionSettled || !userId || activeEnvironment !== "amara") {
      abortControllerRef.current?.abort();
      setLoading(false);
      return;
    }
    void loadDashboardData();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [activeEnvironment, identityGeneration, isTransitionSettled, loadDashboardData, userId]);

  if (resolved.kind === "invalid") {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-900 via-slate-800 to-slate-900 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-700 rounded-xl p-6 text-center space-y-4">
          <h1 className="text-2xl font-bold text-white">Unknown Environment</h1>
          <p className="text-sm text-slate-300">
            The requested environment <span className="font-mono text-amber-300">{resolved.rawEnvironment || "(empty)"}</span> is not supported.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Link to={buildEnvironmentUrl("home")}>
              <Button variant="default" size="sm">Return to Mtaa Home</Button>
            </Link>
            <Link to={buildEnvironmentUrl("okedi")}>
              <Button variant="outline" size="sm">Open Okedi</Button>
            </Link>
            <Link to={buildEnvironmentUrl("yuki")}>
              <Button variant="outline" size="sm">Open Yuki</Button>
            </Link>
            <Link to={buildEnvironmentUrl("amara")}>
              <Button variant="outline" size="sm">Open Amara</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (resolved.kind === "home") {
    return <MtaaHome />;
  }

  if (resolved.environment === "yuki") {
    return <Navigate to={buildEnvironmentUrl("yuki")} replace />;
  }

  const currentPersona = resolved.environment;

  if (currentPersona === "amara" && loading) {
    return (
      <div data-environment="amara" className="min-h-screen bg-background text-foreground">
        <main className="mx-auto max-w-7xl space-y-4 px-4 py-4 sm:px-6 lg:px-8">
          <WorkspaceHeader
            environment="amara"
            title="Amara Portfolio Intelligence"
            description="Observed portfolio analytics and clearly separated forecasts."
          />
          <AmaraDashboardSkeleton />
        </main>
      </div>
    );
  }

  return (
    <div
      data-environment={currentPersona}
      className="min-h-screen bg-background text-foreground"
    >
      <main
        key={currentPersona}
        className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:px-8 animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out"
      >
        {currentPersona === "okedi" && <OkediDashboard />}
        {currentPersona === "amara" && <AmaraDashboard data={dashboardData ?? {}} />}
      </main>
    </div>
  );
}

export default PersonalizedDashboard;
