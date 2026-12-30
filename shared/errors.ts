/**
 * Pure, runtime-agnostic domain error helpers and Google Drive folder URL
 * utilities shared between Node server routes and browser SQLite-WASM worker.
 */

import type { ActionableError, ImportStatus } from "./types.js";

export interface PublicConfigStats {
  entryCount?: number;
  dayCount?: number;
  moodCount?: number;
  unmappedMoodCount?: number;
  activityCount?: number;
  scaleCount?: number;
  lastImportAt?: string | null;
  lastImportStatus?: ImportStatus | null;
}

export class HttpDomainError extends Error {
  public readonly actionable: ActionableError;

  constructor(actionable: ActionableError) {
    super(actionable.message);
    this.name = "HttpDomainError";
    this.actionable = actionable;
  }
}

export function makeBadRequestError(
  title: string,
  message: string,
  steps: string[] = ["Check the submitted fields and try again."],
): ActionableError {
  return {
    code: "BAD_REQUEST",
    title,
    message,
    steps,
    httpStatusHint: 400,
  };
}

export function makeNotFoundError(
  title: string,
  message: string,
): ActionableError {
  return {
    code: "NOT_FOUND",
    title,
    message,
    steps: ["Verify the resource identifier exists and try again."],
    httpStatusHint: 404,
  };
}

export function makeConflictError(
  title: string,
  message: string,
): ActionableError {
  return {
    code: "CONFLICT",
    title,
    message,
    steps: ["Use a unique identifier or update the existing record."],
    httpStatusHint: 409,
  };
}

export function makeAuthRequiredError(
  message = "Sign in with Google to access your private Live journal database.",
): ActionableError {
  return {
    code: "AUTH_REQUIRED",
    title: "Sign in required",
    message,
    steps: [
      "Click 'Sign in with Google' to open your personal DeuxCer workspace.",
      "Or switch to Demo mode to explore sample data without signing in.",
    ],
    httpStatusHint: 401,
  };
}

export function makeReauthRequiredError(
  message = "Your Google Drive backup authorization expired or was revoked. Please sign in with Google again.",
): ActionableError {
  return {
    code: "REAUTH_REQUIRED",
    title: "Google reconnection required",
    message,
    steps: [
      "Sign in with Google again to refresh Google Drive App Backup access.",
    ],
    httpStatusHint: 401,
  };
}

export function extractGdriveFolderId(url: string): string | null {
  const trimmed = url.trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) {
    return folderMatch[1]!;
  }
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (idParamMatch) {
    return idParamMatch[1]!;
  }
  return null;
}

export function redactGdriveUrlHint(url: string | null): string | null {
  if (typeof url !== "string") return null;
  const cleaned = url.trim();
  if (!cleaned) return null;
  const id = extractGdriveFolderId(cleaned);
  if (!id) {
    return "Google Drive URL (unrecognized format)";
  }
  if (id.length <= 8) {
    return `drive://folder/${id}`;
  }
  return `drive://folder/${id.slice(0, 4)}…${id.slice(-4)}`;
}
