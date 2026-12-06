"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bell,
  Bot,
  CheckCheck,
  Lock,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  User as UserIcon,
} from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { getRoleLabel, hasPermission, type PermissionKey } from "@/lib/contracts/rbac";
import { formatCurrency, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";

interface CopilotMetric {
  label: string;
  value: string;
  sublabel?: string;
  tone?: "default" | "success" | "warning" | "danger" | "info";
}

interface CopilotColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  format?: "text" | "currency" | "number" | "percent" | "status" | "date";
}

type CopilotRow = Record<string, string | number | boolean | null>;

interface CopilotQueryResult {
  blocked: boolean;
  reason: "SECURITY_POLICY_VIOLATION" | null;
  canExecuteActions: false;
  intent: string;
  title: string;
  answer: string;
  currency: string;
  departmentScoped: boolean;
  restrictedDomains: PermissionKey[];
  metrics: CopilotMetric[];
  columns: CopilotColumn[];
  rows: CopilotRow[];
  suggestedFollowUps: string[];
  generatedAt: string;
}

interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  query?: string;
  result?: CopilotQueryResult;
  error?: string;
  timestamp: string;
}

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  type: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
}

interface NotificationsPayload {
  items: NotificationItem[];
  unreadCount: number;
}

interface QuickPromptChip {
  label: string;
  prompt: string;
  category: string;
}

const CURATED_PROMPTS: QuickPromptChip[] = [
  {
    label: "Top 5 Suppliers",
    prompt: "Show my top five suppliers by purchase value.",
    category: "Spend",
  },
  {
    label: "Lowest Landed Cost",
    prompt: "Which supplier offered the lowest landed cost?",
    category: "Sourcing",
  },
  {
    label: "Pending Approvals",
    prompt: "Show pending purchase approvals.",
    category: "Governance",
  },
  {
    label: "Below Reorder Level",
    prompt: "Which products are below reorder level?",
    category: "Inventory",
  },
  {
    label: "3-Month Expenses",
    prompt: "Compare the last three months of procurement expenses.",
    category: "Analytics",
  },
  {
    label: "Pricing & Invoice Discrepancies",
    prompt: "Identify unusual pricing or invoice discrepancies",
    category: "Audit",
  },
  {
    label: "Supplier Performance",
    prompt: "Summarize supplier performance",
    category: "Vendors",
  },
];

const METRIC_TONE_CLASSES: Record<NonNullable<CopilotMetric["tone"]>, string> = {
  default: "border-[var(--border)] bg-[var(--surface-muted)]/40",
  info: "border-sky-200 bg-sky-50/70 dark:border-sky-900/60 dark:bg-sky-950/30",
  success: "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30",
  warning: "border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/30",
  danger: "border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30",
};

function renderCellValue(
  column: CopilotColumn,
  rawValue: string | number | boolean | null | undefined,
  currency: string
): React.ReactNode {
  if (rawValue === null || rawValue === undefined || rawValue === "") {
    return <span className="text-[var(--text-subtle)]">—</span>;
  }

  if (column.format === "status") {
    return <StatusBadge status={String(rawValue)} />;
  }

  if (column.format === "currency") {
    return <span className="font-medium tabular-nums">{formatCurrency(String(rawValue), currency)}</span>;
  }

  if (column.format === "number") {
    return <span className="tabular-nums">{String(rawValue)}</span>;
  }

  return <span>{String(rawValue)}</span>;
}

