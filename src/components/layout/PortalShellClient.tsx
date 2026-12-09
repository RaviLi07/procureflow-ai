"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { apiFetch, isUnauthorizedError } from "@/lib/api-client";
import type { SessionUser } from "@/lib/contracts/api";
import { AppShell } from "@/components/layout/AppShell";

export function PortalShellClient({
  initialUser,
  children,
}: {
  initialUser: SessionUser;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [user, setUser] = React.useState<SessionUser>(initialUser);

  React.useEffect(() => {
    setUser(initialUser);
  }, [initialUser]);

  const refreshUser = React.useCallback(async () => {
    try {
      const payload = await apiFetch<SessionUser | { user: SessionUser }>("/api/v1/auth/me");
      const session = "user" in payload ? payload.user : payload;
      setUser(session);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        router.replace("/login");
      }
    }
  }, [router]);

  return (
    <AppShell user={user} refreshUser={refreshUser}>
      {children}
    </AppShell>
  );
}
