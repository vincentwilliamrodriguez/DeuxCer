/**
 * Main-thread Local-First SQLite-WASM Engine & LWW Sync Coordinator.
 *
 * Manages:
 * - Dedicated Web Worker running `@sqlite.org/sqlite-wasm` (`opfs-sahpool`, FTS5)
 * - `navigator.storage.persist()` protection against Android storage eviction
 * - Offline cold-launch auth/sync profile cache (`localStorage`)
 * - Automatic Last-Write-Wins (LWW) sync on `online`, `visibilitychange`, and
 *   ~15s idle after local writes (coalesced immediate push in local single-DB mode)
 * - Quiet 1-copy rolling safety snapshot (`prev.db` in OPFS + `deuxcer-backup-prev.db.gz` in Drive)
 * - Online heavy-action bridge (`Run NER`, `Sync Daylio Drive Folder`)
 */

import { CLOUD_SYNC_DEBOUNCE_MS } from "../../shared/constants.js";
import { decideLwwSyncAction } from "../../shared/lwwSync.js";
import type {
  ActionableError,
  ApiResult,
  AuthMeResponse,
  AuthUser,
  CloudSyncHeadResponse,
  CloudSyncSnapshotPushResponse,
  CloudSyncState,
  DataMode,
  LocalEngineSyncStatus,
} from "../../shared/types.js";
import { gunzipBytes, gzipBytes, isGzipBytes, isSqliteHeader } from "./compression.js";
import type {
  WorkerRequestMessage,
  WorkerResponseMessage,
  WorkerRpcMethod,
} from "./workerProtocol.js";

const OFFLINE_CACHE_KEY = "deuxcer:offline-state:v1";

export interface OfflineCachedProfile {
  version: 1;
  userId: string | null;
  user: AuthUser | null;
  authRequired: boolean;
  googleOAuthConfigured: boolean;
  hasLocalDb: boolean;
  baseRemoteRevision: number;
  lastSyncedSha256: string | null;
  lastSyncedAt: string | null;
  localUpdatedAt: string | null;
  dirty: boolean;
  pendingEditCount: number;
  hasLocalPrevSnapshot: boolean;
  localPrevSavedAt: string | null;
  hasRemotePrevSnapshot: boolean;
  lastMode: DataMode;
}

export interface LocalSyncToast {
  id: number;
  kind: "info" | "success" | "warning";
  title: string;
  message: string;
}

interface PendingWorkerCall {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

function defaultOfflineCache(): OfflineCachedProfile {
  return {
    version: 1,
    userId: null,
    user: null,
    authRequired: false,
    googleOAuthConfigured: false,
    hasLocalDb: false,
    baseRemoteRevision: 0,
    lastSyncedSha256: null,
    lastSyncedAt: null,
    localUpdatedAt: null,
    dirty: false,
    pendingEditCount: 0,
    hasLocalPrevSnapshot: false,
    localPrevSavedAt: null,
    hasRemotePrevSnapshot: false,
    lastMode: "live",
  };
}

export function readOfflineCache(): OfflineCachedProfile {
  if (typeof window === "undefined") return defaultOfflineCache();
  try {
    const raw = window.localStorage.getItem(OFFLINE_CACHE_KEY);
    if (!raw) return defaultOfflineCache();
    const parsed = JSON.parse(raw) as Partial<OfflineCachedProfile>;
    if (!parsed || parsed.version !== 1) return defaultOfflineCache();
    return {
      ...defaultOfflineCache(),
      ...parsed,
      version: 1,
    };
  } catch {
    return defaultOfflineCache();
  }
}

function writeOfflineCache(next: OfflineCachedProfile): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Storage quota or private browsing restriction; keep in-memory state
  }
}

export function clearOfflineCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(OFFLINE_CACHE_KEY);
  } catch {
    // Ignore
  }
}

