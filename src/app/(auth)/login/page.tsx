"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  FileCheck2,
  KeyRound,
  Lock,
  Mail,
  Moon,
  Sun,
  UserCheck,
} from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import type { SessionUser } from "@/lib/contracts/api";
import type { RoleKey } from "@/lib/contracts/enums";
import { useTheme } from "@/components/layout/ThemeProvider";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { ErrorState } from "@/components/ui/states";

interface DemoAccount {
  email: string;
  label: string;
  role: RoleKey;
  tenant: "Platform" | "AlphaCorp" | "BetaIndustries";
}

const DEMO_PASSWORD = "ProcureFlow@2026!";

const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    email: "superadmin@procureflow.ai",
    label: "Platform Super Admin",
    role: "SUPER_ADMIN",
    tenant: "Platform",
  },
  {
    email: "admin@alphacorp.demo",
    label: "Aarav Mehta",
    role: "COMPANY_ADMIN",
    tenant: "AlphaCorp",
  },
  {
    email: "procurement@alphacorp.demo",
    label: "Priya Sharma",
    role: "PROCUREMENT_MANAGER",
    tenant: "AlphaCorp",
  },
  {
    email: "buyer@alphacorp.demo",
    label: "Rohan Verma",
    role: "PURCHASE_EXECUTIVE",
    tenant: "AlphaCorp",
  },
  {
    email: "deptmgr@alphacorp.demo",
    label: "Neha Kapoor (Ops)",
    role: "DEPARTMENT_MANAGER",
    tenant: "AlphaCorp",
  },
  {
    email: "warehouse@alphacorp.demo",
    label: "Vikram Nair",
    role: "WAREHOUSE_MANAGER",
    tenant: "AlphaCorp",
  },
  {
    email: "finance@alphacorp.demo",
    label: "Ananya Iyer",
    role: "FINANCE_EXECUTIVE",
    tenant: "AlphaCorp",
  },
  {
    email: "management@alphacorp.demo",
    label: "Sanjay Kulkarni (VP Ops)",
    role: "MANAGEMENT",
    tenant: "AlphaCorp",
  },
  {
    email: "supplier1@alphacorp.demo",
    label: "Apex Metals Portal",
    role: "SUPPLIER",
    tenant: "AlphaCorp",
  },
  {
    email: "supplier2@alphacorp.demo",
    label: "Zenith Supplies Portal",
    role: "SUPPLIER",
    tenant: "AlphaCorp",
  },
  {
    email: "admin@betaindustries.demo",
    label: "Karthik Rao",
    role: "COMPANY_ADMIN",
    tenant: "BetaIndustries",
  },
  {
    email: "buyer@betaindustries.demo",
    label: "Divya Menon",
    role: "PURCHASE_EXECUTIVE",
    tenant: "BetaIndustries",
  },
  {
    email: "supplier@betaindustries.demo",
    label: "Southern Packagers Portal",
    role: "SUPPLIER",
    tenant: "BetaIndustries",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const { theme, toggleTheme, mounted } = useTheme();

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [quickLoginEmail, setQuickLoginEmail] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [demoOpen, setDemoOpen] = React.useState(false);

  async function executeLogin(targetEmail: string, targetPassword: string) {
    setError(null);
    setLoading(true);
    try {
      const payload = await apiFetch<SessionUser | { user: SessionUser }>("/api/v1/auth/login", {
        method: "POST",
        json: {
          email: targetEmail.trim(),
          password: targetPassword,
        },
      });
      const user = "user" in payload ? payload.user : payload;
      if (typeof window !== "undefined") {
        try {
          if ("BroadcastChannel" in window) {
            const channel = new BroadcastChannel("pf_auth");
            channel.postMessage({ type: "SESSION_CHANGED", userId: user?.userId ?? null });
            channel.close();
          }
          window.localStorage.setItem("pf_auth_event", `${Date.now()}:${user?.userId ?? ""}`);
        } catch {
          // Ignore storage/channel errors
        }
      }
      if (user?.isSuperAdmin) {
        router.replace("/platform");
      } else {
        router.replace("/dashboard");
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError("Unable to sign in. Please verify your credentials and try again.");
      }
    } finally {
      setLoading(false);
      setQuickLoginEmail(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError("Please enter both your work email and password.");
      return;
    }
    await executeLogin(email, password);
  }

  async function handleDemoLogin(account: DemoAccount) {
    setEmail(account.email);
    setPassword(DEMO_PASSWORD);
    setQuickLoginEmail(account.email);
    await executeLogin(account.email, DEMO_PASSWORD);
  }

  const groupedDemoAccounts = React.useMemo(() => {
    return (["Platform", "AlphaCorp", "BetaIndustries"] as const).map((tenant) => ({
      tenant,
      accounts: DEMO_ACCOUNTS.filter((acc) => acc.tenant === tenant),
    }));
  }, []);

  return (
    <div className="min-h-screen bg-[var(--bg)] px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-5xl justify-end pb-4">
        <Button
          variant="outline"
          size="sm"
          onClick={toggleTheme}
          aria-label={mounted && theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          leftIcon={
            mounted && theme === "dark" ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4" />
            )
          }
        >
          {mounted && theme === "dark" ? "Light Mode" : "Dark Mode"}
        </Button>
      </div>

      <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-12 lg:items-start">
        {/* Left Branding & Sign-In Card */}
        <div className="lg:col-span-6 lg:col-start-4 space-y-5">
          <div className="flex flex-col items-center text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--primary)] text-white shadow-sm">
              <FileCheck2 className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
              ProcureFlow AI
            </h1>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              Enterprise Procurement, Inventory &amp; 3-Way Match Platform
            </p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Sign in to your workspace</CardTitle>
              <CardDescription>
                Authenticate with your organization credentials to access your tenant portal.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                {error ? (
                  <ErrorState title="Authentication failed" message={error} />
                ) : null}

                <FormField label="Work Email" htmlFor="login-email" required>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-subtle)]"
                      aria-hidden="true"
                    />
                    <Input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      required
                      placeholder="name@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                </FormField>

                <FormField label="Password" htmlFor="login-password" required>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-subtle)]"
                      aria-hidden="true"
                    />
                    <Input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                </FormField>

                <div className="flex items-center justify-between text-xs">
                  <Link
                    href="/reset-password"
                    className="font-medium text-[var(--primary)] hover:underline"
                  >
                    Forgot password?
                  </Link>
                  <Link
                    href="/register"
                    className="font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
                  >
                    Register new organization
                  </Link>
                </div>

                <Button type="submit" className="w-full" size="lg" loading={loading && !quickLoginEmail}>
                  Sign In
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Collapsible Demo Quick-Login Panel */}
          <Card>
            <button
              type="button"
              onClick={() => setDemoOpen((prev) => !prev)}
              aria-expanded={demoOpen}
              className="flex w-full items-center justify-between px-5 py-3.5 text-left transition-colors hover:bg-[var(--surface-muted)]/50"
            >
              <div className="flex items-center gap-2.5">
                <KeyRound className="h-4 w-4 text-[var(--primary)]" />
                <div>
                  <p className="text-sm font-semibold text-[var(--text)]">
                    Demo Quick-Login
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    One-click sign-in for seeded AlphaCorp &amp; BetaIndustries roles
                  </p>
                </div>
              </div>
              {demoOpen ? (
                <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              )}
            </button>

            {demoOpen ? (
              <CardContent className="border-t border-[var(--border)] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs">
                  <span className="text-[var(--text-muted)]">Shared demo password:</span>
                  <code className="font-mono font-semibold text-[var(--text)]">
                    {DEMO_PASSWORD}
                  </code>
                </div>

                <div className="space-y-4">
                  {groupedDemoAccounts.map((group) => (
                    <div key={group.tenant} className="space-y-2">
                      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                        {group.tenant}
                      </h3>
                      <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                        {group.accounts.map((acc) => {
                          const isPending = loading && quickLoginEmail === acc.email;
                          return (
                            <div
                              key={acc.email}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-[var(--text)] truncate">
                                    {acc.label}
                                  </span>
                                  <StatusBadge role={acc.role} />
                                </div>
                                <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                  {acc.email}
                                </p>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                loading={isPending}
                                disabled={loading && !isPending}
                                onClick={() => handleDemoLogin(acc)}
                                leftIcon={<UserCheck className="h-3.5 w-3.5" />}
                              >
                                Sign In
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}
