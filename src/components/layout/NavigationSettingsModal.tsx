"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Monitor,
  PanelBottom,
  PanelLeft,
  Pin,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import type { RoleKey } from "@/lib/contracts/enums";
import { getRoleLabel } from "@/lib/contracts/rbac";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/components/ui/cn";

export type NavLayoutMode = "sidebar_and_dock" | "sidebar" | "compact" | "bottom";

export interface NavPreferences {
  layoutMode: NavLayoutMode;
  hiddenHrefs: string[];
  pinnedHrefs: string[];
  orderHrefs: string[];
}

export interface RoleNavItemMeta {
  label: string;
  href: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function getDefaultNavPreferences(items: RoleNavItemMeta[]): NavPreferences {
  return {
    layoutMode: "sidebar_and_dock",
    hiddenHrefs: [],
    pinnedHrefs: [],
    orderHrefs: items.map((i) => i.href),
  };
}

export function getNavPrefsStorageKey(tenantId: string, userId: string, role: RoleKey): string {
  return `procureflow-nav-prefs:${tenantId}:${userId}:${role}`;
}

export function mergeWithRoleItems(
  raw: Partial<NavPreferences> | null | undefined,
  roleItems: RoleNavItemMeta[]
): NavPreferences {
  const allowedSet = new Set(roleItems.map((i) => i.href));
  const validModes: NavLayoutMode[] = ["sidebar_and_dock", "sidebar", "compact", "bottom"];
  const layoutMode: NavLayoutMode =
    raw?.layoutMode && validModes.includes(raw.layoutMode)
      ? raw.layoutMode
      : "sidebar_and_dock";

  const hiddenHrefs = Array.isArray(raw?.hiddenHrefs)
    ? raw.hiddenHrefs.filter(
        (h) => allowedSet.has(h) && h !== "/dashboard" && h !== "/platform"
      )
    : [];

  const pinnedHrefs = Array.isArray(raw?.pinnedHrefs)
    ? raw.pinnedHrefs.filter((h) => allowedSet.has(h))
    : [];

  const savedOrder = Array.isArray(raw?.orderHrefs)
    ? raw.orderHrefs.filter((h) => allowedSet.has(h))
    : [];
  const orderSet = new Set(savedOrder);
  for (const item of roleItems) {
    if (!orderSet.has(item.href)) {
      savedOrder.push(item.href);
      orderSet.add(item.href);
    }
  }

  return {
    layoutMode,
    hiddenHrefs,
    pinnedHrefs,
    orderHrefs: savedOrder,
  };
}

const LAYOUT_OPTIONS: Array<{
  mode: NavLayoutMode;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    mode: "sidebar",
    title: "Sidebar Only",
    description: "Classic desktop view, hides bottom dock",
    icon: PanelLeft,
  },
  {
    mode: "compact",
    title: "Compact / Icon Rail",
    description: "Icons-only rail to maximize table width",
    icon: LayoutGrid,
  },
  {
    mode: "bottom",
    title: "Bottom Dock Only",
    description: "Full-width view with bottom quick bar",
    icon: PanelBottom,
  },
  {
    mode: "sidebar_and_dock",
    title: "Sidebar + Bottom Dock",
    description: "Show both left sidebar and bottom bar",
    icon: Monitor,
  },
];

export interface NavigationSettingsModalProps {
  open: boolean;
  onClose: () => void;
  role: RoleKey;
  roleItems: RoleNavItemMeta[];
  prefs: NavPreferences;
  onChange: (next: NavPreferences) => void;
  onReset: () => void;
}

