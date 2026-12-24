import { eq } from "drizzle-orm";
import { AppState, type AppStateStatus } from "react-native";
import {
  ensureDbReady,
  isSqliteFullError,
  resetDatabaseForCloudSync,
} from "@/db/client";
import { products } from "@/db/schema";
import {
  applyRemoteSyncEvent,
  clearFailedOutboxItems,
  exportLocalDataForMerge,
  getOutboxCounts,
  getWaitingUploads,
  getOutboxItemById,
  getSyncMetaValue,
  listAllOutboxItems,
  listConflictOutboxMutationIds,
  listPendingOutboxItems,
  markOutboxItemState,
  removeOutboxItem,
  removeOutboxItemsByClientMutationIds,
  replaceLocalSnapshotWithCloud,
  resetAllFailedOutboxItemsForRetry,
  resetOutboxItemForRetry,
  setSyncMetaValue,
  updateOutboxItemPayload,
  type ApplySyncEventResult,
  type OutboxOwner,
} from "@/db/syncStore";
import {
  deleteLocalProductImageIfManaged,
  extractLocalPhotoUrisFromOutboxPayload,
  isLocalDeviceImageUri,
  localProductImageExists,
} from "@/utils/productImage";
import { logDevError, normalizeError } from "@/utils/errorHandler";
import { ApiError, type HttpApiClient } from "./httpAdapter";
import {
  getStoredSyncCursor,
  setStoredSyncCursor,
} from "./tokenStorage";
import type {
  SyncBootstrapResponse,
  SyncEventDto,
  SyncMergeResponse,
  SyncOutboxItem,
  SyncStatus,
} from "@/types/domain";

export interface SyncStateSnapshot {
  status: SyncStatus;
  lastCursor: number;
  lastSyncedAt: string | null;
  pendingOutboxCount: number;
  conflictOutboxCount: number;
  /** Changes on this phone that another person or store must sign in to upload. */
  heldOutboxCount: number;
  lastError: string | null;
}

/**
 * Whether the server looked at a change and refused it. An expired sign-in (401), a
 * cancelled request (499), a timeout or a busy server says nothing about the change
 * itself, so it stays in the queue for the next attempt.
 */
function isRejectedByServer(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    ![401, 408, 429, 499].includes(err.status)
  );
}

type SyncListener = (state: SyncStateSnapshot, event?: SyncEventDto) => void;

export class SyncEngine {
  private started = false;
  private destroyed = false;
  private abortController: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private appStateSub: { remove: () => void } | null = null;
  private reconnectAttempts = 0;
  private flushing = false;
  private catchingUp = false;
  /** A live event arrived during a catch-up, which has to fetch it itself. */
  private missedLiveEvent = false;
  private listeners = new Set<SyncListener>();

  private state: SyncStateSnapshot = {
    status: "connecting",
    lastCursor: 0,
    lastSyncedAt: null,
    pendingOutboxCount: 0,
    conflictOutboxCount: 0,
    heldOutboxCount: 0,
    lastError: null,
  };

  constructor(
    private readonly httpClient: HttpApiClient,
    private readonly getAccessToken: () => string | null,
    private readonly getOwner: () => OutboxOwner | null,
    private readonly onBootstrapSynced?: (snapshot: SyncBootstrapResponse) => void,
    private readonly onDeltaApplied?: (
      result: ApplySyncEventResult,
      event: SyncEventDto,
    ) => void,
  ) {}

