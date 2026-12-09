"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import {
  discardSyncConflictAction,
  forceApplySyncConflictAction,
  getSyncConflictsAction,
  type SyncConflictsListPayload,
} from "@/actions/sync-conflicts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { SyncConflictItem, SyncConflictStatus } from "@/types/sync-conflicts";

interface SyncConflictsSettingsProps {
  initialData: SyncConflictsListPayload;
  loadError?: string | null;
}

type FilterValue = "open" | "applied" | "discarded" | "all";

interface ConfirmState {
  conflict: SyncConflictItem;
  decision: "apply" | "discard";
}

const numberFmt = new Intl.NumberFormat("en-GH");

function formatCurrency(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat("en-GH", {
      style: "currency",
      currency: currency || "GHS",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency || "GHS"} ${amount.toFixed(2)}`;
  }
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatPrettyJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw || "{}";
  }
}

function StatusIndicator({ status }: { status: SyncConflictStatus }) {
  const config =
    status === "open"
      ? { dot: "bg-amber-500", label: "Open", text: "text-amber-700 dark:text-amber-400" }
      : status === "applied"
        ? { dot: "bg-emerald-500", label: "Applied", text: "text-emerald-700 dark:text-emerald-400" }
        : { dot: "bg-muted-foreground/50", label: "Discarded", text: "text-muted-foreground" };

  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", config.text)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", config.dot)} />
      {config.label}
    </span>
  );
}

export default function SyncConflictsSettings({
  initialData,
  loadError,
}: SyncConflictsSettingsProps) {
  const router = useRouter();
  const [conflicts, setConflicts] = useState<SyncConflictItem[]>(initialData.conflicts);
  const [counts, setCounts] = useState({
    open: initialData.openCount,
    applied: initialData.appliedCount,
    discarded: initialData.discardedCount,
  });
  const [filter, setFilter] = useState<FilterValue>(
    initialData.openCount > 0 ? "open" : "all",
  );
  const [search, setSearch] = useState("");
  const [expandedPayloadIds, setExpandedPayloadIds] = useState<Record<string, boolean>>({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyConflictId, setBusyConflictId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [resolutionNote, setResolutionNote] = useState("");

  const filteredConflicts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conflicts.filter((item) => {
      if (filter !== "all" && item.status !== filter) return false;
      if (!q) return true;

      const productMatch = item.stockPreview.some((p) =>
        p.productName.toLowerCase().includes(q),
      );
      return (
        productMatch ||
        item.operationLabel.toLowerCase().includes(q) ||
        item.conflictReason.toLowerCase().includes(q) ||
        item.reportedByName.toLowerCase().includes(q) ||
        (item.customerName ?? "").toLowerCase().includes(q) ||
        item.clientMutationId.toLowerCase().includes(q)
      );
    });
  }, [conflicts, filter, search]);

  function togglePayload(id: string) {
    setExpandedPayloadIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  async function handleRefresh(silent = false) {
    setIsRefreshing(true);
    try {
      const res = await getSyncConflictsAction("all");
      if (!res.success || !res.data) {
        if (!silent) {
          toast.error("Couldn't refresh conflicts", {
            description: res.message || "Please try again.",
          });
        }
        return;
      }
      setConflicts(res.data.conflicts);
      setCounts({
        open: res.data.openCount,
        applied: res.data.appliedCount,
        discarded: res.data.discardedCount,
      });
      if (!silent) {
        toast.success("Sync conflicts refreshed");
      }
    } catch {
      if (!silent) {
        toast.error("Couldn't refresh conflicts", {
          description: "Check your connection and try again.",
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  }

  function openConfirmDialog(conflict: SyncConflictItem, decision: "apply" | "discard") {
    setResolutionNote("");
    setConfirmState({ conflict, decision });
  }

  async function handleConfirmResolution() {
    if (!confirmState || busyConflictId) return;

    const { conflict, decision } = confirmState;
    setBusyConflictId(conflict.id);

    try {
      const res =
        decision === "apply"
          ? await forceApplySyncConflictAction({
              conflictId: conflict.id,
              note: resolutionNote,
            })
          : await discardSyncConflictAction({
              conflictId: conflict.id,
              note: resolutionNote,
            });

      if (!res.success || !res.data) {
        toast.error(
          decision === "apply" ? "Could not force-apply conflict" : "Could not discard conflict",
          {
            description: res.message || "Please try again.",
          },
        );
        return;
      }

      const resolved = res.data;
      setConflicts((prev) =>
        prev.map((item) => (item.id === conflict.id ? resolved.conflict : item)),
      );
      setCounts((prev) => ({
        open: Math.max(0, prev.open - 1),
        applied: decision === "apply" ? prev.applied + 1 : prev.applied,
        discarded: decision === "discard" ? prev.discarded + 1 : prev.discarded,
      }));

      if (decision === "apply") {
        toast.success("Conflict force-applied cleanly", {
          description:
            resolved.autoRestockedUnits > 0
              ? `Auto-restocked ${numberFmt.format(resolved.autoRestockedUnits)} deficit unit(s), recorded the transaction, and queued mobile outbox cleanup.`
              : "Transaction saved to the cloud ledger and queued mobile outbox cleanup.",
        });
      } else {
        toast.success("Conflict discarded", {
          description:
            "Cloud stock and sales remain untouched. Mobile device will clear this blocked mutation.",
        });
      }

      setConfirmState(null);
      setResolutionNote("");
      router.refresh();
    } catch {
      toast.error("Action failed", {
        description: "Check your connection and try again.",
      });
    } finally {
      setBusyConflictId(null);
    }
  }

  const totalCount = counts.open + counts.applied + counts.discarded;

  return (
    <div className="space-y-6">
      <section
        className="rounded-xl border bg-card"
        aria-labelledby="sync-conflicts-title"
      >
        <header className="flex flex-col gap-4 border-b px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="space-y-1">
            <h2
              id="sync-conflicts-title"
              className="text-base font-semibold tracking-tight"
            >
              Mobile sync conflicts
            </h2>
            <p className="text-sm text-muted-foreground">
              Review queued offline changes from field devices that were rejected by the server, force-apply with automatic deficit restocking, or discard cleanly.
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isRefreshing || Boolean(busyConflictId)}
            onClick={() => void handleRefresh(false)}
          >
            <RefreshCw
              aria-hidden
              className={cn("mr-1.5 size-3.5", isRefreshing && "animate-spin")}
            />
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </Button>
        </header>

        {/* Summary band */}
        <dl className="grid grid-cols-1 gap-px border-b bg-border sm:grid-cols-3">
          <div className="bg-card px-5 py-4 sm:px-6">
            <dt className="text-sm font-medium text-muted-foreground">
              Needs attention
            </dt>
            <dd
              className={cn(
                "mt-1 text-2xl font-semibold tracking-tight tabular-nums",
                counts.open > 0 && "text-amber-600 dark:text-amber-400",
              )}
            >
              {numberFmt.format(counts.open)}
            </dd>
          </div>
          <div className="bg-card px-5 py-4 sm:px-6">
            <dt className="text-sm font-medium text-muted-foreground">
              Force-applied
            </dt>
            <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
              {numberFmt.format(counts.applied)}
            </dd>
          </div>
          <div className="bg-card px-5 py-4 sm:px-6">
            <dt className="text-sm font-medium text-muted-foreground">
              Discarded
            </dt>
            <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
              {numberFmt.format(counts.discarded)}
            </dd>
          </div>
        </dl>

        {loadError && (
          <div
            role="alert"
            className="border-b border-l-4 border-l-destructive px-5 py-3 text-sm text-destructive sm:px-6"
          >
            {loadError}
          </div>
        )}

        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-1 rounded-lg border bg-muted/40 p-1">
            {(
              [
                { key: "open", label: "Open", count: counts.open },
                { key: "applied", label: "Applied", count: counts.applied },
                { key: "discarded", label: "Discarded", count: counts.discarded },
                { key: "all", label: "All", count: totalCount },
              ] as const
            ).map((tab) => {
              const active = filter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {numberFmt.format(tab.count)}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative flex-1 sm:max-w-xs">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search product, staff, reason or ID"
              className="pl-9"
              aria-label="Search sync conflicts"
            />
          </div>
        </div>

        {/* Conflict list */}
        {filteredConflicts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-5 py-12 text-center sm:px-6">
            <CheckCircle2
              aria-hidden
              className="size-8 text-emerald-500/80"
            />
            <p className="text-sm font-medium">
              {totalCount === 0
                ? "No mobile sync conflicts"
                : filter === "open"
                  ? "No open sync conflicts"
                  : "No matching sync conflicts"}
            </p>
            <p className="max-w-md text-sm text-muted-foreground">
              {totalCount === 0
                ? "Offline mutations from connected mobile devices are syncing cleanly with no server rejections."
                : "Adjust the status filter or clear your search query to inspect resolved history."}
            </p>
          </div>
        ) : (
          <ul className="divide-y">
            {filteredConflicts.map((conflict) => {
              const isOpen = conflict.status === "open";
              const isBusy = busyConflictId === conflict.id;
              const isExpanded = Boolean(expandedPayloadIds[conflict.id]);

              return (
                <li
                  key={conflict.id}
                  className="space-y-4 px-5 py-5 sm:px-6"
                >
                  {/* Top row */}
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <StatusIndicator status={conflict.status} />
                        <h3 className="text-sm font-semibold text-foreground">
                          {conflict.operationLabel}
                        </h3>
                        <span className="font-mono text-xs text-muted-foreground">
                          HTTP {conflict.httpStatus}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          Reported by{" "}
                          <strong className="font-medium text-foreground">
                            {conflict.reportedByName}
                          </strong>
                        </span>
                        <span>{formatDateTime(conflict.updatedAt)}</span>
                        <span className="font-mono">
                          {conflict.clientMutationId}
                        </span>
                      </div>
                    </div>

                    {isOpen ? (
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {conflict.canForceApply && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busyConflictId)}
                            onClick={() => openConfirmDialog(conflict, "apply")}
                          >
                            <CheckCircle2 aria-hidden className="mr-1.5 size-3.5" />
                            {conflict.totalDeficitUnits > 0
                              ? `Auto-Restock (+${numberFmt.format(conflict.totalDeficitUnits)}) & Apply`
                              : "Force Apply"}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={Boolean(busyConflictId)}
                          className="text-destructive hover:text-destructive"
                          onClick={() => openConfirmDialog(conflict, "discard")}
                        >
                          <Trash2 aria-hidden className="mr-1.5 size-3.5" />
                          Discard
                        </Button>
                      </div>
                    ) : (
                      <div className="text-right text-xs text-muted-foreground">
                        <p>
                          {conflict.status === "applied" ? "Applied" : "Discarded"} by{" "}
                          <span className="font-medium text-foreground">
                            {conflict.resolvedByName || "Admin"}
                          </span>
                        </p>
                        <p>{formatDateTime(conflict.resolvedAt)}</p>
                      </div>
                    )}
                  </div>

                  {/* Rejection reason callout */}
                  <div
                    className={cn(
                      "flex items-start gap-2.5 border-l-2 bg-muted/30 px-3.5 py-2.5 text-sm",
                      isOpen ? "border-l-amber-500" : "border-l-border",
                    )}
                  >
                    <AlertTriangle
                      aria-hidden
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        isOpen ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
                      )}
                    />
                    <div className="min-w-0 space-y-1">
                      <p className="text-foreground">{conflict.conflictReason}</p>
                      {!isOpen && conflict.resolutionNote && (
                        <p className="text-xs text-muted-foreground">
                          Resolution note: {conflict.resolutionNote}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Transaction & stock deficit breakdown */}
                  {(conflict.stockPreview.length > 0 ||
                    conflict.customerName ||
                    conflict.estimatedTotal !== null) && (
                    <div className="space-y-3 rounded-lg border bg-muted/20 p-3.5">
                      {(conflict.customerName ||
                        conflict.paymentMode ||
                        conflict.estimatedTotal !== null) && (
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs">
                          {conflict.customerName && (
                            <div>
                              <span className="text-muted-foreground">Customer: </span>
                              <span className="font-medium text-foreground">
                                {conflict.customerName}
                              </span>
                            </div>
                          )}
                          {conflict.paymentMode && (
                            <div>
                              <span className="text-muted-foreground">Payment: </span>
                              <span className="font-medium uppercase text-foreground">
                                {conflict.paymentMode}
                              </span>
                            </div>
                          )}
                          {conflict.estimatedTotal !== null && (
                            <div>
                              <span className="text-muted-foreground">Estimated Total: </span>
                              <span className="font-semibold tabular-nums text-foreground">
                                {formatCurrency(conflict.estimatedTotal, conflict.currency)}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {conflict.stockPreview.length > 0 && (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b text-muted-foreground">
                                <th className="py-1.5 pr-4 font-medium">Product</th>
                                <th className="px-3 py-1.5 text-right font-medium">Requested</th>
                                <th className="px-3 py-1.5 text-right font-medium">Live Stock</th>
                                <th className="py-1.5 pl-3 text-right font-medium">
                                  Auto-Restock Deficit
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {conflict.stockPreview.map((item) => (
                                <tr key={item.productId}>
                                  <td className="py-2 pr-4 font-medium text-foreground">
                                    {item.productName}
                                    {item.missingProduct && (
                                      <span className="ml-2 text-destructive">
                                        (Deleted in cloud)
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right tabular-nums">
                                    {numberFmt.format(item.requestedQty)}
                                  </td>
                                  <td className="px-3 py-2 text-right tabular-nums">
                                    {item.missingProduct
                                      ? "—"
                                      : numberFmt.format(item.currentStock)}
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2 pl-3 text-right font-medium tabular-nums",
                                      item.deficitQty > 0
                                        ? "text-amber-700 dark:text-amber-400"
                                        : "text-muted-foreground",
                                    )}
                                  >
                                    {item.missingProduct
                                      ? "Unavailable"
                                      : item.deficitQty > 0
                                        ? `+${numberFmt.format(item.deficitQty)}`
                                        : "0"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {isOpen && !conflict.canForceApply && conflict.forceApplyBlockedReason && (
                    <div className="flex items-start gap-2 text-xs text-muted-foreground">
                      <XCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      <span>{conflict.forceApplyBlockedReason}</span>
                    </div>
                  )}

                  {/* Raw payload toggle */}
                  <div>
                    <button
                      type="button"
                      onClick={() => togglePayload(conflict.id)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                    >
                      <Code2 aria-hidden className="size-3.5" />
                      <span>{isExpanded ? "Hide request payload" : "Inspect request payload"}</span>
                      {isExpanded ? (
                        <ChevronUp aria-hidden className="size-3.5" />
                      ) : (
                        <ChevronDown aria-hidden className="size-3.5" />
                      )}
                    </button>

                    {isExpanded && (
                      <pre className="mt-2 max-h-60 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs text-foreground">
                        {`${conflict.method} ${conflict.endpoint}\n\n${formatPrettyJson(conflict.payloadJson)}`}
                      </pre>
                    )}
                  </div>

                  {isBusy && (
                    <p className="text-xs text-muted-foreground">Applying resolution…</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <AlertDialog
        open={Boolean(confirmState)}
        onOpenChange={(open) => {
          if (!open && !busyConflictId) {
            setConfirmState(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmState?.decision === "apply"
                ? confirmState.conflict.totalDeficitUnits > 0
                  ? "Auto-restock deficit and apply?"
                  : "Force-apply offline change?"
                : "Discard queued offline change?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmState?.decision === "apply"
                ? confirmState.conflict.totalDeficitUnits > 0
                  ? `This will record a +${numberFmt.format(
                      confirmState.conflict.totalDeficitUnits,
                    )} unit inventory restock to cover the stock deficit, execute "${
                      confirmState.conflict.operationLabel
                    }" cleanly, and remove this conflict from the mobile device outbox.`
                  : `This will apply "${confirmState.conflict.operationLabel}" to the cloud workspace and clear it from the mobile device outbox.`
                : `This marks "${
                    confirmState?.conflict.operationLabel ?? "this change"
                  }" as discarded. Cloud stock and sales will stay unchanged, and the mobile device will clear the blocked item on its next sync.`}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-2 py-2">
            <Label htmlFor="conflict-resolution-note" className="text-xs font-medium">
              Resolution note (optional)
            </Label>
            <Textarea
              id="conflict-resolution-note"
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              placeholder={
                confirmState?.decision === "apply"
                  ? "e.g., Physical count verified on shelf; approved override"
                  : "e.g., Duplicate entry or superseded by manual adjustment"
              }
              rows={3}
              disabled={Boolean(busyConflictId)}
            />
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(busyConflictId)}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(busyConflictId)}
              className={cn(
                confirmState?.decision === "discard" &&
                  "bg-destructive text-destructive-foreground hover:bg-destructive/90",
              )}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmResolution();
              }}
            >
              {busyConflictId
                ? "Processing…"
                : confirmState?.decision === "apply"
                  ? "Confirm & Apply"
                  : "Discard Conflict"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
