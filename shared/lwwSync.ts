/**
 * Pure Last-Write-Wins (LWW) synchronization arbitrator with 1-copy rolling
 * safety snapshot guidance. Shared between browser OPFS sync engine,
 * server LWW snapshot endpoint, and unit tests.
 */

export interface LwwSyncInput {
  hasLocalDb: boolean;
  localDirty: boolean;
  localEntryCount?: number;
  localUpdatedAt: string | null;
  baseRemoteRevision: number;
  localSyncedSha256: string | null;
  remoteExists: boolean;
  remoteRevision: number;
  remoteUpdatedAt: string | null;
  remoteSha256: string | null;
  /**
   * Optional clock skew offset (`serverTimeMs - clientTimeMs`) so local
   * wall-clock timestamps are compared in the server's clock frame.
   */
  clockSkewMs?: number;
}

export type LwwSyncAction =
  | "noop"
  | "push"
  | "pull"
  | "push_lww"
  | "pull_lww";

export interface LwwSyncDecision {
  action: LwwSyncAction;
  winner: "local" | "remote" | "none";
  isLwwOverride: boolean;
  saveLocalPrev: boolean;
  saveRemotePrev: boolean;
  reason:
    | "both_empty"
    | "up_to_date"
    | "initial_push"
    | "initial_pull"
    | "local_fast_forward"
    | "remote_fast_forward"
    | "lww_local_newer"
    | "lww_remote_newer";
  toastMessage: string | null;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

export function decideLwwSyncAction(input: LwwSyncInput): LwwSyncDecision {
  const remoteRev = Math.max(0, Math.floor(input.remoteRevision || 0));
  const baseRev = Math.max(0, Math.floor(input.baseRemoteRevision || 0));
  const hasRemote = input.remoteExists && (remoteRev > 0 || Boolean(input.remoteSha256));

  // 1. No remote snapshot exists yet
  if (!hasRemote) {
    if (
      input.hasLocalDb &&
      (input.localDirty || (input.localEntryCount ?? 0) > 0)
    ) {
      return {
        action: "push",
        winner: "local",
        isLwwOverride: false,
        saveLocalPrev: false,
        saveRemotePrev: false,
        reason: "initial_push",
        toastMessage: null,
      };
    }
    return {
      action: "noop",
      winner: "none",
      isLwwOverride: false,
      saveLocalPrev: false,
      saveRemotePrev: false,
      reason: "both_empty",
      toastMessage: null,
    };
  }

  // 2. Fresh device with no local DB yet -> pull immediately
  if (!input.hasLocalDb) {
    return {
      action: "pull",
      winner: "remote",
      isLwwOverride: false,
      saveLocalPrev: false,
      saveRemotePrev: false,
      reason: "initial_pull",
      toastMessage: null,
    };
  }

  const sameSha =
    Boolean(input.localSyncedSha256) &&
    Boolean(input.remoteSha256) &&
    input.localSyncedSha256 === input.remoteSha256;

  // 3. Clean local copy
  if (!input.localDirty) {
    if (baseRev === remoteRev && (sameSha || !input.remoteSha256)) {
      return {
        action: "noop",
        winner: "none",
        isLwwOverride: false,
        saveLocalPrev: false,
        saveRemotePrev: false,
        reason: "up_to_date",
        toastMessage: null,
      };
    }
    return {
      action: "pull",
      winner: "remote",
      isLwwOverride: false,
      saveLocalPrev: false,
      saveRemotePrev: false,
      reason: "remote_fast_forward",
      toastMessage: null,
    };
  }

  // 4. Local is dirty, remote has NOT moved ahead since last sync -> clean fast-forward push
  const remoteMovedAhead =
    remoteRev > baseRev ||
    (baseRev === 0 && hasRemote) ||
    (Boolean(input.localSyncedSha256) &&
      Boolean(input.remoteSha256) &&
      !sameSha);

  if (!remoteMovedAhead) {
    return {
      action: "push",
      winner: "local",
      isLwwOverride: false,
      saveLocalPrev: false,
      saveRemotePrev: false,
      reason: "local_fast_forward",
      toastMessage: null,
    };
  }

  // 5. Diverged! Both local and remote changed -> automatic Last-Write-Wins (LWW)
  const skew = Number.isFinite(input.clockSkewMs) ? (input.clockSkewMs ?? 0) : 0;
  const rawLocalMs = parseIsoMs(input.localUpdatedAt);
  const normalizedLocalMs = Number.isFinite(rawLocalMs) ? rawLocalMs + skew : Number.NaN;
  const remoteMs = parseIsoMs(input.remoteUpdatedAt);

  const remoteIsNewer =
    Number.isFinite(remoteMs) &&
    (!Number.isFinite(normalizedLocalMs) || remoteMs > normalizedLocalMs);

  if (remoteIsNewer) {
    return {
      action: "pull_lww",
      winner: "remote",
      isLwwOverride: true,
      saveLocalPrev: true,
      saveRemotePrev: false,
      reason: "lww_remote_newer",
      toastMessage: "Synced — newer copy applied",
    };
  }

  return {
    action: "push_lww",
    winner: "local",
    isLwwOverride: true,
    saveLocalPrev: false,
    saveRemotePrev: true,
    reason: "lww_local_newer",
    toastMessage: "Synced — newer copy applied",
  };
}
