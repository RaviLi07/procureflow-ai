"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiClientError, isUnauthorizedError } from "@/lib/api-client";
import type { SessionUser } from "@/lib/contracts/api";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [user, setUser] = React.useState<SessionUser | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadSession = React.useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const payload = await apiFetch<SessionUser | { user: SessionUser }>("/api/v1/auth/me");
      const session = "user" in payload ? payload.user : payload;
      setUser(session);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        router.replace("/login");
        return;
      }
      if (!silent) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Unable to verify your active session."
        );
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [router]);

  const refreshUser = React.useCallback(async () => {
    await loadSession(true);
  }, [loadSession]);

  React.useEffect(() => {
    void loadSession(false);
  }, [loadSession]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)]">
        <LoadingState message="Loading enterprise workspace..." />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4">
        <div className="w-full max-w-lg">
          <ErrorState
            title="Session verification failed"
            message={error}
            onRetry={() => void loadSession()}
            action={
              <Link href="/login">
                <Button variant="primary" size="sm">
                  Go to Sign In
                </Button>
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <AppShell user={user} refreshUser={refreshUser}>
      {children}
    </AppShell>
  );
}
