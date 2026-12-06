"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import type { SessionUser } from "@/lib/contracts/api";

export default function RootPage() {
  const router = useRouter();

  useEffect(() => {
    let active = true;

    apiFetch<SessionUser | { user: SessionUser }>("/api/v1/auth/me")
      .then((payload) => {
        if (!active) return;
        const user = "user" in payload ? payload.user : payload;
        if (user?.isSuperAdmin) {
          router.replace("/platform");
        } else {
          router.replace("/dashboard");
        }
      })
      .catch(() => {
        if (!active) return;
        router.replace("/login");
      });

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg)] px-4">
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--primary)] text-white shadow-sm">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text)]">
            ProcureFlow AI
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Verifying your enterprise workspace session...
          </p>
        </div>
        <Loader2 className="h-5 w-5 animate-spin text-[var(--primary)]" />
      </div>
    </main>
  );
}
