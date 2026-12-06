"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, FileCheck2, Moon, Sun } from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import type { SessionUser } from "@/lib/contracts/api";
import { useTheme } from "@/components/layout/ThemeProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ErrorState } from "@/components/ui/states";

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

const CURRENCY_OPTIONS = [
  { label: "INR — Indian Rupee", value: "INR" },
  { label: "USD — US Dollar", value: "USD" },
  { label: "EUR — Euro", value: "EUR" },
  { label: "GBP — British Pound", value: "GBP" },
  { label: "AED — UAE Dirham", value: "AED" },
];

const FISCAL_MONTH_OPTIONS = [
  { label: "January (Calendar Year)", value: "1" },
  { label: "April (India / UK FY)", value: "4" },
  { label: "July", value: "7" },
  { label: "October", value: "10" },
];

export default function RegisterPage() {
  const router = useRouter();
  const { theme, toggleTheme, mounted } = useTheme();

  const [companyName, setCompanyName] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [slugEdited, setSlugEdited] = React.useState(false);
  const [gstin, setGstin] = React.useState("");
  const [pan, setPan] = React.useState("");
  const [currency, setCurrency] = React.useState("INR");
  const [fiscalYearStartMonth, setFiscalYearStartMonth] = React.useState("4");

  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  function handleCompanyNameChange(value: string) {
    setCompanyName(value);
    if (!slugEdited) {
      setSlug(toSlug(value));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!companyName.trim() || !slug.trim()) {
      setError("Company name and workspace slug are required.");
      return;
    }
    if (!fullName.trim() || !email.trim()) {
      setError("Administrator name and email are required.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await apiFetch<SessionUser>("/api/v1/auth/register", {
        method: "POST",
        json: {
          tenantName: companyName.trim(),
          companyName: companyName.trim(),
          slug: slug.trim().toLowerCase(),
          tenantSlug: slug.trim().toLowerCase(),
          ...(gstin.trim() ? { gstin: gstin.trim().toUpperCase() } : {}),
          ...(pan.trim() ? { pan: pan.trim().toUpperCase() } : {}),
          currency,
          fiscalYearStartMonth: Number(fiscalYearStartMonth),
          fullName: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
        },
      });
      router.replace("/dashboard");
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError("Failed to register organization. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-xl justify-end pb-4">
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

      <div className="mx-auto max-w-xl space-y-5">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--primary)] text-white shadow-sm">
            <FileCheck2 className="h-5 w-5" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
            Create Enterprise Workspace
          </h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Provision an isolated tenant and Company Admin account on ProcureFlow AI
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-[var(--primary)]" />
              <CardTitle>Organization &amp; Admin Registration</CardTitle>
            </div>
            <CardDescription>
              All tenants receive isolated data storage, RBAC policies, and audit trails.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-5">
              {error ? <ErrorState title="Registration failed" message={error} /> : null}

              <div className="space-y-4">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                  Organization Details
                </h2>

                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    label="Company Name"
                    htmlFor="reg-company"
                    required
                    className="sm:col-span-2"
                  >
                    <Input
                      id="reg-company"
                      required
                      placeholder="Acme Manufacturing Pvt Ltd"
                      value={companyName}
                      onChange={(e) => handleCompanyNameChange(e.target.value)}
                    />
                  </FormField>

                  <FormField
                    label="Workspace Slug"
                    htmlFor="reg-slug"
                    required
                    hint="Lowercase alphanumeric identifier"
                  >
                    <Input
                      id="reg-slug"
                      required
                      placeholder="acme-mfg"
                      value={slug}
                      onChange={(e) => {
                        setSlugEdited(true);
                        setSlug(toSlug(e.target.value));
                      }}
                    />
                  </FormField>

                  <FormField label="Base Currency" htmlFor="reg-currency" required>
                    <Select
                      id="reg-currency"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      options={CURRENCY_OPTIONS}
                    />
                  </FormField>

                  <FormField label="GSTIN (Optional)" htmlFor="reg-gstin">
                    <Input
                      id="reg-gstin"
                      placeholder="27AABCA1234F1Z5"
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value)}
                    />
                  </FormField>

                  <FormField label="PAN (Optional)" htmlFor="reg-pan">
                    <Input
                      id="reg-pan"
                      placeholder="AABCA1234F"
                      value={pan}
                      onChange={(e) => setPan(e.target.value)}
                    />
                  </FormField>

                  <FormField
                    label="Fiscal Year Start"
                    htmlFor="reg-fy"
                    className="sm:col-span-2"
                  >
                    <Select
                      id="reg-fy"
                      value={fiscalYearStartMonth}
                      onChange={(e) => setFiscalYearStartMonth(e.target.value)}
                      options={FISCAL_MONTH_OPTIONS}
                    />
                  </FormField>
                </div>
              </div>

              <div className="border-t border-[var(--border)] pt-4 space-y-4">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                  Company Administrator Account
                </h2>

                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Full Name" htmlFor="reg-name" required>
                    <Input
                      id="reg-name"
                      required
                      placeholder="Aarav Mehta"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                    />
                  </FormField>

                  <FormField label="Work Email" htmlFor="reg-email" required>
                    <Input
                      id="reg-email"
                      type="email"
                      autoComplete="email"
                      required
                      placeholder="admin@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </FormField>

                  <FormField
                    label="Password"
                    htmlFor="reg-password"
                    required
                    hint="Minimum 8 characters"
                  >
                    <Input
                      id="reg-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </FormField>

                  <FormField label="Confirm Password" htmlFor="reg-confirm" required>
                    <Input
                      id="reg-confirm"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      placeholder="••••••••"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                  </FormField>
                </div>
              </div>

              <Button type="submit" className="w-full" size="lg" loading={loading}>
                Create Tenant &amp; Sign In
              </Button>

              <p className="text-center text-xs text-[var(--text-muted)]">
                Already have an account?{" "}
                <Link href="/login" className="font-medium text-[var(--primary)] hover:underline">
                  Sign in here
                </Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