export default function CopilotPage() {
  const { user } = useSession();
  const canQueryCopilot = hasPermission(user.role, "copilot:query");

  const [input, setInput] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [requestError, setRequestError] = React.useState<string | null>(null);
  const [blockedAlert, setBlockedAlert] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<ConversationMessage[]>([]);

  const [notifModalOpen, setNotifModalOpen] = React.useState(false);
  const [notifications, setNotifications] = React.useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [notifLoading, setNotifLoading] = React.useState(false);
  const [notifError, setNotifError] = React.useState<string | null>(null);

  const threadEndRef = React.useRef<HTMLDivElement | null>(null);

  const loadNotifications = React.useCallback(async () => {
    setNotifLoading(true);
    setNotifError(null);
    try {
      const data = await apiFetch<NotificationsPayload>("/api/v1/notifications?limit=25");
      setNotifications(data.items ?? []);
      setUnreadCount(data.unreadCount ?? 0);
    } catch (err) {
      setNotifError(
        err instanceof ApiClientError ? err.message : "Unable to load notifications."
      );
    } finally {
      setNotifLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (canQueryCopilot) {
      void loadNotifications();
    }
  }, [canQueryCopilot, loadNotifications]);

  React.useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, submitting]);

  async function handleMarkRead(ids?: string[], markAllRead = false) {
    try {
      const data = await apiFetch<{ updatedCount: number; unreadCount: number }>(
        "/api/v1/notifications",
        {
          method: "PATCH",
          json: markAllRead ? { markAllRead: true } : { ids },
        }
      );
      setUnreadCount(data.unreadCount);
      setNotifications((prev) =>
        prev.map((n) =>
          markAllRead || (ids && ids.includes(n.id)) ? { ...n, isRead: true } : n
        )
      );
    } catch (err) {
      setNotifError(
        err instanceof ApiClientError ? err.message : "Failed to update notifications."
      );
    }
  }

  async function submitPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed || submitting) return;

    setRequestError(null);
    setBlockedAlert(null);
    setInput("");

    const userMsg: ConversationMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: "user",
      query: trimmed,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setSubmitting(true);

    try {
      const result = await apiFetch<CopilotQueryResult>("/api/v1/copilot/query", {
        method: "POST",
        json: { query: trimmed },
      });

      if (result.blocked) {
        setBlockedAlert(
          `${result.reason ?? "SECURITY_POLICY_VIOLATION"}: ${result.answer}`
        );
      }

      const assistantMsg: ConversationMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: "assistant",
        result,
        timestamp: result.generatedAt || new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : "Unable to complete Copilot query. Please try again.";
      setRequestError(msg);

      const errorMsg: ConversationMessage = {
        id: `e_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: "assistant",
        error: msg,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setSubmitting(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitPrompt(input);
  }

  if (!canQueryCopilot) {
    return (
      <div className="space-y-6">
        <ErrorState
          title="Copilot Access Restricted"
          message={`Your role (${getRoleLabel(user.role)}) does not include the copilot:query permission.`}
          action={
            <Link href="/dashboard">
              <Button variant="primary" size="sm">
                Return to Dashboard
              </Button>
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
              <Bot className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">
                AI Procurement Copilot
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                Deterministic, RBAC-scoped procurement intelligence backed by live tenant PostgreSQL data.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNotifModalOpen(true);
              void loadNotifications();
            }}
            leftIcon={<Bell className="h-4 w-4" />}
          >
            Alerts
            {unreadCount > 0 ? (
              <Badge variant="danger" className="ml-1 px-1.5 py-0 text-[10px]">
                {unreadCount}
              </Badge>
            ) : null}
          </Button>
          {messages.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMessages([]);
                setRequestError(null);
                setBlockedAlert(null);
              }}
              leftIcon={<Trash2 className="h-4 w-4" />}
            >
              Clear Thread
            </Button>
          ) : null}
        </div>
      </div>

      {/* RBAC & Read-Only Safety Banner */}
      <div className="rounded-xl border border-emerald-200 bg-[var(--success-soft)] px-4 py-3 dark:border-emerald-900/60">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <ShieldCheck
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--text)]">
                  RBAC-Scoped &amp; Read-Only Advisory Guard Active
                </span>
                <Badge variant="success">Read-Only (canExecuteActions: false)</Badge>
                <StatusBadge role={user.role} />
                {user.role === "DEPARTMENT_MANAGER" ? (
                  <Badge variant="warning">Department Scoped</Badge>
                ) : null}
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                Queries execute strictly inside tenant{" "}
                <span className="font-medium text-[var(--text)]">{user.tenantName}</span> with PostgreSQL
                RLS and deterministic <code className="font-mono">decimal.js</code> aggregation. Prompt
                injection, cross-tenant probing, SQL commands, and autonomous PO/payment approvals are
                automatically blocked and audited.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Real-time Blocked Prompt / Request Error Feedback */}
      {blockedAlert ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-red-300 bg-[var(--danger-soft)] px-4 py-3 dark:border-red-900/70"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-[var(--text)]">
              Security Policy Violation Detected
            </p>
            <p className="text-xs text-[var(--text-muted)]">{blockedAlert}</p>
          </div>
        </div>
      ) : null}

      {requestError ? (
        <ErrorState
          title="Copilot Query Failed"
          message={requestError}
          onRetry={() => setRequestError(null)}
          retryLabel="Dismiss"
        />
      ) : null}

      {/* Curated Quick-Prompt Chips */}
      <Card>
        <CardHeader className="py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
            <CardTitle className="text-sm">Curated Procurement Prompts</CardTitle>
          </div>
          <CardDescription>
            Click any prompt to query live suppliers, landed costs, pending approvals, reorder alerts,
            monthly spend, or pricing anomalies.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-3">
          <div className="flex flex-wrap gap-2">
            {CURATED_PROMPTS.map((chip) => (
              <button
                key={chip.prompt}
                type="button"
                disabled={submitting}
                onClick={() => void submitPrompt(chip.prompt)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)] transition-colors",
                  "hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)]",
                  "disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                )}
              >
                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  {chip.category}
                </span>
                <span>{chip.prompt}</span>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Conversation Thread */}
      <div className="space-y-4">
        {messages.length === 0 && !submitting ? (
          <EmptyState
            icon={<Bot className="h-5 w-5" />}
            title="Ask your Procurement Copilot"
            description="Select one of the curated prompts above or ask a question about supplier spend, landed cost quotes, pending approvals, stock reorder risks, or invoice discrepancies."
          />
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => {
              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="flex max-w-2xl items-start gap-2.5 rounded-2xl rounded-tr-sm border border-[var(--primary)]/20 bg-[var(--primary-soft)] px-4 py-3 text-sm text-[var(--text)]">
                      <div className="space-y-1">
                        <p className="font-medium">{msg.query}</p>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          {user.fullName} · {formatDateTime(msg.timestamp)}
                        </p>
                      </div>
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-white">
                        <UserIcon className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                );
              }

              if (msg.error) {
                return (
                  <div key={msg.id} className="max-w-4xl">
                    <ErrorState title="Copilot Response Error" message={msg.error} />
                  </div>
                );
              }

              const res = msg.result;
              if (!res) return null;

              return (
                <Card
                  key={msg.id}
                  className={cn(
                    "overflow-hidden",
                    res.blocked && "border-red-300 dark:border-red-900/70"
                  )}
                >
                  <CardHeader
                    className={cn(
                      "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between",
                      res.blocked && "bg-[var(--danger-soft)]"
                    )}
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                          res.blocked
                            ? "bg-red-100 text-[var(--danger)] dark:bg-red-950"
                            : "bg-[var(--primary-soft)] text-[var(--primary)]"
                        )}
                      >
                        {res.blocked ? (
                          <ShieldAlert className="h-4 w-4" />
                        ) : (
                          <Bot className="h-4 w-4" />
                        )}
                      </span>
                      <div>
                        <CardTitle className="text-sm sm:text-base">{res.title}</CardTitle>
                        <CardDescription>
                          Intent: <code className="font-mono">{res.intent}</code> ·{" "}
                          {formatDateTime(res.generatedAt)}
                        </CardDescription>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {res.blocked ? (
                        <Badge variant="danger">{res.reason ?? "SECURITY_POLICY_VIOLATION"}</Badge>
                      ) : (
                        <Badge variant="info">Deterministic DB Query</Badge>
                      )}
                      {res.departmentScoped ? (
                        <Badge variant="warning">Department Scoped</Badge>
                      ) : null}
                      <Badge variant="neutral">Read-Only</Badge>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {/* RBAC Restricted Domains Notice */}
                    {res.restrictedDomains.length > 0 ? (
                      <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-[var(--warning-soft)] px-3 py-2.5 text-xs dark:border-amber-900/60">
                        <Lock
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
                          aria-hidden="true"
                        />
                        <div>
                          <span className="font-semibold text-[var(--text)]">
                            RBAC Permission Notice:
                          </span>{" "}
                          <span className="text-[var(--text-muted)]">
                            Restricted domain(s) omitted for role {getRoleLabel(user.role)}:{" "}
                            <code className="font-mono font-medium text-[var(--text)]">
                              {res.restrictedDomains.join(", ")}
                            </code>
                            .
                          </span>
                        </div>
                      </div>
                    ) : null}

                    {/* Answer */}
                    <p className="text-sm leading-relaxed text-[var(--text)]">{res.answer}</p>

                    {/* Metrics Strip */}
                    {res.metrics.length > 0 ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {res.metrics.map((m) => (
                          <div
                            key={m.label}
                            className={cn(
                              "rounded-lg border px-3.5 py-2.5",
                              METRIC_TONE_CLASSES[m.tone ?? "default"]
                            )}
                          >
                            <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                              {m.label}
                            </p>
                            <p className="mt-0.5 text-base font-semibold text-[var(--text)] tabular-nums">
                              {m.value}
                            </p>
                            {m.sublabel ? (
                              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{m.sublabel}</p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {/* Structured Table */}
                    {res.columns.length > 0 && res.rows.length > 0 ? (
                      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                        <table className="w-full border-collapse text-left text-xs sm:text-sm">
                          <thead>
                            <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60">
                              {res.columns.map((col) => (
                                <th
                                  key={col.key}
                                  scope="col"
                                  className={cn(
                                    "px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] whitespace-nowrap",
                                    col.align === "right" && "text-right",
                                    col.align === "center" && "text-center"
                                  )}
                                >
                                  {col.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {res.rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className="hover:bg-[var(--surface-muted)]/40 transition-colors"
                              >
                                {res.columns.map((col) => (
                                  <td
                                    key={col.key}
                                    className={cn(
                                      "px-3.5 py-2.5 align-middle text-[var(--text)]",
                                      col.align === "right" && "text-right",
                                      col.align === "center" && "text-center"
                                    )}
                                  >
                                    {renderCellValue(col, row[col.key], res.currency)}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}

                    {/* Follow-ups */}
                    {res.suggestedFollowUps.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] font-medium text-[var(--text-subtle)]">
                          Follow-ups:
                        </span>
                        {res.suggestedFollowUps.slice(0, 3).map((followUp) => (
                          <button
                            key={followUp}
                            type="button"
                            disabled={submitting}
                            onClick={() => void submitPrompt(followUp)}
                            className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)]/50 px-2 py-1 text-[11px] text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {followUp}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}

            {submitting ? (
              <Card>
                <CardContent className="py-4">
                  <LoadingState
                    compact
                    message="Running RBAC-scoped deterministic query against tenant database..."
                  />
                </CardContent>
              </Card>
            ) : null}
            <div ref={threadEndRef} />
          </div>
        )}
      </div>

      {/* Prompt Input Bar */}
      <Card className="sticky bottom-4 z-20 border-[var(--border-strong)] shadow-md">
        <CardContent className="py-3">
          <form onSubmit={handleFormSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about top suppliers, lowest landed cost, pending approvals, reorder alerts, or pricing anomalies..."
              disabled={submitting}
              maxLength={1000}
              aria-label="Procurement Copilot prompt"
              className="flex-1"
            />
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={input.trim().length < 2}
              leftIcon={<Send className="h-4 w-4" />}
            >
              Ask Copilot
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Tenant Notifications Modal */}
      <Modal
        open={notifModalOpen}
        onClose={() => setNotifModalOpen(false)}
        title="Tenant Notifications"
        description="Real-time procurement, approval, inventory, and invoice alerts for your user account."
        size="lg"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={unreadCount === 0 || notifLoading}
              onClick={() => void handleMarkRead(undefined, true)}
              leftIcon={<CheckCheck className="h-4 w-4" />}
            >
              Mark All Read
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setNotifModalOpen(false)}>
              Close
            </Button>
          </div>
        }
      >
        {notifLoading ? (
          <LoadingState compact message="Loading your notifications..." />
        ) : notifError ? (
          <ErrorState message={notifError} onRetry={() => void loadNotifications()} />
        ) : notifications.length === 0 ? (
          <EmptyState
            icon={<Bell className="h-5 w-5" />}
            title="No notifications yet"
            description="Workflow approvals, GRN postings, and discrepancy alerts assigned to you will appear here."
          />
        ) : (
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
            {notifications.map((item) => (
              <div
                key={item.id}
                className={cn(
                  "flex items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5",
                  item.isRead
                    ? "border-[var(--border)] bg-[var(--surface)]"
                    : "border-sky-200 bg-sky-50/60 dark:border-sky-900/60 dark:bg-sky-950/30"
                )}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--text)]">{item.title}</span>
                    <Badge variant={item.isRead ? "neutral" : "info"}>{item.type}</Badge>
                    {!item.isRead ? <Badge variant="warning">Unread</Badge> : null}
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">{item.message}</p>
                  <p className="text-[11px] text-[var(--text-subtle)]">
                    {formatDateTime(item.createdAt)}
                  </p>
                </div>
                {!item.isRead ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleMarkRead([item.id], false)}
                  >
                    Mark Read
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
