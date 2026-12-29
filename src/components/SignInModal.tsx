import { useRef } from "react";
import { getGoogleSignInUrl } from "../api/client.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { Icon } from "./Icon.js";

export interface SignInModalProps {
  open: boolean;
  googleOAuthConfigured: boolean;
  onClose: () => void;
  onContinueDemo: () => void;
}

export function SignInModal({
  open,
  googleOAuthConfigured,
  onClose,
  onContinueDemo,
}: SignInModalProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap(open, modalRef, {
    onEscape: onClose,
  });

  if (!open) return null;

  const signInHref = getGoogleSignInUrl("/?mode=live");

  return (
    <div
      className="dc-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-signin-modal-title"
        data-testid="sign-in-modal"
        style={{ maxWidth: 460 }}
      >
        <div className="dc-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="dc-brand-notch" aria-hidden="true">
              <Icon name="shield" size={15} />
            </div>
            <h2 id="dc-signin-modal-title" className="dc-modal-title">
              Sign in to Live Mode
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close sign in dialog"
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-modal-body">
          <p style={{ margin: 0, color: "var(--dc-text-secondary)", lineHeight: 1.55 }}>
            Sign in with your Google account to open your private DeuxCer
            workspace. Your journal analytics, entities, life events, wiki
            pages, and settings stay isolated per account and back up
            automatically to your Google Drive App Backup folder so you can sync
            across devices.
          </p>

          <div
            style={{
              display: "grid",
              gap: 8,
              padding: "12px 14px",
              borderRadius: "var(--dc-radius-control)",
              border: "1px solid var(--dc-border-hairline)",
              background: "var(--dc-bg-raised)",
              fontSize: 13,
              color: "var(--dc-text-secondary)",
            }}
          >
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Icon name="cloud" size={15} />
              <span>
                <strong style={{ color: "var(--dc-text-primary)" }}>
                  Private Google Drive App Backup:
                </strong>{" "}
                Requests only hidden app-data storage (<code className="dc-mono">drive.appdata</code>) — never reads your personal Drive files.
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Icon name="refresh" size={15} />
              <span>
                <strong style={{ color: "var(--dc-text-primary)" }}>
                  Separate Daylio CSV Sync:
                </strong>{" "}
                Import Daylio exports via file upload or your link-shared Google
                Drive folder URL in Settings.
              </span>
            </div>
          </div>

          {!googleOAuthConfigured && (
            <div className="dc-alert is-warning" role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-title">
                  Google OAuth not configured on server
                </div>
                <div className="dc-alert-body">
                  Set <code className="dc-mono">GOOGLE_CLIENT_ID</code> and{" "}
                  <code className="dc-mono">GOOGLE_CLIENT_SECRET</code> in the
                  server environment to enable Google Sign-In.
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          className="dc-modal-footer"
          style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}
        >
          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={onContinueDemo}
            data-testid="signin-continue-demo-btn"
          >
            Continue in Demo Mode
          </button>

          {googleOAuthConfigured ? (
            <a
              href={signInHref}
              className="dc-btn dc-btn-primary"
              style={{ textDecoration: "none" }}
              data-testid="signin-google-link"
            >
              <Icon name="logIn" size={14} />
              Sign in with Google
            </a>
          ) : (
            <button
              type="button"
              className="dc-btn dc-btn-primary"
              disabled
              data-testid="signin-google-link"
            >
              <Icon name="logIn" size={14} />
              Sign in with Google
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