export function NavigationSettingsModal({
  open,
  onClose,
  role,
  roleItems,
  prefs,
  onChange,
  onReset,
}: NavigationSettingsModalProps) {
  const [dragHref, setDragHref] = React.useState<string | null>(null);
  const [dragOverHref, setDragOverHref] = React.useState<string | null>(null);

  const itemMap = React.useMemo(() => {
    const map = new Map<string, RoleNavItemMeta>();
    for (const item of roleItems) map.set(item.href, item);
    return map;
  }, [roleItems]);

  const orderedItems = React.useMemo(() => {
    const result: RoleNavItemMeta[] = [];
    for (const href of prefs.orderHrefs) {
      const found = itemMap.get(href);
      if (found) result.push(found);
    }
    return result;
  }, [prefs.orderHrefs, itemMap]);

  function setLayoutMode(layoutMode: NavLayoutMode) {
    onChange({ ...prefs, layoutMode });
  }

  function toggleHidden(href: string) {
    if (href === "/dashboard" || href === "/platform") return;
    const isHidden = prefs.hiddenHrefs.includes(href);
    const hiddenHrefs = isHidden
      ? prefs.hiddenHrefs.filter((h) => h !== href)
      : [...prefs.hiddenHrefs, href];
    const pinnedHrefs = isHidden
      ? prefs.pinnedHrefs
      : prefs.pinnedHrefs.filter((h) => h !== href);
    onChange({ ...prefs, hiddenHrefs, pinnedHrefs });
  }

  function togglePinned(href: string) {
    const isPinned = prefs.pinnedHrefs.includes(href);
    const pinnedHrefs = isPinned
      ? prefs.pinnedHrefs.filter((h) => h !== href)
      : [...prefs.pinnedHrefs, href];
    const hiddenHrefs = isPinned
      ? prefs.hiddenHrefs
      : prefs.hiddenHrefs.filter((h) => h !== href);
    onChange({ ...prefs, pinnedHrefs, hiddenHrefs });
  }

  function moveItem(fromHref: string, toHref: string) {
    if (fromHref === toHref) return;
    const nextOrder = [...prefs.orderHrefs];
    const fromIdx = nextOrder.indexOf(fromHref);
    const toIdx = nextOrder.indexOf(toHref);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);
    onChange({ ...prefs, orderHrefs: nextOrder });
  }

  function shiftItem(href: string, delta: -1 | 1) {
    const idx = prefs.orderHrefs.indexOf(href);
    const targetIdx = idx + delta;
    if (idx === -1 || targetIdx < 0 || targetIdx >= prefs.orderHrefs.length) return;
    const nextOrder = [...prefs.orderHrefs];
    const [moved] = nextOrder.splice(idx, 1);
    nextOrder.splice(targetIdx, 0, moved);
    onChange({ ...prefs, orderHrefs: nextOrder });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Navigation Settings & Workspace Preferences"
      description={`Customize layout and module visibility for your ${getRoleLabel(role)} workspace.`}
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onReset}
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          >
            Reset to Defaults
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* 1. Layout Mode */}
        <section className="space-y-2.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[var(--primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text)]">Layout Mode</h3>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {LAYOUT_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = prefs.layoutMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => setLayoutMode(opt.mode)}
                  className={cn(
                    "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    active
                      ? "border-[var(--primary)] bg-[var(--primary-soft)]/50"
                      : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]/60"
                  )}
                >
                  <div
                    className={cn(
                      "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md",
                      active
                        ? "bg-[var(--primary)] text-white"
                        : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text)]">{opt.title}</p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {opt.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Pin / Hide / Drag-Reorder Modules */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text)]">
                Pin, Hide &amp; Reorder Modules
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                Showing modules permitted for {getRoleLabel(role)}. Drag rows or use arrows to
                reorder.
              </p>
            </div>
            <span className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
              {orderedItems.length - prefs.hiddenHrefs.length} / {orderedItems.length} visible
            </span>
          </div>

          <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
            {orderedItems.map((item, idx) => {
              const Icon = item.icon;
              const isHidden = prefs.hiddenHrefs.includes(item.href);
              const isPinned = prefs.pinnedHrefs.includes(item.href);
              const isHomeLocked = item.href === "/dashboard" || item.href === "/platform";
              const isDragOver = dragOverHref === item.href && dragHref !== item.href;

              return (
                <div
                  key={item.href}
                  draggable
                  onDragStart={() => setDragHref(item.href)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverHref !== item.href) setDragOverHref(item.href);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragHref) moveItem(dragHref, item.href);
                    setDragHref(null);
                    setDragOverHref(null);
                  }}
                  onDragEnd={() => {
                    setDragHref(null);
                    setDragOverHref(null);
                  }}
                  className={cn(
                    "flex items-center justify-between gap-2 px-3 py-2 text-xs transition-colors",
                    isDragOver ? "bg-[var(--primary-soft)]/50" : "bg-[var(--surface)]",
                    isHidden ? "opacity-60" : ""
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <GripVertical
                      className="h-4 w-4 shrink-0 cursor-grab text-[var(--text-subtle)]"
                      aria-hidden="true"
                    />
                    <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[var(--text)]">{item.label}</p>
                      <p className="truncate text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
                        {item.section}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => shiftItem(item.href, -1)}
                      aria-label={`Move ${item.label} up`}
                      title="Move up"
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedItems.length - 1}
                      onClick={() => shiftItem(item.href, 1)}
                      aria-label={`Move ${item.label} down`}
                      title="Move down"
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => togglePinned(item.href)}
                      aria-label={isPinned ? `Unpin ${item.label}` : `Pin ${item.label} to top`}
                      title={isPinned ? "Unpin from top" : "Pin to top"}
                      className={cn(
                        "rounded px-2 py-1 font-medium transition-colors",
                        isPinned
                          ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                      )}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      disabled={isHomeLocked}
                      onClick={() => toggleHidden(item.href)}
                      aria-label={isHidden ? `Show ${item.label}` : `Hide ${item.label}`}
                      title={
                        isHomeLocked
                          ? "Home workspace is always visible"
                          : isHidden
                            ? "Show module"
                            : "Hide module"
                      }
                      className={cn(
                        "inline-flex items-center gap-1 rounded border px-2 py-1 font-medium transition-colors disabled:opacity-40",
                        isHidden
                          ? "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]"
                          : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      )}
                    >
                      {isHidden ? (
                        <>
                          <EyeOff className="h-3 w-3" />
                          <span>Hidden</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3 w-3" />
                          <span>Shown</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </Modal>
  );
}
