"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, FileCheck2, KeyRound, Mail, Moon, Sun } from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { useTheme } from "@/components/layout/ThemeProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { ErrorState, SuccessBanner } from "@/components/ui/states";

interface ResetRequestResponse {
  message?: string;
  resetToken?: string;
  token?: string;
}

export default function ResetPasswordPage() {
  const { theme, toggleTheme, mounted } = useTheme();

  const [mode, setMode] = React.useState<"request" | "confirm">("request");
  const [email, setEmail] = React.useState("");
  const [token, setToken] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get("token");
    if (urlToken) {
      setToken(urlToken);
      setMode("confirm");
    }
  }, []);

  async function handleRequestReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!email.trim()) {
      setError("Please enter your registered work email address.");
      return;
    }

    setLoading(true);
    try {
      let data: ResetRequestResponse;
      try {
        data = await apiFetch<ResetRequestResponse>("/api/v1/auth/reset-password", {
          method: "POST",
          json: { action: "request", email: email.trim().toLowerCase() },
        });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          data = await apiFetch<ResetRequestResponse>("/api/v1/auth/forgot-password", {
            method: "POST",
            json: { email: email.trim().toLowerCase() },
          });
        } else {
          throw err;
        }
      }

      const issuedToken = data?.resetToken ?? data?.token;
      if (issuedToken) {
        setToken(issuedToken);
        setMode("confirm");
        setSuccess(
          "Reset token generated. Enter your new password below to complete the reset."
        );
      } else {
        setSuccess(
          data?.message ??
            "If an account matches that email, password reset instructions have been issued."
        );
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError("Unable to request password reset. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!token.trim()) {
      setError("Reset token is required.");
      return;
    }
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await apiFetch("/api/v1/auth/reset-password", {
        method: "POST",
        json: {
          action: "confirm",
          token: token.trim(),
          newPassword,
          password: newPassword,
        },
      });
      setSuccess("Your password has been reset successfully. You may now sign in.");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError("Failed to reset password. Verify your token and try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-md justify-end pb-4">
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

      <div className="mx-auto max-w-md space-y-5">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--primary)] text-white shadow-sm">
            <FileCheck2 className="h-5 w-5" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
            Password Recovery
          </h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Reset access to your ProcureFlow AI enterprise account
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>
                {mode === "request" ? "Request Password Reset" : "Set New Password"}
              </CardTitle>
              <div className="flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode("request");
                  }}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mode === "request"
                      ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  Request
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode("confirm");
                  }}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mode === "confirm"
                      ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  Confirm
                </button>
              </div>
            </div>
            <CardDescription>
              {mode === "request"
                ? "Enter your account email to generate a secure reset token."
                : "Enter your reset token and choose a new password."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {error ? <ErrorState title="Reset error" message={error} /> : null}
            {success ? (
              <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />
            ) : null}

            {mode === "request" ? (
              <form onSubmit={handleRequestReset} className="space-y-4">
                <FormField label="Registered Work Email" htmlFor="reset-email" required>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-subtle)]"
                      aria-hidden="true"
                    />
                    <Input
                      id="reset-email"
                      type="email"
                      required
                      placeholder="name@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                </FormField>

                <Button type="submit" className="w-full" loading={loading}>
                  Request Reset Token
                </Button>
              </form>
            ) : (
              <form onSubmit={handleConfirmReset} className="space-y-4">
                <FormField label="Reset Token" htmlFor="reset-token" required>
                  <div className="relative">
                    <KeyRound
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-subtle)]"
                      aria-hidden="true"
                    />
                    <Input
                      id="reset-token"
                      required
                      placeholder="Paste your reset token"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      className="pl-9 font-mono text-xs"
                    />
                  </div>
                </FormField>

                <FormField
                  label="New Password"
                  htmlFor="reset-new-password"
                  required
                  hint="Minimum 8 characters"
                >
                  <Input
                    id="reset-new-password"
                    type="password"
                    required
                    minLength={8}
                    placeholder="••••••••"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </FormField>

                <FormField label="Confirm New Password" htmlFor="reset-confirm-password" required>
                  <Input
                    id="reset-confirm-password"
                    type="password"
                    required
                    minLength={8}
                    placeholder="••••••••"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </FormField>

                <Button type="submit" className="w-full" loading={loading}>
                  Update Password
                </Button>
              </form>
            )}

            <div className="border-t border-[var(--border)] pt-3 text-center">
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--primary)] hover:underline"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Sign In
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