  getState(): SyncStateSnapshot {
    return { ...this.state };
  }

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event?: SyncEventDto): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(snapshot, event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private setState(patch: Partial<SyncStateSnapshot>, event?: SyncEventDto): void {
    this.state = { ...this.state, ...patch };
    this.emit(event);
  }

  async refreshOutboxCounts(): Promise<void> {
    try {
      const db = await ensureDbReady();
      const counts = getOutboxCounts(db, this.getOwner());
      this.setState({
        pendingOutboxCount: counts.pending,
        conflictOutboxCount: counts.conflict,
        heldOutboxCount: counts.heldForOthers,
      });
    } catch {
      // ignore
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.destroyed = false;

    const db = await ensureDbReady();
    const storedCursor = await getStoredSyncCursor();
    const metaCursor = Number(getSyncMetaValue(db, "last_sync_cursor") ?? "0");
    const lastCursor = Math.max(storedCursor, Number.isFinite(metaCursor) ? metaCursor : 0);
    const lastSyncedAt = getSyncMetaValue(db, "last_synced_at");
    const counts = getOutboxCounts(db, this.getOwner());

    this.setState({
      lastCursor,
      lastSyncedAt,
      pendingOutboxCount: counts.pending,
      conflictOutboxCount: counts.conflict,
      heldOutboxCount: counts.heldForOthers,
      status: "connecting",
    });

    this.appStateSub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "active" && this.started && !this.destroyed) {
        void this.catchUpNow();
      }
    });

    if (lastCursor === 0 && !lastSyncedAt) {
      await this.bootstrapAndHydrate().catch(() => {});
    } else {
      await this.flushOutbox().catch(() => {});
      await this.catchUpDelta().catch(() => {});
    }

    this.connectStream();
  }

  stop(): void {
    this.started = false;
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.appStateSub) {
      this.appStateSub.remove();
      this.appStateSub = null;
    }
  }

  private scheduleRefreshFromCloud(): void {
    if (this.destroyed || !this.started || this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (!this.destroyed && this.started) {
        void this.bootstrapAndHydrate().catch(() => {});
      }
    }, 350);
  }

  async bootstrapAndHydrate(): Promise<SyncBootstrapResponse> {
    // Upload first, so that the downloaded copy already holds this phone's changes.
    await this.flushOutbox();
    this.setState({ status: "syncing", lastError: null });
    const accessToken = this.getAccessToken() ?? undefined;
    const snapshot = await this.httpClient.syncBootstrap(accessToken);
    let db = await ensureDbReady();
    try {
      replaceLocalSnapshotWithCloud(db, snapshot);
    } catch (err) {
      if (!isSqliteFullError(err)) {
        throw err;
      }
      db = await resetDatabaseForCloudSync();
      replaceLocalSnapshotWithCloud(db, snapshot);
    }
    await setStoredSyncCursor(snapshot.latestCursor || 0);
    const counts = getOutboxCounts(db, this.getOwner());

    this.setState({
      status: counts.conflict > 0 ? "conflict" : "live",
      lastCursor: snapshot.latestCursor || 0,
      lastSyncedAt: snapshot.syncedAt || new Date().toISOString(),
      pendingOutboxCount: counts.pending,
      conflictOutboxCount: counts.conflict,
      heldOutboxCount: counts.heldForOthers,
      lastError: counts.conflict > 0 ? this.state.lastError : null,
    });
    this.onBootstrapSynced?.(snapshot);
    return snapshot;
  }

  async mergeLocalAndBootstrap(): Promise<{
    merge: SyncMergeResponse;
    snapshot: SyncBootstrapResponse;
  }> {
    this.setState({ status: "syncing", lastError: null });
    const db = await ensureDbReady();
    if (listAllOutboxItems(db).length > 0) {
      // These changes are also in the local data, so a merge would record them twice.
      throw new Error(
        "This phone still has changes waiting from an earlier sign-in. Ask the person who made them to sign in and upload them, then merge.",
      );
    }
    const payload = exportLocalDataForMerge(db);

    for (const product of payload.products) {
      if (product.photoUrl && isLocalDeviceImageUri(product.photoUrl)) {
        const localUri = product.photoUrl;
        if (!localProductImageExists(localUri)) {
          product.photoUrl = undefined;
          continue;
        }
        try {
          const uploaded = await this.httpClient.uploadProductImage(localUri);
          product.photoUrl = uploaded;
          db.update(products)
            .set({ photoUrl: uploaded })
            .where(eq(products.photoUrl, localUri))
            .run();
          deleteLocalProductImageIfManaged(localUri);
        } catch {
          // Skip unuploadable local URI rather than aborting merge
          product.photoUrl = undefined;
        }
      }
    }

    const accessToken = this.getAccessToken() ?? undefined;
    const mutationId = `merge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const merge = await this.httpClient.syncMerge(payload, mutationId, accessToken);
    const snapshot = await this.bootstrapAndHydrate();
    return { merge, snapshot };
  }

  async catchUpNow(): Promise<void> {
    await this.flushOutbox();
    await this.catchUpDelta();
    if (!this.abortController && !this.pollTimer && this.started && !this.destroyed) {
      this.connectStream();
    }
  }

  async listOutboxItems(): Promise<SyncOutboxItem[]> {
    const owner = this.getOwner();
    if (!owner) return [];
    return listAllOutboxItems(await ensureDbReady(), owner);
  }

  async retryOutboxItem(id: string): Promise<void> {
    const db = await ensureDbReady();
    resetOutboxItemForRetry(db, id);
    await this.refreshOutboxCounts();
    await this.catchUpNow();
  }

  async retryAllConflicts(): Promise<void> {
    const owner = this.getOwner();
    if (!owner) return;
    const db = await ensureDbReady();
    resetAllFailedOutboxItemsForRetry(db, owner);
    await this.refreshOutboxCounts();
    await this.catchUpNow();
  }

  private cleanupUnreferencedLocalPhotos(
    db: Awaited<ReturnType<typeof ensureDbReady>>,
    candidateUris: string[],
  ): void {
    const unique = Array.from(
      new Set(candidateUris.filter((u) => isLocalDeviceImageUri(u))),
    );
    if (unique.length === 0) return;

    const remainingOutbox = listAllOutboxItems(db);
    const referencedInOutbox = new Set<string>();
    for (const row of remainingOutbox) {
      for (const uri of extractLocalPhotoUrisFromOutboxPayload(row.payloadJson)) {
        referencedInOutbox.add(uri);
      }
    }

    const productRows = db
      .select({ photoUrl: products.photoUrl })
      .from(products)
      .all();
    const referencedInProducts = new Set(
      productRows
        .map((r) => r.photoUrl || "")
        .filter((u) => isLocalDeviceImageUri(u)),
    );

    for (const uri of unique) {
      if (!referencedInOutbox.has(uri) && !referencedInProducts.has(uri)) {
        deleteLocalProductImageIfManaged(uri);
      }
    }
  }

  private applyOutboxConflictCleanup(
    db: Awaited<ReturnType<typeof ensureDbReady>>,
    mutationIds: string[],
  ): boolean {
    if (mutationIds.length === 0) return false;
    const removed = removeOutboxItemsByClientMutationIds(db, mutationIds);
    if (removed.length === 0) return false;
    const candidateUris = removed.flatMap((r) =>
      extractLocalPhotoUrisFromOutboxPayload(r.payloadJson),
    );
    this.cleanupUnreferencedLocalPhotos(db, candidateUris);
    return true;
  }

  private async reportConflictBestEffort(
    db: Awaited<ReturnType<typeof ensureDbReady>>,
    item: SyncOutboxItem,
    conflictReason: string,
    httpStatus: number,
  ): Promise<boolean> {
    const token = this.getAccessToken();
    if (!token) return false;
    try {
      const res = await this.httpClient.syncReportAndReconcileConflicts(
        {
          items: [
            {
              clientMutationId: item.clientMutationId,
              entityType: item.entityType,
              operation: item.operation,
              endpoint: item.endpoint,
              method: item.method,
              payloadJson: item.payloadJson,
              conflictReason,
              httpStatus,
            },
          ],
        },
        token,
      );
      const resolvedIds = res.resolvedMutations
        .filter((m) => m.status === "applied" || m.status === "discarded")
        .map((m) => m.clientMutationId);
      if (resolvedIds.includes(item.clientMutationId)) {
        this.applyOutboxConflictCleanup(db, resolvedIds);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async reconcileLocalConflictsWithServer(
    existingDb?: Awaited<ReturnType<typeof ensureDbReady>>,
  ): Promise<void> {
    const token = this.getAccessToken();
    const owner = this.getOwner();
    if (!token || !owner) return;
    try {
      const db = existingDb ?? (await ensureDbReady());
      const conflictIds = listConflictOutboxMutationIds(db, owner);
      if (conflictIds.length === 0) return;

      const res = await this.httpClient.syncReportAndReconcileConflicts(
        { reconcileMutationIds: conflictIds.slice(0, 100) },
        token,
      );
      const resolvedIds = res.resolvedMutations
        .filter((m) => m.status === "applied" || m.status === "discarded")
        .map((m) => m.clientMutationId);
      if (resolvedIds.length > 0 && this.applyOutboxConflictCleanup(db, resolvedIds)) {
        await this.refreshOutboxCounts();
        const counts = getOutboxCounts(db, this.getOwner());
        this.setState({
          status: counts.conflict > 0 ? "conflict" : "live",
          lastError: counts.conflict > 0 ? this.state.lastError : null,
        });
      }
    } catch {
      // Best-effort reconciliation
    }
  }

  private async resolveDeferredProductMedia(
    db: Awaited<ReturnType<typeof ensureDbReady>>,
    item: SyncOutboxItem,
  ): Promise<string> {
    if (
      item.entityType !== "product" ||
      (item.operation !== "create" &&
        item.operation !== "update" &&
        item.operation !== "bulk_create")
    ) {
      return item.payloadJson;
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      const raw = JSON.parse(item.payloadJson) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      return item.payloadJson;
    }

    if (!parsed) return item.payloadJson;

    const uploadSingle = async (localUri: string): Promise<string> => {
      if (!localProductImageExists(localUri)) {
        throw new ApiError(
          "Local product photo file is no longer on this device. Edit or discard this queued item and re-select the photo.",
          422,
        );
      }
      const uploadedUrl = await this.httpClient.uploadProductImage(localUri);
      db.update(products)
        .set({ photoUrl: uploadedUrl })
        .where(eq(products.photoUrl, localUri))
        .run();
      deleteLocalProductImageIfManaged(localUri);
      return uploadedUrl;
    };

    let mutated = false;

    if (
      (item.operation === "create" || item.operation === "update") &&
      typeof parsed.photoUrl === "string" &&
      isLocalDeviceImageUri(parsed.photoUrl)
    ) {
      const uploadedUrl = await uploadSingle(parsed.photoUrl);
      parsed.photoUrl = uploadedUrl;
      mutated = true;
    } else if (
      item.operation === "bulk_create" &&
      Array.isArray(parsed.items)
    ) {
      for (const entry of parsed.items) {
        if (
          entry &&
          typeof entry === "object" &&
          typeof (entry as Record<string, unknown>).photoUrl === "string" &&
          isLocalDeviceImageUri(
            (entry as Record<string, unknown>).photoUrl as string,
          )
        ) {
          const rec = entry as Record<string, unknown>;
          const uploadedUrl = await uploadSingle(rec.photoUrl as string);
          rec.photoUrl = uploadedUrl;
          mutated = true;
          // Persist progress after each image so a later failure won't re-upload it
          const partialJson = JSON.stringify(parsed);
          updateOutboxItemPayload(db, item.id, partialJson);
        }
      }
    }

    if (!mutated) {
      return item.payloadJson;
    }

    const nextPayloadJson = JSON.stringify(parsed);
    updateOutboxItemPayload(db, item.id, nextPayloadJson);
    return nextPayloadJson;
  }

  async discardOutboxItem(
    id: string,
  ): Promise<{ refreshedFromCloud: boolean }> {
    const db = await ensureDbReady();
    const target = getOutboxItemById(db, id);
    const candidateUris = target
      ? extractLocalPhotoUrisFromOutboxPayload(target.payloadJson)
      : [];
    removeOutboxItem(db, id);
    await this.refreshOutboxCounts();

    const token = this.getAccessToken();
    if (token && target?.clientMutationId) {
      await this.httpClient
        .syncReportAndReconcileConflicts(
          {
            resolvedFromMobile: [
              {
                clientMutationId: target.clientMutationId,
                resolution: "discarded",
              },
            ],
          },
          token,
        )
        .catch(() => {});
    }

    const remainingCounts = getOutboxCounts(db, this.getOwner());
    if (token) {
      try {
        if (remainingCounts.pending === 0 && remainingCounts.conflict === 0) {
          await this.bootstrapAndHydrate();
        } else {
          await this.catchUpDelta();
        }
        this.cleanupUnreferencedLocalPhotos(db, candidateUris);
        return { refreshedFromCloud: true };
      } catch {
        const counts = getOutboxCounts(db, this.getOwner());
        this.setState({
          status: counts.conflict > 0 ? "conflict" : "offline",
        });
      }
    }
    this.cleanupUnreferencedLocalPhotos(db, candidateUris);
    return { refreshedFromCloud: false };
  }

  async discardConflicts(): Promise<void> {
    const owner = this.getOwner();
    if (!owner) return;
    const db = await ensureDbReady();
    const failedItems = listAllOutboxItems(db, owner).filter(
      (r) => r.status === "conflict" || r.status === "failed",
    );
    const candidateUris = failedItems.flatMap((r) =>
      extractLocalPhotoUrisFromOutboxPayload(r.payloadJson),
    );
    const discardedMutationIds = failedItems
      .map((r) => r.clientMutationId)
      .filter(Boolean);
    clearFailedOutboxItems(db, owner);
    await this.refreshOutboxCounts();

    const token = this.getAccessToken();
    if (token && discardedMutationIds.length > 0) {
      await this.httpClient
        .syncReportAndReconcileConflicts(
          {
            resolvedFromMobile: discardedMutationIds.slice(0, 100).map((cid) => ({
              clientMutationId: cid,
              resolution: "discarded" as const,
            })),
          },
          token,
        )
        .catch(() => {});
    }

    const remainingCounts = getOutboxCounts(db, this.getOwner());
    if (token) {
      try {
        if (remainingCounts.pending === 0 && remainingCounts.conflict === 0) {
          await this.bootstrapAndHydrate();
        } else {
          await this.catchUpDelta();
        }
      } catch {
        const counts = getOutboxCounts(db, this.getOwner());
        this.setState({
          status: counts.conflict > 0 ? "conflict" : "offline",
        });
      }
    }
    this.cleanupUnreferencedLocalPhotos(db, candidateUris);
  }

  async flushOutbox(): Promise<void> {
    const owner = this.getOwner();
    if (this.flushing || !this.getAccessToken() || !owner) return;
    this.flushing = true;

    try {
      const db = await ensureDbReady();
      const items = listPendingOutboxItems(db, owner);
      if (items.length === 0) {
        await this.refreshOutboxCounts();
        const counts = getOutboxCounts(db, this.getOwner());
        if (this.state.status === "syncing") {
          this.setState({
            status: counts.conflict > 0 ? "conflict" : "live",
            lastError: counts.conflict > 0 ? this.state.lastError : null,
          });
        }
        return;
      }

      this.setState({ status: "syncing" });
      let hadNetworkError = false;

      for (const item of items) {
        markOutboxItemState(db, item.id, "processing");
        try {
          const bodyToSend = await this.resolveDeferredProductMedia(db, item);

          await this.httpClient.rawRequest(item.endpoint, {
            method: item.method,
            body: bodyToSend,
            clientMutationId: item.clientMutationId,
            tokenOverride: this.getAccessToken() ?? undefined,
          });

          removeOutboxItem(db, item.id);

          if (item.retryCount > 0 && item.clientMutationId) {
            void this.httpClient
              .syncReportAndReconcileConflicts(
                {
                  resolvedFromMobile: [
                    {
                      clientMutationId: item.clientMutationId,
                      resolution: "applied",
                    },
                  ],
                },
                this.getAccessToken() ?? undefined,
              )
              .catch(() => {});
          }
        } catch (err) {
          if (isRejectedByServer(err)) {
            const normalized = normalizeError(err, {
              fallback: "This queued change could not be synced.",
              context: `SyncEngine.flushConflict:${item.entityType}`,
            });
            markOutboxItemState(db, item.id, "conflict", {
              error: normalized.userMessage,
              incrementRetry: true,
            });
            const alreadyResolvedOnCloud = await this.reportConflictBestEffort(
              db,
              item,
              normalized.userMessage,
              err.status,
            );
            if (!alreadyResolvedOnCloud) {
              this.setState({
                status: "conflict",
                lastError: normalized.userMessage,
              });
            }
            continue;
          }

          hadNetworkError = true;
          const normalized = normalizeError(err, {
            fallback: "Waiting for connection to sync.",
            context: `SyncEngine.flushOffline:${item.entityType}`,
          });
          markOutboxItemState(db, item.id, "pending", {
            error: normalized.userMessage,
            incrementRetry: true,
          });
          this.setState({
            status: "offline",
            lastError: normalized.userMessage,
          });
          break;
        }
      }

      await this.refreshOutboxCounts();
      if (!hadNetworkError) {
        const counts = getOutboxCounts(db, this.getOwner());
        this.setState({
          status: counts.conflict > 0 ? "conflict" : "live",
          lastError: counts.conflict > 0 ? this.state.lastError : null,
        });
      }
    } finally {
      this.flushing = false;
    }
  }

  async catchUpDelta(): Promise<void> {
    if (this.catchingUp || !this.getAccessToken()) return;
    this.catchingUp = true;

    try {
      let hasMore = true;
      while (hasMore) {
        this.missedLiveEvent = false;
        hasMore = (await this.applyNextDeltaPage()) || this.missedLiveEvent;
      }
    } catch (err) {
      if (isSqliteFullError(err)) {
        try {
          await resetDatabaseForCloudSync();
          await setStoredSyncCursor(0);
          this.setState({ lastCursor: 0, lastSyncedAt: null });
          await this.bootstrapAndHydrate();
        } catch (resetErr) {
          this.setState({
            status: "offline",
            lastError: normalizeError(resetErr, {
              fallback: "This phone's storage is full. Free up some space.",
              context: "SyncEngine.storageFull",
            }).userMessage,
          });
        }
        return;
      }
      if (!(err instanceof ApiError && err.status === 401)) {
        const normalized = normalizeError(err, {
          fallback: "Sync is paused while offline.",
          context: "SyncEngine.catchUpDelta",
        });
        this.setState({
          status: "offline",
          lastError: normalized.userMessage,
        });
      }
    } finally {
      this.catchingUp = false;
    }
  }

  /**
   * Fetch and apply one page of store changes, then save the position, so that an
   * interrupted catch-up goes on from there. Returns whether more pages remain.
   */
  private async applyNextDeltaPage(): Promise<boolean> {
    const accessToken = this.getAccessToken() ?? undefined;
    const owner = this.getOwner();
    const uploads = owner
      ? getWaitingUploads(await ensureDbReady(), owner.tenantId)
      : undefined;
    const delta = await this.httpClient.syncDelta(
      this.state.lastCursor,
      accessToken,
      uploads,
    );
    if (delta.resetRequired) {
      await this.bootstrapAndHydrate();
      return false;
    }

    const db = await ensureDbReady();
    const currentUserId = this.getOwner()?.userId ?? null;
    let maxCursor = this.state.lastCursor;
    let needsFullRefresh = false;
    let outboxChangedInDelta = false;
    const removedOutboxPayloads: string[] = [];

    for (const evt of delta.events) {
      const res = applyRemoteSyncEvent(db, evt, currentUserId);
      if (res.requiresRefresh) {
        needsFullRefresh = true;
      }
      if (res.outboxChanged) {
        outboxChangedInDelta = true;
        removedOutboxPayloads.push(...res.removedOutboxPayloads);
      }
      if (evt.cursor > maxCursor) maxCursor = evt.cursor;
      this.onDeltaApplied?.(res, evt);
      this.emit(evt);
    }

    if (outboxChangedInDelta) {
      const candidateUris = removedOutboxPayloads.flatMap((p) =>
        extractLocalPhotoUrisFromOutboxPayload(p),
      );
      this.cleanupUnreferencedLocalPhotos(db, candidateUris);
    }

    if (needsFullRefresh) {
      await this.bootstrapAndHydrate();
      return false;
    }

    await this.reconcileLocalConflictsWithServer(db);

    const latest = Math.max(maxCursor, delta.latestCursor || 0);
    const nowIso = new Date().toISOString();
    setSyncMetaValue(db, "last_sync_cursor", String(latest));
    setSyncMetaValue(db, "last_synced_at", nowIso);
    await setStoredSyncCursor(latest);

    const counts = getOutboxCounts(db, this.getOwner());
    this.setState({
      lastCursor: latest,
      lastSyncedAt: nowIso,
      pendingOutboxCount: counts.pending,
      conflictOutboxCount: counts.conflict,
      heldOutboxCount: counts.heldForOthers,
      status: counts.conflict > 0 ? "conflict" : "live",
      lastError: counts.conflict > 0 ? this.state.lastError : null,
    });
    return delta.hasMore === true;
  }

  private connectStream(): void {
    if (this.destroyed || !this.started) return;
    const token = this.getAccessToken();
    if (!token) return;

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const controller = new AbortController();
    this.abortController = controller;

    const baseUrl = this.httpClient.getResolvedBaseUrl();
    const url = `${baseUrl}/api/mobile/v1/sync/stream?sinceCursor=${this.state.lastCursor}`;

    this.setState({
      status: this.reconnectAttempts > 0 ? "reconnecting" : "connecting",
    });

    void this.runSseStream(url, token, controller);
  }

  private async runSseStream(
    url: string,
    token: string,
    controller: AbortController,
  ): Promise<void> {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        logDevError("SyncEngine.sseHttp", response.status);
        throw new ApiError(
          "Live sync is temporarily unavailable. Reconnecting...",
          response.status,
        );
      }

      const reader = response.body?.getReader?.();
      if (!reader) {
        // React Native JS engines without ReadableStream body: clean delta polling fallback
        this.reconnectAttempts = 0;
        this.setState({ status: "live", lastError: null });
        this.pollTimer = setInterval(() => {
          if (this.started && !this.destroyed) {
            void this.catchUpDelta();
          }
        }, 4000);
        return;
      }

      this.reconnectAttempts = 0;
      this.setState({
        status: this.state.conflictOutboxCount > 0 ? "conflict" : "live",
        lastError: null,
      });

      const decoder = new TextDecoder();
      let buffer = "";

      while (!controller.signal.aborted && !this.destroyed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawFrame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          await this.handleSseFrame(rawFrame);
          boundary = buffer.indexOf("\n\n");
        }
      }

      if (!controller.signal.aborted && !this.destroyed) {
        this.scheduleReconnect();
      }
    } catch (err) {
      if (controller.signal.aborted || this.destroyed) return;
      if (err instanceof ApiError && err.status === 401) return;
      logDevError("SyncEngine.sseStream", err);
      this.setState({
        status: "reconnecting",
        lastError: "Reconnecting to live sync...",
      });
      this.scheduleReconnect();
    }
  }

  private async handleSseFrame(frame: string): Promise<void> {
    const lines = frame.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawJson = dataLines.join("\n");
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "connected") {
      const resetRequired = Boolean(parsed?.resetRequired);
      const latestCursor = Number(parsed?.latestCursor ?? 0);
      if (resetRequired) {
        await this.bootstrapAndHydrate().catch(() => {});
      } else if (latestCursor > this.state.lastCursor) {
        await this.catchUpDelta().catch(() => {});
      } else {
        if (this.state.conflictOutboxCount > 0) {
          await this.reconcileLocalConflictsWithServer().catch(() => {});
        }
        this.setState({
          status: this.state.conflictOutboxCount > 0 ? "conflict" : "live",
          lastError: this.state.conflictOutboxCount > 0 ? this.state.lastError : null,
        });
      }
      return;
    }

    if (eventName === "sync" && parsed) {
      if (this.catchingUp) {
        // Saving this event's position now would skip the pages still to come.
        this.missedLiveEvent = true;
        return;
      }
      if (this.missedLiveEvent) {
        // The catch-up that should have fetched it failed, so start another one.
        await this.catchUpDelta();
        return;
      }
      const evt = parsed as unknown as SyncEventDto;
      const db = await ensureDbReady();
      const res = applyRemoteSyncEvent(
        db,
        evt,
        this.getOwner()?.userId ?? null,
      );
      if (res.removedOutboxPayloads.length > 0) {
        const candidateUris = res.removedOutboxPayloads.flatMap((p) =>
          extractLocalPhotoUrisFromOutboxPayload(p),
        );
        this.cleanupUnreferencedLocalPhotos(db, candidateUris);
      }
      const counts = getOutboxCounts(db, this.getOwner());
      const nextCursor = Math.max(this.state.lastCursor, Number(evt.cursor || 0));
      const nowIso = new Date().toISOString();
      await setStoredSyncCursor(nextCursor);
      this.onDeltaApplied?.(res, evt);
      if (res.requiresRefresh) {
        this.scheduleRefreshFromCloud();
      }
      this.setState(
        {
          lastCursor: nextCursor,
          lastSyncedAt: nowIso,
          pendingOutboxCount: counts.pending,
          conflictOutboxCount: counts.conflict,
          heldOutboxCount: counts.heldForOthers,
          status: counts.conflict > 0 ? "conflict" : "live",
          lastError: counts.conflict > 0 ? this.state.lastError : null,
        },
        evt,
      );
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || !this.started || this.reconnectTimer) return;
    const delay = Math.min(20000, 1500 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && this.started) {
        void this.flushOutbox().catch(() => {});
        void this.catchUpDelta().catch(() => {});
        this.connectStream();
      }
    }, delay);
  }
}
