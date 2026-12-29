import type { CloudSyncState } from "../../shared/types.js";
import {
  getCloudBackupDownloadUrl,
  getGoogleSignInUrl,
} from "../api/client.js";
import { Icon } from "./Icon.js";

export interface SyncConflictBannerProps {
  cloudSync: CloudSyncState | null;
  busy: boolean;
  onUseCloud: () => void;
  onKeepLocal: () => void;
}

function formatStamp(iso: string | null | undefined): string {
  if (!iso) return "Unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SyncConflictBanner({
  cloudSync,
  busy,
  onUseCloud,
  onKeepLocal,
}: SyncConflictBannerProps) {
  if (!cloudSync) return null;

  if (cloudSync.status === "reauth_required") {
    return (
      <div
        className="dc-alert is-warning"
        role="alert"
        data-testid="sync-reauth-banner"
        style={{ marginBottom: 14 }}
      >
        <div className="dc-alert-content">
          <div className="dc-alert-title">
            Google Drive App Backup needs reconnection
          </div>
          <div className="dc-alert-body">
            {cloudSync.lastError ||
              "Your Google authorization expired or was revoked. Sign in again to resume automatic cross-device backups."}
          </div>
        </div>
        <a
          href={getGoogleSignInUrl("/?mode=live", true)}
          className="dc-btn dc-btn-primary dc-btn-sm"
          style={{ textDecoration: "none", flexShrink: 0 }}
        >
          <Icon name="logIn" size={13} />
          Reconnect Google
        </a>
      </div>
    );
  }

  if (cloudSync.status !== "conflict" || !cloudSync.conflict) {
    return null;
  }

  const { conflict } = cloudSync;

  return (
    <div
      className="dc-alert is-warning"
      role="alert"
      data-testid="sync-conflict-banner"
      style={{ marginBottom: 14, alignItems: "flex-start" }}
    >
      <div className="dc-alert-content" style={{ flex: 1 }}>
        <div className="dc-alert-title">
          Cloud Backup Conflict Detected
        </div>
        <div className="dc-alert-body">
          {conflict.reason} Automatic backup is paused until you choose which
          copy to keep.
        </div>
        <div
          className="dc-mono"
          style={{
            marginTop: 6,
            fontSize: 12,
            color: "var(--dc-text-secondary)",
            display: "flex",
            flexWrap: "wrap",
            gap: "6px 16px",
          }}
        >
          <span>
            This device: {conflict.localEntryCount} entries (updated{" "}
            {formatStamp(conflict.localUpdatedAt)})
          </span>
          <span>
            Google Drive (rev {conflict.remoteRevision}):{" "}
            {conflict.remoteEntryCount ?? "?"} entries (updated{" "}
            {formatStamp(conflict.remoteModifiedAt)})
          </span>
        </div>
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          flexShrink: 0,
          alignItems: "center",
        }}
      >
        <a
          href={getCloudBackupDownloadUrl()}
          download
          className="dc-btn dc-btn-quiet dc-btn-sm"
          style={{ textDecoration: "none" }}
          data-testid="conflict-download-local-btn"
        >
          <Icon name="download" size={13} />
          Download Local Copy
        </a>
        <button
          type="button"
          className="dc-btn dc-btn-secondary dc-btn-sm"
          disabled={busy}
          onClick={onKeepLocal}
          data-testid="conflict-keep-local-btn"
        >
          <Icon name="upload" size={13} />
          {busy ? "Working…" : "Overwrite Cloud with Local"}
        </button>
        <button
          type="button"
          className="dc-btn dc-btn-primary dc-btn-sm"
          disabled={busy}
          onClick={onUseCloud}
          data-testid="conflict-use-cloud-btn"
        >
          <Icon name="cloud" size={13} />
          {busy ? "Working…" : "Use Cloud Backup"}
        </button>
      </div>
    </div>
  );
}
