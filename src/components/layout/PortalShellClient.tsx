"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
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
  const pathname = usePathname();
  const [user, setUser] = React.useState<SessionUser>(initialUser);
  const lastSyncRef = React.useRef<number>(0);

  React.useEffect(() => {
    setUser(initialUser);
  }, [initialUser]);

  const syncSession = React.useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastSyncRef.current < 1500) {
        return;
      }
      lastSyncRef.current = now;
      try {
        const payload = await apiFetch<SessionUser | { user: SessionUser }>("/api/v1/auth/me");
        const session = "user" in payload ? payload.user : payload;
        setUser((prev) => {
          const changed =
            prev.userId !== session.userId ||
            prev.role !== session.role ||
            prev.tenantId !== session.tenantId ||
            prev.supplierId !== session.supplierId;
          if (changed) {
            queueMicrotask(() => router.refresh());
          }
          return session;
        });
      } catch (err) {
        if (isUnauthorizedError(err)) {
          router.replace("/login");
        }
      }
    },
    [router]
  );

  const refreshUser = React.useCallback(async () => {
    await syncSession(true);
  }, [syncSession]);

  // Re-sync cookie-backed identity across sibling tabs or route navigation
  React.useEffect(() => {
    void syncSession(false);
  }, [pathname, syncSession]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const handleFocus = () => {
      void syncSession(true);
    };
    const handleVisibility = () => {
      if (!document.hidden) {
        void syncSession(true);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === "pf_auth_event") {
        void syncSession(true);
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("storage", handleStorage);

    let channel: BroadcastChannel | null = null;
    if ("BroadcastChannel" in window) {
      channel = new BroadcastChannel("pf_auth");
      channel.onmessage = () => {
        void syncSession(true);
      };
    }

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("storage", handleStorage);
      channel?.close();
    };
  }, [syncSession]);

  return (
    <AppShell key={user.userId} user={user} refreshUser={refreshUser}>
      {children}
    </AppShell>
  );
}