export function getBrowserOnlineStatus(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

class LocalFirstEngine {
  private worker: Worker | null = null;
  private reqCounter = 1;
  private readonly pending = new Map<number, PendingWorkerCall>();
  private initPromise: Promise<boolean> | null = null;
  private bootstrapInFlight: Promise<unknown> | null = null;

  private engineReady = false;
  private engineType: "opfs-sahpool" | "server-fallback" = "server-fallback";
  private storagePersisted = false;
  private isOnline = getBrowserOnlineStatus();
  private syncing = false;
  private sessionExpiredOffline = false;
  private lastError: string | null = null;
  private clockSkewMs = 0;

  private cache: OfflineCachedProfile = readOfflineCache();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private syncInFlight: Promise<boolean> | null = null;
  private needsResyncAfterCurrent = false;
  private listenersAttached = false;
  private toastCounter = 1;

  private readonly statusListeners = new Set<
    (status: LocalEngineSyncStatus) => void
  >();
  private readonly toastListeners = new Set<(toast: LocalSyncToast) => void>();
  private readonly dataChangedListeners = new Set<() => void>();
  private readonly cloudSyncListeners = new Set<
    (state: CloudSyncState | null) => void
  >();
  private readonly authRevalidatedListeners = new Set<
    (me: AuthMeResponse) => void
  >();

  public getStatus(): LocalEngineSyncStatus {
    return {
      engineReady: this.engineReady,
      engineType: this.engineType,
      storagePersisted: this.storagePersisted,
      isOnline: this.isOnline,
      syncing: this.syncing,
      dirty: this.cache.dirty,
      pendingEditCount: this.cache.pendingEditCount,
      baseRemoteRevision: this.cache.baseRemoteRevision,
      lastSyncedAt: this.cache.lastSyncedAt,
      localUpdatedAt: this.cache.localUpdatedAt,
      hasLocalPrevSnapshot: this.cache.hasLocalPrevSnapshot,
      localPrevSavedAt: this.cache.localPrevSavedAt,
      hasRemotePrevSnapshot: this.cache.hasRemotePrevSnapshot,
      sessionExpiredOffline: this.sessionExpiredOffline,
      lastError: this.lastError,
    };
  }

  public isLocalPrimaryActive(): boolean {
    return this.engineType === "opfs-sahpool";
  }

  public getCachedProfile(): OfflineCachedProfile {
    return { ...this.cache };
  }

  public subscribeStatus(
    listener: (status: LocalEngineSyncStatus) => void,
  ): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public subscribeToast(listener: (toast: LocalSyncToast) => void): () => void {
    this.toastListeners.add(listener);
    return () => {
      this.toastListeners.delete(listener);
    };
  }

  public subscribeDataChanged(listener: () => void): () => void {
    this.dataChangedListeners.add(listener);
    return () => {
      this.dataChangedListeners.delete(listener);
    };
  }

  public subscribeCloudSync(
    listener: (state: CloudSyncState | null) => void,
  ): () => void {
    this.cloudSyncListeners.add(listener);
    return () => {
      this.cloudSyncListeners.delete(listener);
    };
  }

  public subscribeAuthRevalidated(
    listener: (me: AuthMeResponse) => void,
  ): () => void {
    this.authRevalidatedListeners.add(listener);
    return () => {
      this.authRevalidatedListeners.delete(listener);
    };
  }

  private emitStatus(): void {
    const snap = this.getStatus();
    for (const l of this.statusListeners) {
      l(snap);
    }
  }

  private emitToast(
    kind: LocalSyncToast["kind"],
    title: string,
    message: string,
  ): void {
    const toast: LocalSyncToast = {
      id: this.toastCounter++,
      kind,
      title,
      message,
    };
    for (const l of this.toastListeners) {
      l(toast);
    }
  }

  private emitDataChanged(): void {
    for (const l of this.dataChangedListeners) {
      l();
    }
  }

  private emitCloudSync(state: CloudSyncState | null): void {
    for (const l of this.cloudSyncListeners) {
      l(state);
    }
  }

  private updateCache(patch: Partial<OfflineCachedProfile>): void {
    this.cache = { ...this.cache, ...patch, version: 1 };
    writeOfflineCache(this.cache);
    this.emitStatus();
  }

  private attachBrowserListeners(): void {
    if (this.listenersAttached || typeof window === "undefined") return;
    this.listenersAttached = true;

    window.addEventListener("online", () => {
      this.isOnline = true;
      this.emitStatus();
      if (this.isLocalPrimaryActive()) {
        void this.handleReconnect();
      }
    });

    window.addEventListener("offline", () => {
      this.isOnline = false;
      this.clearDebounceTimer();
      this.emitStatus();
    });

    document.addEventListener("visibilitychange", () => {
      if (
        document.visibilityState === "visible" &&
        this.isOnline &&
        this.isLocalPrimaryActive()
      ) {
        void this.syncNow({ trigger: "visibility" });
      }
    });

    // Release OPFS SyncAccessHandles immediately on reload/navigation so the next
    // page load acquires the OPFS SAHPool without contention. Reset init state
    // so bfcache restoration (`pageshow`) seamlessly restarts the worker.
    window.addEventListener("pagehide", () => {
      if (this.worker) {
        const closedErr: ActionableError = {
          code: "INTERNAL_ERROR",
          title: "Page suspended",
          message: "The local database worker was suspended during navigation.",
          steps: ["Retry the action."],
          httpStatusHint: 500,
        };
        for (const [, waiter] of this.pending.entries()) {
          waiter.reject(closedErr);
        }
        this.pending.clear();
        try {
          this.worker.terminate();
        } catch {
          // Ignore terminate errors
        }
        this.worker = null;
        this.engineReady = false;
        this.initPromise = null;
      }
    });

    window.addEventListener("pageshow", (event: PageTransitionEvent) => {
      if (event.persisted && this.engineType === "opfs-sahpool" && !this.worker) {
        void this.ensureWorkerInitialized();
      }
    });
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private async ensureWorkerInitialized(): Promise<boolean> {
    if (this.engineReady && (this.engineType !== "opfs-sahpool" || this.worker)) {
      return this.engineType === "opfs-sahpool";
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.attachBrowserListeners();

    this.initPromise = (async () => {
      if (
        typeof window === "undefined" ||
        typeof Worker === "undefined" ||
        typeof navigator === "undefined" ||
        !navigator.storage ||
        typeof navigator.storage.getDirectory !== "function"
      ) {
        this.engineType = "server-fallback";
        this.engineReady = true;
        this.emitStatus();
        return false;
      }

      // Request persistent storage on first Live boot to protect OPFS from Android eviction
      if (typeof navigator.storage.persist === "function") {
        try {
          this.storagePersisted = await navigator.storage.persist();
        } catch {
          this.storagePersisted = false;
        }
      }

      try {
        const worker = new Worker(
          new URL("./sqliteWorker.ts", import.meta.url),
          { type: "module" },
        );
        worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
          const msg = event.data;
          const waiter = this.pending.get(msg.id);
          if (!waiter) return;
          this.pending.delete(msg.id);
          if (msg.ok) {
            waiter.resolve(msg.data);
          } else {
            waiter.reject(msg.error);
          }
        };
        worker.onerror = (err) => {
          const failure: ActionableError = {
            code: "INTERNAL_ERROR",
            title: "Local database worker error",
            message: err.message || "SQLite-WASM worker encountered an error.",
            steps: ["Reload the page to restart the local database engine."],
            httpStatusHint: 500,
          };
          for (const [, waiter] of this.pending.entries()) {
            waiter.reject(failure);
          }
          this.pending.clear();
        };

        this.worker = worker;
        const initRes = (await this.sendWorkerRaw("init")) as {
          entryCount: number;
          hasPrevSnapshot: boolean;
        };

        this.engineType = "opfs-sahpool";
        this.engineReady = true;
        this.updateCache({
          hasLocalDb: true,
          hasLocalPrevSnapshot: initRes.hasPrevSnapshot,
        });
        return true;
      } catch {
        // Browser lacks OPFS SAHPool support (e.g., restricted private browsing) -> Part A server fallback
        if (this.worker) {
          this.worker.terminate();
          this.worker = null;
        }
        this.engineType = "server-fallback";
        this.engineReady = true;
        this.emitStatus();
        return false;
      }
    })();

    return this.initPromise;
  }

  private sendWorkerRaw(
    method: WorkerRpcMethod,
    payload?: unknown,
    transfer?: Transferable[],
  ): Promise<unknown> {
    if (!this.worker) {
      return Promise.reject({
        code: "INTERNAL_ERROR",
        title: "Local database worker unavailable",
        message: "SQLite-WASM worker is not running.",
        steps: ["Reload the page and try again."],
        httpStatusHint: 500,
      } satisfies ActionableError);
    }

    const id = this.reqCounter++;
    const msg: WorkerRequestMessage = { id, method, payload };
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (transfer && transfer.length > 0) {
        this.worker!.postMessage(msg, transfer);
      } else {
        this.worker!.postMessage(msg);
      }
    });
  }

  public async waitForBootstrap(): Promise<void> {
    if (this.bootstrapInFlight) {
      await this.bootstrapInFlight.catch(() => {});
    }
  }

  /**
   * Immediately boots the OPFS SQLite-WASM worker from cached profile data
   * with zero network requests so local tasks render at 0 ms on reopen.
   */
  public async bootLocalFromCache(): Promise<{
    ready: boolean;
    offlineAuthMe: AuthMeResponse | null;
  }> {
    this.isOnline = getBrowserOnlineStatus();
    this.cache = readOfflineCache();
    const canBoot =
      this.cache.hasLocalDb &&
      (!this.cache.authRequired || Boolean(this.cache.user));
    if (!canBoot) {
      return { ready: false, offlineAuthMe: null };
    }

    const opfsOk = await this.ensureWorkerInitialized();
    if (!opfsOk) {
      return { ready: false, offlineAuthMe: null };
    }

    const syntheticAuth: AuthMeResponse = {
      authenticated: true,
      authRequired: this.cache.authRequired,
      googleOAuthConfigured: this.cache.googleOAuthConfigured,
      user: this.cache.user,
      cloudSync: this.cache.authRequired
        ? {
            status: this.cache.dirty ? "dirty" : "synced",
            enabled: true,
            dirty: this.cache.dirty,
            pendingChanges: this.cache.dirty,
            lastSyncedAt: this.cache.lastSyncedAt,
            lastPulledAt: this.cache.lastSyncedAt,
            lastPushedAt: this.cache.lastSyncedAt,
            localRevision:
              this.cache.baseRemoteRevision + (this.cache.dirty ? 1 : 0),
            remoteRevision: this.cache.baseRemoteRevision || null,
            remoteModifiedAt: this.cache.lastSyncedAt,
            remoteSizeBytes: null,
            conflict: null,
            lastError: null,
          }
        : null,
      legacyLocalDbAvailable: false,
      localDevHandoffAvailable: false,
    };
    this.emitStatus();
    return { ready: true, offlineAuthMe: syntheticAuth };
  }

  /**
   * Boots the local-first OPFS SQLite-WASM engine after `/api/auth/me`
   * (or from cached offline profile when launching in Airplane Mode).
   */
  public async bootstrap(options: {
    authMe: AuthMeResponse | null;
    offlineBoot: boolean;
  }): Promise<{
    ready: boolean;
    engineType: "opfs-sahpool" | "server-fallback";
    offlineAuthMe: AuthMeResponse | null;
  }> {
    const p = this.runBootstrap(options);
    this.bootstrapInFlight = p;
    try {
      return await p;
    } finally {
      if (this.bootstrapInFlight === p) {
        this.bootstrapInFlight = null;
      }
    }
  }

  private async runBootstrap(options: {
    authMe: AuthMeResponse | null;
    offlineBoot: boolean;
  }): Promise<{
    ready: boolean;
    engineType: "opfs-sahpool" | "server-fallback";
    offlineAuthMe: AuthMeResponse | null;
  }> {
    this.isOnline = getBrowserOnlineStatus();
    this.cache = readOfflineCache();

    // Case 1: Cold launch offline (fetchAuthMe failed due to network)
    if (options.offlineBoot || !options.authMe) {
      const canBootOfflineLive =
        this.cache.hasLocalDb &&
        (!this.cache.authRequired || Boolean(this.cache.user));

      if (!canBootOfflineLive) {
        this.emitStatus();
        return {
          ready: false,
          engineType: "server-fallback",
          offlineAuthMe: null,
        };
      }

      const opfsOk = await this.ensureWorkerInitialized();
      if (!opfsOk) {
        return {
          ready: false,
          engineType: "server-fallback",
          offlineAuthMe: null,
        };
      }

      const syntheticAuth: AuthMeResponse = {
        authenticated: true,
        authRequired: this.cache.authRequired,
        googleOAuthConfigured: this.cache.googleOAuthConfigured,
        user: this.cache.user,
        cloudSync: this.cache.authRequired
          ? {
              status: this.cache.dirty ? "dirty" : "synced",
              enabled: true,
              dirty: this.cache.dirty,
              pendingChanges: this.cache.dirty,
              lastSyncedAt: this.cache.lastSyncedAt,
              lastPulledAt: this.cache.lastSyncedAt,
              lastPushedAt: this.cache.lastSyncedAt,
              localRevision: this.cache.baseRemoteRevision + (this.cache.dirty ? 1 : 0),
              remoteRevision: this.cache.baseRemoteRevision || null,
              remoteModifiedAt: this.cache.lastSyncedAt,
              remoteSizeBytes: null,
              conflict: null,
              lastError: null,
            }
          : null,
        legacyLocalDbAvailable: false,
        localDevHandoffAvailable: false,
      };
      this.emitStatus();
      return {
        ready: true,
        engineType: "opfs-sahpool",
        offlineAuthMe: syntheticAuth,
      };
    }

    // Case 2: Online boot with valid `/api/auth/me`
    const me = options.authMe;
    if (me.authRequired && !me.authenticated) {
      // Signed out (or session expired online)
      // If we have unsynced offline edits cached for a previous user, preserve OPFS until they sign back in!
      if (this.cache.dirty && this.cache.pendingEditCount > 0 && this.cache.user) {
        this.sessionExpiredOffline = true;
        this.emitStatus();
        this.emitToast(
          "warning",
          "Sign in to sync offline edits",
          `Your session expired while offline. ${this.cache.pendingEditCount} edit${this.cache.pendingEditCount === 1 ? " is" : "s are"} safely preserved on this device until you sign back in.`,
        );
      }
      return {
        ready: false,
        engineType: this.engineType,
        offlineAuthMe: null,
      };
    }

    this.sessionExpiredOffline = false;
    const activeUserId = me.authRequired ? (me.user?.id ?? null) : "local";

    const opfsOk = await this.ensureWorkerInitialized();
    if (!opfsOk) {
      return {
        ready: true,
        engineType: "server-fallback",
        offlineAuthMe: null,
      };
    }

    const hadLocalDbForSameUser =
      this.cache.hasLocalDb &&
      (!this.cache.userId ||
        !activeUserId ||
        this.cache.userId === activeUserId);

    // Strict tenant isolation in OPFS: if a different Google user signed in on
    // the same browser, wipe the previous user's OPFS DB before pulling theirs.
    if (
      this.cache.userId &&
      activeUserId &&
      this.cache.userId !== activeUserId
    ) {
      await this.sendWorkerRaw("wipeAll");
      this.updateCache({
        userId: activeUserId,
        user: me.user,
        authRequired: me.authRequired,
        googleOAuthConfigured: me.googleOAuthConfigured,
        hasLocalDb: false,
        baseRemoteRevision: 0,
        lastSyncedSha256: null,
        lastSyncedAt: null,
        localUpdatedAt: null,
        dirty: false,
        pendingEditCount: 0,
        hasLocalPrevSnapshot: false,
        localPrevSavedAt: null,
        hasRemotePrevSnapshot: false,
      });
    } else {
      this.updateCache({
        userId: activeUserId,
        user: me.user,
        authRequired: me.authRequired,
        googleOAuthConfigured: me.googleOAuthConfigured,
      });
    }

    // When this browser already has a cached OPFS DB for the current user,
    // render local data immediately and reconcile with cloud in the background.
    // Fresh contexts / switched accounts still wait for the initial pull.
    if (this.isOnline) {
      if (hadLocalDbForSameUser) {
        void this.syncNow({ trigger: "boot" });
      } else {
        await this.syncNow({ trigger: "boot" });
      }
    }

    return {
      ready: true,
      engineType: "opfs-sahpool",
      offlineAuthMe: null,
    };
  }

  public async executeRpc<T>(
    method: WorkerRpcMethod,
    payload?: unknown,
    options: { isMutation?: boolean } = {},
  ): Promise<T> {
    if (this.bootstrapInFlight) {
      await this.bootstrapInFlight.catch(() => {});
    }
    if (this.engineType === "opfs-sahpool" && !this.worker) {
      await this.ensureWorkerInitialized();
    }
    if (!this.isLocalPrimaryActive()) {
      throw {
        code: "INTERNAL_ERROR",
        title: "Local database unavailable",
        message: "OPFS SQLite-WASM engine is not active.",
        steps: ["Reload the page."],
        httpStatusHint: 500,
      } satisfies ActionableError;
    }

    const result = (await this.sendWorkerRaw(method, payload)) as T;

    if (options.isMutation) {
      const nowIso = new Date().toISOString();
      this.updateCache({
        hasLocalDb: true,
        dirty: true,
        pendingEditCount: this.cache.pendingEditCount + 1,
        localUpdatedAt: nowIso,
      });
      if (!this.cache.authRequired && this.isOnline && !this.sessionExpiredOffline) {
        // Local single-DB mode (no Drive quota): flush to local server before
        // resolving so rapid page closes or fresh contexts never miss a write.
        await this.syncNow({ trigger: "idle" });
      } else {
        this.scheduleSyncAfterMutation();
      }
    }

    return result;
  }

  private scheduleSyncAfterMutation(): void {
    this.clearDebounceTimer();
    if (!this.isOnline || this.sessionExpiredOffline) {
      return;
    }

    // Cloud/Drive auth mode uses ~15s idle debounce (PRD FR-PWA-05).
    // Local single-DB mode (`authRequired === false`) has no Drive quota,
    // so it pushes immediately (coalesced) to keep local server DB hot.
    const delayMs = this.cache.authRequired ? CLOUD_SYNC_DEBOUNCE_MS : 25;

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow({ trigger: "idle" });
    }, delayMs);
  }

  private async handleReconnect(): Promise<void> {
    if (!this.isOnline || !this.isLocalPrimaryActive()) return;

    // Quietly re-validate `/api/auth/me` on reconnect without wiping OPFS
    try {
      const res = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (res.ok) {
        const env = (await res.json()) as ApiResult<AuthMeResponse>;
        if (env.ok) {
          const me = env.data;
          for (const listener of this.authRevalidatedListeners) {
            listener(me);
          }
          if (me.authRequired && !me.authenticated) {
            // Preserve all offline edits safely in OPFS until the user signs back in!
            this.sessionExpiredOffline = true;
            this.emitStatus();
            if (this.cache.dirty) {
              this.emitToast(
                "warning",
                "Sign in to sync offline edits",
                `Your session expired while offline. ${this.cache.pendingEditCount} edit${this.cache.pendingEditCount === 1 ? " is" : "s are"} safely preserved on this device until you sign back in.`,
              );
            }
            return;
          }
          this.sessionExpiredOffline = false;
          this.updateCache({
            user: me.user,
            userId: me.authRequired ? (me.user?.id ?? null) : "local",
            authRequired: me.authRequired,
            googleOAuthConfigured: me.googleOAuthConfigured,
          });
        }
      }
    } catch {
      // Still flaky network; retry on next online/visibility event
      return;
    }

    await this.syncNow({ trigger: "online" });
  }

  /**
   * Executes Last-Write-Wins (LWW) synchronization between local OPFS and Railway/Drive.
   * Safe to call concurrently — serializes overlapping sync requests.
   */
  public async syncNow(options: {
    forcePush?: boolean;
    forcePull?: boolean;
    trigger?: "boot" | "idle" | "online" | "visibility" | "manual" | "bridge";
  } = {}): Promise<boolean> {
    if (!this.isLocalPrimaryActive() || !this.isOnline) {
      return false;
    }
    if (this.sessionExpiredOffline) {
      return false;
    }

    if (this.syncInFlight) {
      if (options.trigger === "idle" && !this.cache.authRequired) {
        // Wait for the in-flight sync to finish, then run a fresh pass for this write
        while (this.syncInFlight) {
          await this.syncInFlight.catch(() => {});
        }
      } else {
        this.needsResyncAfterCurrent = true;
        return this.syncInFlight;
      }
    }

    const run = async (): Promise<boolean> => {
      this.clearDebounceTimer();
      this.syncing = true;
      this.lastError = null;
      this.emitStatus();

      try {
        if (!this.worker) {
          const ok = await this.ensureWorkerInitialized();
          if (!ok) return false;
        }
        const stats = (await this.sendWorkerRaw("getDbStats")) as {
          entryCount: number;
          hasPrevSnapshot: boolean;
        };

        // 1. Fetch lightweight remote head metadata + server clock
        const clientNowMs = Date.now();
        const headRes = await fetch(
          `/api/deuxcer/cloud-sync/head?checkRemote=${options.trigger === "idle" ? "0" : "1"}`,
          { credentials: "same-origin" },
        );
        if (headRes.status === 401) {
          this.sessionExpiredOffline = true;
          this.emitStatus();
          return false;
        }
        if (!headRes.ok) {
          throw new Error(`Sync head check failed (HTTP ${headRes.status}).`);
        }
        const headEnv = (await headRes.json()) as ApiResult<CloudSyncHeadResponse>;
        if (!headEnv.ok) {
          throw new Error(headEnv.error.message);
        }
        const head = headEnv.data;

        const serverMs = Date.parse(head.serverTime);
        if (Number.isFinite(serverMs)) {
          this.clockSkewMs = serverMs - clientNowMs;
        }

        if (head.syncState) {
          this.emitCloudSync(head.syncState);
        }

        this.updateCache({
          hasLocalPrevSnapshot: stats.hasPrevSnapshot,
          hasRemotePrevSnapshot: head.hasRemotePrev,
        });

        // 2. Decide sync action using pure LWW arbitrator
        const hasMeaningfulLocalDb =
          this.cache.dirty ||
          this.cache.baseRemoteRevision > 0 ||
          stats.entryCount > 0;

        let action: "noop" | "push" | "pull" | "push_lww" | "pull_lww";
        let saveLocalPrev = false;
        let toastMessage: string | null = null;

        if (options.forcePush) {
          action = "push";
        } else if (options.forcePull) {
          action = head.exists ? "pull" : "noop";
          saveLocalPrev = hasMeaningfulLocalDb;
        } else {
          const decision = decideLwwSyncAction({
            hasLocalDb: hasMeaningfulLocalDb,
            localDirty: this.cache.dirty,
            localEntryCount: stats.entryCount,
            localUpdatedAt: this.cache.localUpdatedAt,
            baseRemoteRevision: this.cache.baseRemoteRevision,
            localSyncedSha256: this.cache.lastSyncedSha256,
            remoteExists: head.exists,
            remoteRevision: head.revision,
            remoteUpdatedAt: head.updatedAt,
            remoteSha256: head.sha256,
            clockSkewMs: this.clockSkewMs,
          });
          action = decision.action;
          saveLocalPrev = decision.saveLocalPrev;
          toastMessage = decision.toastMessage;
        }

        if (action === "noop") {
          if (head.exists && head.revision > 0) {
            this.updateCache({
              baseRemoteRevision: head.revision,
              lastSyncedSha256: head.sha256 ?? this.cache.lastSyncedSha256,
              lastSyncedAt: head.updatedAt ?? this.cache.lastSyncedAt,
              dirty: false,
              pendingEditCount: 0,
            });
          }
          return true;
        }

        // 3. Execute Pull (fast-forward or LWW remote-newer)
        if (action === "pull" || action === "pull_lww") {
          const pulled = await this.pullSnapshotFromServer({
            saveLocalPrev,
          });
          if (pulled && toastMessage) {
            this.emitToast(
              "info",
              toastMessage,
              "A newer version from another device was applied. Your previous local copy was saved in Settings → Sync & Account.",
            );
          }
          return pulled;
        }

        // 4. Execute Push (fast-forward or LWW local-newer)
        const prePushEditCount = this.cache.pendingEditCount;
        const exported = (await this.sendWorkerRaw("exportRawDb")) as {
          bytes: Uint8Array;
          entryCount: number;
        };
        const gzBytes = await gzipBytes(exported.bytes);

        const pushUpdatedAt = this.cache.localUpdatedAt
          ? new Date(
              Date.parse(this.cache.localUpdatedAt) + this.clockSkewMs,
            ).toISOString()
          : new Date().toISOString();

        const pushPayload = new Uint8Array(gzBytes.byteLength);
        pushPayload.set(gzBytes);

        const pushRes = await fetch("/api/deuxcer/cloud-sync/snapshot", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/gzip",
            "X-DeuxCer-Client-Updated-At": pushUpdatedAt,
            "X-DeuxCer-Base-Revision": String(this.cache.baseRemoteRevision),
            "X-DeuxCer-Sync-Mode": options.forcePush ? "force" : "lww",
          },
          body: new Blob([pushPayload], { type: "application/gzip" }),
        });

        if (pushRes.status === 401) {
          this.sessionExpiredOffline = true;
          this.emitStatus();
          return false;
        }
        if (!pushRes.ok) {
          const errText = await pushRes.text().catch(() => "");
          throw new Error(
            `Snapshot push failed (HTTP ${pushRes.status}): ${errText.slice(0, 160)}`,
          );
        }

        const pushEnv = (await pushRes.json()) as ApiResult<CloudSyncSnapshotPushResponse>;
        if (!pushEnv.ok) {
          throw new Error(pushEnv.error.message);
        }

        const pushData = pushEnv.data;
        if (pushData.syncState) {
          this.emitCloudSync(pushData.syncState);
        }

        // Server LWW detected a strictly newer remote copy that landed mid-flight -> pull it & keep local prev.db!
        if (pushData.winner === "remote") {
          const pulled = await this.pullSnapshotFromServer({
            saveLocalPrev: true,
          });
          if (pulled) {
            this.emitToast(
              "info",
              "Synced — newer copy applied",
              "A newer version from another device was applied. Your previous local copy was saved in Settings → Sync & Account.",
            );
          }
          return pulled;
        }

        const editedMidFlight = this.cache.pendingEditCount > prePushEditCount;
        const remainingEdits = Math.max(
          0,
          this.cache.pendingEditCount - prePushEditCount,
        );

        this.updateCache({
          hasLocalDb: true,
          baseRemoteRevision: pushData.revision,
          lastSyncedSha256: pushData.sha256,
          lastSyncedAt: pushData.updatedAt,
          dirty: editedMidFlight,
          pendingEditCount: remainingEdits,
          hasRemotePrevSnapshot:
            this.cache.hasRemotePrevSnapshot || pushData.prevSnapshotSaved,
        });

        if (pushData.isLwwOverride || toastMessage) {
          this.emitToast(
            "info",
            "Synced — newer copy applied",
            "Your newer edits were synced. The previous cloud snapshot was saved as a recovery copy in Settings → Sync & Account.",
          );
        }

        if (editedMidFlight) {
          this.needsResyncAfterCurrent = true;
        }
        return true;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.emitStatus();
        return false;
      } finally {
        this.syncing = false;
        this.emitStatus();
      }
    };

    this.syncInFlight = run().finally(() => {
      this.syncInFlight = null;
      if (this.needsResyncAfterCurrent && this.isOnline && !this.sessionExpiredOffline) {
        this.needsResyncAfterCurrent = false;
        void this.syncNow({ trigger: "idle" });
      }
    });

    return this.syncInFlight;
  }

  public async pullSnapshotFromServer(options: {
    saveLocalPrev?: boolean;
  } = {}): Promise<boolean> {
    if (!this.isLocalPrimaryActive()) return false;

    const res = await fetch("/api/deuxcer/cloud-sync/snapshot", {
      credentials: "same-origin",
    });
    if (!res.ok) {
      throw new Error(`Snapshot download failed (HTTP ${res.status}).`);
    }

    const revHeader = Number.parseInt(
      res.headers.get("X-DeuxCer-Revision") ?? "0",
      10,
    );
    const updatedAt = res.headers.get("X-DeuxCer-Updated-At");
    const sha256 = res.headers.get("X-DeuxCer-Sha256");
    const hasPrevHeader = res.headers.get("X-DeuxCer-Has-Prev") === "1";

    const gzBuf = new Uint8Array(await res.arrayBuffer());
    const rawSqlite = isGzipBytes(gzBuf) ? await gunzipBytes(gzBuf) : gzBuf;

    const imported = (await this.sendWorkerRaw(
      "importRawDb",
      {
        bytes: rawSqlite,
        savePrevCopy: Boolean(options.saveLocalPrev),
      },
      [rawSqlite.buffer],
    )) as {
      entryCount: number;
      hasPrevSnapshot: boolean;
      prevSavedAt: string | null;
    };

    this.updateCache({
      hasLocalDb: true,
      baseRemoteRevision: Number.isFinite(revHeader) ? revHeader : 0,
      lastSyncedSha256: sha256,
      lastSyncedAt: updatedAt ?? new Date().toISOString(),
      dirty: false,
      pendingEditCount: 0,
      hasLocalPrevSnapshot: imported.hasPrevSnapshot,
      localPrevSavedAt:
        imported.prevSavedAt ?? this.cache.localPrevSavedAt,
      hasRemotePrevSnapshot:
        this.cache.hasRemotePrevSnapshot || hasPrevHeader,
    });

    this.emitDataChanged();
    return true;
  }

  /**
   * Online Heavy-Action Bridge Step 1:
   * Before invoking server-side ONNX NER or Daylio Drive CSV fetch,
   * verify connectivity and flush any pending OPFS writes.
   */
  public async flushBeforeHeavyAction(actionLabel: string): Promise<void> {
    if (!this.isOnline) {
      throw {
        code: "SOURCE_UNREACHABLE",
        title: `${actionLabel} requires internet`,
        message: `${actionLabel} runs online on the server and is unavailable while offline.`,
        steps: ["Reconnect to the internet and try again."],
        httpStatusHint: 503,
      } satisfies ActionableError;
    }
    if (!this.isLocalPrimaryActive()) return;
    if (this.cache.dirty || this.syncInFlight) {
      await this.syncNow({ trigger: "bridge", forcePush: false });
    }
  }

  /**
   * Online Heavy-Action Bridge Step 3:
   * Pull the server's updated SQLite snapshot back into OPFS after a server-side
   * job (`ner_extract`) or Drive CSV fetch / cloud restore completes.
   */
  public async pullAfterHeavyAction(): Promise<void> {
    if (!this.isLocalPrimaryActive() || !this.isOnline) return;
    await this.pullSnapshotFromServer({ saveLocalPrev: false });
  }

  /**
   * Exports a `.db.gz` backup directly from OPFS (works 100% offline!).
   */
  public async exportLocalBackupGz(): Promise<{
    blob: Blob;
    filename: string;
    entryCount: number;
  }> {
    const exported = (await this.sendWorkerRaw("exportRawDb")) as {
      bytes: Uint8Array;
      entryCount: number;
    };
    const gzBytes = await gzipBytes(exported.bytes);
    const copy = new Uint8Array(gzBytes.byteLength);
    copy.set(gzBytes);
    const dateStr = new Date().toISOString().slice(0, 10);
    return {
      blob: new Blob([copy], { type: "application/gzip" }),
      filename: `deuxcer-backup-${dateStr}.db.gz`,
      entryCount: exported.entryCount,
    };
  }

  /**
   * Restores a user-selected `.db` or `.db.gz` file directly into OPFS
   * (works 100% offline!), saving the previous OPFS copy to `prev.db` first.
   */
  public async restoreLocalBackupFile(file: File): Promise<{
    entryCount: number;
    message: string;
  }> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let rawSqlite: Uint8Array;
    if (isGzipBytes(buf)) {
      try {
        rawSqlite = await gunzipBytes(buf);
      } catch {
        throw {
          code: "BAD_REQUEST",
          title: "Corrupt gzip backup",
          message: "Could not decompress the .db.gz backup archive.",
          steps: ["Select a valid DeuxCer .db or .db.gz backup file and retry."],
          httpStatusHint: 400,
        } satisfies ActionableError;
      }
    } else {
      rawSqlite = buf;
    }

    if (!isSqliteHeader(rawSqlite)) {
      throw {
        code: "BAD_REQUEST",
        title: "Invalid SQLite database file",
        message: "The file is not a valid SQLite 3 database (.db or .db.gz).",
        steps: ["Select a valid DeuxCer .db or .db.gz backup file and retry."],
        httpStatusHint: 400,
      } satisfies ActionableError;
    }

    const imported = (await this.sendWorkerRaw(
      "importRawDb",
      {
        bytes: rawSqlite,
        savePrevCopy: true,
      },
      [rawSqlite.buffer],
    )) as {
      entryCount: number;
      hasPrevSnapshot: boolean;
      prevSavedAt: string | null;
    };

    const nowIso = new Date().toISOString();
    this.updateCache({
      hasLocalDb: true,
      dirty: true,
      pendingEditCount: this.cache.pendingEditCount + 1,
      localUpdatedAt: nowIso,
      hasLocalPrevSnapshot: imported.hasPrevSnapshot,
      localPrevSavedAt: imported.prevSavedAt ?? nowIso,
    });

    if (!this.cache.authRequired && this.isOnline && !this.sessionExpiredOffline) {
      await this.syncNow({ trigger: "idle" });
    } else {
      this.scheduleSyncAfterMutation();
    }
    this.emitDataChanged();

    return {
      entryCount: imported.entryCount,
      message: `Restored backup (${imported.entryCount} entries) into local storage.`,
    };
  }

  /**
   * Recovers the 1-copy rolling previous safety snapshot (`prev.db` in OPFS
   * offline/online, or `deuxcer-backup-prev.db.gz` from Drive when online).
   */
  public async recoverPreviousSnapshot(): Promise<{
    entryCount: number;
    source: "opfs" | "cloud";
    message: string;
  }> {
    if (this.isLocalPrimaryActive()) {
      const check = (await this.sendWorkerRaw("hasPrevSnapshot")) as {
        hasPrevSnapshot: boolean;
      };

      if (check.hasPrevSnapshot) {
        const res = (await this.sendWorkerRaw("restorePrevSnapshot")) as {
          entryCount: number;
          hasPrevSnapshot: boolean;
        };
        const nowIso = new Date().toISOString();
        this.updateCache({
          dirty: true,
          pendingEditCount: this.cache.pendingEditCount + 1,
          localUpdatedAt: nowIso,
          hasLocalPrevSnapshot: res.hasPrevSnapshot,
          localPrevSavedAt: nowIso,
        });
        if (!this.cache.authRequired && this.isOnline && !this.sessionExpiredOffline) {
          await this.syncNow({ trigger: "idle" });
        } else {
          this.scheduleSyncAfterMutation();
        }
        this.emitDataChanged();
        return {
          entryCount: res.entryCount,
          source: "opfs",
          message: `Recovered previous local snapshot (${res.entryCount} entries).`,
        };
      }
    }

    if (!this.isOnline) {
      throw {
        code: "NOT_FOUND",
        title: "No local previous snapshot",
        message:
          "No previous local snapshot (prev.db) is stored on this device, and cloud recovery requires an internet connection.",
        steps: ["Reconnect to the internet to check for a Google Drive previous snapshot."],
        httpStatusHint: 404,
      } satisfies ActionableError;
    }

    // Online fallback: download `deuxcer-backup-prev.db.gz` from Railway/Drive
    const res = await fetch("/api/deuxcer/cloud-sync/prev-snapshot", {
      credentials: "same-origin",
    });
    if (!res.ok) {
      throw {
        code: "NOT_FOUND",
        title: "No previous snapshot available",
        message: "No rolling previous safety snapshot was found.",
        steps: ["Previous snapshots are automatically saved before overwriting diverged copies."],
        httpStatusHint: res.status,
      } satisfies ActionableError;
    }

    const gzBuf = new Uint8Array(await res.arrayBuffer());
    const rawSqlite = isGzipBytes(gzBuf) ? await gunzipBytes(gzBuf) : gzBuf;

    if (this.isLocalPrimaryActive()) {
      const imported = (await this.sendWorkerRaw(
        "importRawDb",
        {
          bytes: rawSqlite,
          savePrevCopy: true,
        },
        [rawSqlite.buffer],
      )) as {
        entryCount: number;
        hasPrevSnapshot: boolean;
        prevSavedAt: string | null;
      };
      const nowIso = new Date().toISOString();
      this.updateCache({
        dirty: true,
        pendingEditCount: this.cache.pendingEditCount + 1,
        localUpdatedAt: nowIso,
        hasLocalPrevSnapshot: imported.hasPrevSnapshot,
        localPrevSavedAt: imported.prevSavedAt ?? nowIso,
      });
      this.scheduleSyncAfterMutation();
      this.emitDataChanged();
      return {
        entryCount: imported.entryCount,
        source: "cloud",
        message: `Recovered previous cloud snapshot (${imported.entryCount} entries).`,
      };
    }

    // Server-fallback mode
    const recRes = await fetch("/api/deuxcer/cloud-sync/recover-prev", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const env = (await recRes.json()) as ApiResult<{
      importedEntries?: number;
      message: string;
    }>;
    if (!env.ok) {
      throw env.error;
    }
    this.emitDataChanged();
    return {
      entryCount: env.data.importedEntries ?? 0,
      source: "cloud",
      message: env.data.message,
    };
  }

  /**
   * Explicitly wipes local OPFS DB and offline auth cache on user Sign Out
   * so another account signing in on the same device has strict isolation.
   */
  public async onSignOutClearLocal(): Promise<void> {
    this.clearDebounceTimer();
    this.sessionExpiredOffline = false;
    if (this.isLocalPrimaryActive()) {
      try {
        await this.sendWorkerRaw("wipeAll");
      } catch {
        // Best-effort wipe
      }
    }
    clearOfflineCache();
    this.cache = defaultOfflineCache();
    this.emitStatus();
  }
}

export const localEngine = new LocalFirstEngine();
