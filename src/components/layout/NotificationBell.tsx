"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck } from "lucide-react";
import type { RoleKey } from "@/lib/contracts/enums";
import { apiFetch } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/components/ui/cn";

export interface UserNotificationItem {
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
  sessionUserId?: string;
  items: UserNotificationItem[];
  unreadCount: number;
}

function resolveNotificationRoute(entityType: string | null, role: RoleKey): string | null {
  if (role === "SUPPLIER") {
    return "/supplier-portal";
  }
  switch ((entityType ?? "").toUpperCase()) {
    case "REQUISITION":
      return role === "DEPARTMENT_MANAGER" ? "/approvals" : "/requisitions";
    case "APPROVAL_STEP":
      return "/approvals";
    case "RFQ":
      return "/rfqs";
    case "QUOTATION":
      return "/quotations";
    case "PURCHASE_ORDER":
      return "/purchase-orders";
    case "GRN":
    case "GOODS_RECEIPT":
      return "/grns";
    case "INVOICE":
      return "/invoices";
    case "SUPPLIER":
      return "/suppliers";
    default:
      return null;
  }
}

export function NotificationBell({
  userId,
  role,
  onSessionMismatch,
}: {
  userId: string;
  role: RoleKey;
  onSessionMismatch?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<UserNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const loadNotifications = React.useCallback(async (silent = true) => {
    if (!silent) setLoading(true);
    try {
      const data = await apiFetch<NotificationsPayload>("/api/v1/notifications?limit=15");
      if (data.sessionUserId && data.sessionUserId !== userId) {
        setItems([]);
        setUnreadCount(0);
        setOpen(false);
        onSessionMismatch?.();
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setUnreadCount(typeof data.unreadCount === "number" ? data.unreadCount : 0);
    } catch {
      // Non-blocking header indicator
    } finally {
      if (!silent) setLoading(false);
    }
  }, [userId, onSessionMismatch]);

  React.useEffect(() => {
    void loadNotifications(true);
    const interval = window.setInterval(() => {
      void loadNotifications(true);
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [loadNotifications]);

  React.useEffect(() => {
    if (!open) return;
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  async function handleToggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      await loadNotifications(false);
    }
  }

  async function handleMarkAllRead() {
    try {
      const res = await apiFetch<{ updatedCount: number; unreadCount: number }>(
        "/api/v1/notifications",
        {
          method: "PATCH",
          json: { markAllRead: true },
        }
      );
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(res.unreadCount);
    } catch {
      // Ignore transient error
    }
  }

  async function handleItemClick(item: UserNotificationItem) {
    if (!item.isRead) {
      try {
        const res = await apiFetch<{ updatedCount: number; unreadCount: number }>(
          "/api/v1/notifications",
          {
            method: "PATCH",
            json: { ids: [item.id] },
          }
        );
        setItems((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
        );
        setUnreadCount(res.unreadCount);
      } catch {
        // Ignore transient error
      }
    }
    const target = resolveNotificationRoute(item.entityType, role);
    setOpen(false);
    if (target) {
      router.push(target);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => void handleToggle()}
        aria-label={`Notifications (${unreadCount} unread)`}
        title="Notifications"
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-semibold text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 ? (
          <span className="text-xs font-bold tabular-nums text-[var(--primary)]">
            {unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="User notifications"
          className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-xl sm:w-96"
        >
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[var(--text)]">Notifications</span>
              {unreadCount > 0 ? (
                <span className="rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--primary)]">
                  {unreadCount} new
                </span>
              ) : null}
            </div>
            {unreadCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Mark all read</span>
              </button>
            ) : null}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-[var(--border)]">
            {loading && items.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                Loading notifications...
              </p>
            ) : items.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                No notifications for your account yet.
              </p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleItemClick(item)}
                  className={cn(
                    "flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-muted)]/70",
                    !item.isRead ? "bg-[var(--primary-soft)]/25" : ""
                  )}
                >
                  <span
                    className={cn(
                      "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                      item.isRead ? "bg-transparent" : "bg-[var(--primary)]"
                    )}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate text-xs font-semibold text-[var(--text)]">
                      {item.title}
                    </p>
                    <p className="line-clamp-2 text-xs text-[var(--text-muted)]">
                      {item.message}
                    </p>
                    <p className="font-mono text-[10px] text-[var(--text-subtle)]">
                      {formatDateTime(item.createdAt)}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
