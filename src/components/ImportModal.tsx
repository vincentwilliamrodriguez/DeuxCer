import { Fragment, useEffect, useRef, useState } from "react";
import type {
  ActionableError,
  ConfigPublicState,
  DataMode,
  ImportRunRecord,
} from "../../shared/types.js";
import { MAX_UPLOAD_BYTES } from "../../shared/constants.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { Icon } from "./Icon.js";

export interface ImportModalProps {
  open: boolean;
  mode: DataMode;
  config: ConfigPublicState | null;
  history: ImportRunRecord[];
  historyLoading: boolean;
  activeRun: ImportRunRecord | null;
  busyAction: "upload" | "local_folder" | "gdrive" | "reparse" | null;
  error: ActionableError | null;
  onClose: () => void;
  onUploadCsv: (filename: string, csvText: string) => Promise<void>;
  onSync: (source: "local_folder" | "gdrive") => Promise<void>;
  onReparse: () => Promise<void>;
  onSwitchToLive: () => void;
  onOpenSettings: (tab?: "sync" | "moods" | "activities" | "parsing") => void;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function sourceLabelText(type: ImportRunRecord["sourceType"]): string {
  switch (type) {
    case "upload":
      return "CSV Upload";
    case "local_folder":
      return "Local Folder";
    case "gdrive":
      return "Google Drive";
    case "reparse":
      return "Re-parse";
    default:
      return type;
  }
}

function statusBadgeClass(status: ImportRunRecord["status"]): string {
  switch (status) {
    case "ok":
      return "dc-badge dc-badge-positive";
    case "partial":
      return "dc-badge dc-badge-warning";
    case "error":
      return "dc-badge dc-badge-negative";
    default:
      return "dc-badge";
  }
}

export function ImportModal({
  open,
  mode,
  config,
  history,
  historyLoading,
  activeRun,
  busyAction,
  error,
  onClose,
  onUploadCsv,
  onSync,
  onReparse,
  onSwitchToLive,
  onOpenSettings,
}: ImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [warningsExpanded, setWarningsExpanded] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setDragging(false);
  }, [open]);

  useModalFocusTrap(open, modalRef, {
    onEscape: () => {
      if (busyAction === null) onClose();
    },
  });

  useEffect(() => {
    if (activeRun && activeRun.warnings.length > 0) {
      setWarningsExpanded(true);
    }
  }, [activeRun]);

  if (!open) return null;

  const isDemo = mode === "demo";
  const isBusy = busyAction !== null;
  const writesDisabled = isDemo || isBusy;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setLocalError(null);
    if (isDemo) {
      setLocalError("Switch to Live mode to import CSV files.");
      return;
    }
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setLocalError("Please choose a valid .csv Daylio export file.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setLocalError(
        `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
      );
      return;
    }
    try {
      const text = await file.text();
      await onUploadCsv(file.name, text);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Could not read the selected file.",
      );
    }
  };

  const hasUnmappedWarning = Boolean(
    activeRun?.warnings.some(
      (w) =>
        w.code.toLowerCase().includes("mood") ||
        w.message.toLowerCase().includes("unmapped"),
    ),
  );

  return (
    <div
      className="dc-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-import-modal-title"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-import-modal-title" className="dc-modal-title">
              Import &amp; Sync Daylio Data
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close import modal"
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-modal-body">
          {isDemo && (
            <div className="dc-alert is-warning" role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-title">Demo mode is read-only</div>
                <div className="dc-alert-body">
                  Import, sync, and re-parse actions are disabled while
                  previewing the isolated sample dataset.
                </div>
              </div>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={onSwitchToLive}
              >
                Switch to Live
              </button>
            </div>
          )}

          {(localError || error) && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-title">
                  {error ? error.title : "Upload error"}
                </div>
                <div className="dc-alert-body">
                  {error ? error.message : localError}
                </div>
                {error && error.steps.length > 0 && (
                  <ul className="dc-alert-steps">
                    {error.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {activeRun && !localError && !error && (
            <div
              className={`dc-alert ${
                activeRun.status === "error"
                  ? "is-error"
                  : activeRun.status === "partial" ||
                      activeRun.warnings.length > 0
                    ? "is-warning"
                    : "is-success"
              }`}
              role="status"
            >
              <div className="dc-alert-content" style={{ width: "100%" }}>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div>
                    <div className="dc-alert-title">
                      {sourceLabelText(activeRun.sourceType)} —{" "}
                      <span className="dc-mono">
                        {activeRun.status.toUpperCase()}
                      </span>
                    </div>
                    <div className="dc-alert-body dc-mono">
                      +{activeRun.rowsAdded} added · {activeRun.rowsUpdated}{" "}
                      updated · {activeRun.rowsUnchanged} unchanged ·{" "}
                      {activeRun.rowsSkipped} skipped
                    </div>
                    {activeRun.errorMessage && (
                      <div className="dc-alert-body">
                        {activeRun.errorMessage}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {hasUnmappedWarning && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => {
                          onClose();
                          onOpenSettings("moods");
                        }}
                      >
                        Map Moods
                      </button>
                    )}
                    {activeRun.warnings.length > 0 && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-sm"
                        aria-expanded={warningsExpanded}
                        onClick={() => setWarningsExpanded((v) => !v)}
                      >
                        {warningsExpanded ? "Hide" : "Show"}{" "}
                        {activeRun.warnings.length} warning
                        {activeRun.warnings.length === 1 ? "" : "s"}
                      </button>
                    )}
                  </div>
                </div>

                {warningsExpanded && activeRun.warnings.length > 0 && (
                  <ul className="dc-warnings-list">
                    {activeRun.warnings.slice(0, 50).map((w, idx) => (
                      <li key={idx}>
                        [{w.code}]
                        {w.rowNumber !== undefined ? ` row ${w.rowNumber}: ` : " "}
                        {w.message}
                      </li>
                    ))}
                    {activeRun.warnings.length > 50 && (
                      <li>
                        …and {activeRun.warnings.length - 50} more warnings.
                      </li>
                    )}
                  </ul>
                )}
              </div>
            </div>
          )}

          <div
            className={`dc-dropzone${dragging ? " is-dragging" : ""}${writesDisabled ? " is-disabled" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!writesDisabled) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (writesDisabled) return;
              const file = e.dataTransfer.files?.[0];
              void handleFile(file);
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="dc-sr-only"
              disabled={writesDisabled}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                void handleFile(file);
              }}
            />
            <Icon
              name="upload"
              size={24}
              className={busyAction === "upload" ? "dc-spin" : undefined}
            />
            <div className="dc-dropzone-title">
              {busyAction === "upload"
                ? "Parsing and importing CSV…"
                : "Drop a daylio_export_*.csv file here"}
            </div>
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-sm"
              disabled={writesDisabled}
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
            >
              {busyAction === "upload" ? "Importing…" : "Choose CSV File"}
            </button>
          </div>

          <div className="dc-settings-section">
            <div className="dc-settings-section-head">
              <h3 className="dc-settings-section-title">Quick Sync Sources</h3>
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                disabled={writesDisabled || (config?.entryCount ?? 0) === 0}
                onClick={() => void onReparse()}
              >
                <Icon
                  name="refresh"
                  size={13}
                  className={busyAction === "reparse" ? "dc-spin" : undefined}
                />
                {busyAction === "reparse"
                  ? "Re-parsing…"
                  : "Re-parse Stored Entries"}
              </button>
            </div>

            <div className="dc-settings-grid">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "10px 12px",
                  border: "1px solid var(--dc-border-hairline)",
                  borderRadius: "var(--dc-radius-control)",
                  background: "var(--dc-bg-card)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 13,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Icon name="folder" size={14} />
                    Local Folder
                  </div>
                  <div
                    className="dc-field-hint dc-mono"
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {config?.localFolderConfigured
                      ? config.localFolderHint ?? "Configured"
                      : "Not configured"}
                  </div>
                </div>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  disabled={writesDisabled}
                  onClick={() => {
                    if (!config?.localFolderConfigured) {
                      onClose();
                      onOpenSettings("sync");
                    } else {
                      void onSync("local_folder");
                    }
                  }}
                >
                  {busyAction === "local_folder"
                    ? "Syncing…"
                    : config?.localFolderConfigured
                      ? "Sync Local Folder"
                      : "Configure"}
                </button>
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "10px 12px",
                  border: "1px solid var(--dc-border-hairline)",
                  borderRadius: "var(--dc-radius-control)",
                  background: "var(--dc-bg-card)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 13,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Icon name="cloud" size={14} />
                    Google Drive
                  </div>
                  <div
                    className="dc-field-hint dc-mono"
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {config?.gdriveFolderConfigured
                      ? config.gdriveFolderHint ?? "Configured"
                      : "Not configured"}
                  </div>
                </div>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  disabled={writesDisabled}
                  onClick={() => {
                    if (!config?.gdriveFolderConfigured) {
                      onClose();
                      onOpenSettings("sync");
                    } else {
                      void onSync("gdrive");
                    }
                  }}
                >
                  {busyAction === "gdrive"
                    ? "Syncing…"
                    : config?.gdriveFolderConfigured
                      ? "Sync Google Drive"
                      : "Configure"}
                </button>
              </div>
            </div>
          </div>

          <div className="dc-settings-section">
            <div className="dc-settings-section-head">
              <h3 className="dc-settings-section-title">Recent Import Runs</h3>
            </div>
            {historyLoading ? (
              <div className="dc-empty-compact">Loading import history…</div>
            ) : history.length === 0 ? (
              <div className="dc-empty-compact">No imports recorded yet.</div>
            ) : (
              <div className="dc-table-scroll">
                <table className="dc-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Source</th>
                      <th>Status</th>
                      <th className="is-num">Added</th>
                      <th className="is-num">Updated</th>
                      <th className="is-num">Unchanged</th>
                      <th className="is-num">Skipped</th>
                      <th className="is-num">Warnings</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((run) => {
                      const isExpanded = expandedRunId === run.id;
                      return (
                        <Fragment key={run.id}>
                          <tr>
                            <td className="dc-mono">
                              {formatDateTime(run.startedAt)}
                            </td>
                            <td>
                              <div style={{ color: "var(--dc-text-primary)" }}>
                                {sourceLabelText(run.sourceType)}
                              </div>
                              {run.sourceLabel && (
                                <div
                                  className="dc-mono"
                                  style={{
                                    fontSize: 11,
                                    color: "var(--dc-text-muted)",
                                  }}
                                >
                                  {run.sourceLabel}
                                </div>
                              )}
                            </td>
                            <td>
                              <span className={statusBadgeClass(run.status)}>
                                {run.status}
                              </span>
                            </td>
                            <td className="is-num">{run.rowsAdded}</td>
                            <td className="is-num">{run.rowsUpdated}</td>
                            <td className="is-num">{run.rowsUnchanged}</td>
                            <td className="is-num">{run.rowsSkipped}</td>
                            <td className="is-num">
                              {run.warnings.length > 0 ? (
                                <button
                                  type="button"
                                  className="dc-btn dc-btn-quiet dc-btn-sm dc-mono"
                                  style={{ height: 24, padding: "0 6px" }}
                                  aria-expanded={isExpanded}
                                  onClick={() =>
                                    setExpandedRunId(isExpanded ? null : run.id)
                                  }
                                >
                                  <span>{run.warnings.length}</span>
                                  <Icon
                                    name={isExpanded ? "chevronDown" : "chevronRight"}
                                    size={12}
                                  />
                                </button>
                              ) : (
                                <span style={{ color: "var(--dc-text-muted)" }}>
                                  0
                                </span>
                              )}
                            </td>
                          </tr>
                          {isExpanded && run.warnings.length > 0 && (
                            <tr>
                              <td colSpan={8}>
                                <ul className="dc-warnings-list">
                                  {run.warnings.slice(0, 30).map((w, idx) => (
                                    <li key={idx}>
                                      {w.rowNumber !== undefined
                                        ? `Row ${w.rowNumber}: `
                                        : ""}
                                      {w.message}
                                    </li>
                                  ))}
                                </ul>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="dc-modal-footer">
          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
