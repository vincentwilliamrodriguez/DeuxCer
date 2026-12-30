import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { SESSION_COOKIE_NAME } from "../../shared/constants.js";
import type {
  ApiResult,
  AuthUser,
  HealthResponse,
} from "../../shared/types.js";
import { AuthDb, type UpsertGoogleUserInput } from "./auth/authDb.js";
import { createAuthRouter } from "./auth/authRouter.js";
import {
  findProjectRoot,
  getDataDir,
  getDbPath,
  getGoogleOAuthConfig,
  getLegacyDbPath,
  getTokenEncryptionKey,
  type GoogleOAuthConfig,
} from "./config.js";
import { initializeDatabase } from "./db/connection.js";
import { UserDbManager } from "./db/userDbManager.js";
import type { NerModelAdapter } from "./entities/nerExtractor.js";
import type { RagEmbeddingAdapter } from "./rag/ragEmbeddings.js";
import { getHealthEntryCount } from "./repositories/entriesRepository.js";
import { createDeuxCerRouter } from "./router.js";
import {
  createDriveAppDataClient,
  type DriveAppDataClient,
} from "./sync/driveAppDataClient.js";
import { SyncManager } from "./sync/syncManager.js";

export interface CreateAppOptions {
  authMode?: "google" | "none";
  dataDir?: string;
  configPath?: string;
  dbPath?: string;
  legacyDbPath?: string | null;
  allowLegacyClaim?: boolean;
  clientDistDir?: string;
  now?: () => Date;
  demoDbFactory?: () => DatabaseSync;
  nerAdapter?: NerModelAdapter;
  embeddingAdapter?: RagEmbeddingAdapter;
  ollamaFetch?: typeof fetch;
  gdriveFetch?: typeof fetch;
  oauthFetch?: typeof fetch;
  driveFetch?: typeof fetch;
  driveClient?: DriveAppDataClient | null;
  oauthConfig?: Partial<GoogleOAuthConfig>;
  tokenEncryptionKey?: string;
  syncDebounceMs?: number;
}

export interface TestSessionResult {
  user: AuthUser;
  sessionToken: string;
  cookieHeader: string;
}

export interface AppInstance {
  app: Express;
  db: DatabaseSync;
  authMode: "google" | "none";
  authDb: AuthDb | null;
  userDbManager: UserDbManager | null;
  syncManager: SyncManager | null;
  createTestSession?: (input: UpsertGoogleUserInput) => TestSessionResult;
  close: () => void;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const nowFn = options.now ?? (() => new Date());

  // Default to "google" auth in production/standalone server.
  // When a caller explicitly passes single-DB `dbPath` without `authMode` or `dataDir`
  // (existing Phase 1-4 unit/integration tests), default to single-DB mode ("none").
  const authMode: "google" | "none" =
    options.authMode ??
    (options.dbPath && !options.dataDir ? "none" : "google");

  const oauthConfig = getGoogleOAuthConfig(options.oauthConfig);

  let singleDb: DatabaseSync | null = null;
  let singleDbPath: string | null = null;
  let authDb: AuthDb | null = null;
  let userDbManager: UserDbManager | null = null;
  let syncManager: SyncManager | null = null;

  if (authMode === "google") {
    const dataDir = getDataDir(options.dataDir);
    fs.mkdirSync(dataDir, { recursive: true });
    const encKey = getTokenEncryptionKey(options.tokenEncryptionKey);
    authDb = new AuthDb(path.join(dataDir, "auth.db"), encKey, nowFn);

    let syncManagerRef: SyncManager | null = null;

    userDbManager = new UserDbManager({
      dataDir,
      now: nowFn,
      nerAdapter: options.nerAdapter,
      embeddingAdapter: options.embeddingAdapter,
      onJobCompleted: (userId) => {
        const user = authDb?.getUserById(userId);
        if (user && syncManagerRef) {
          syncManagerRef.markDirty(user.id, user.googleSub);
        }
      },
    });

    const driveClient: DriveAppDataClient | null =
      options.driveClient !== undefined
        ? options.driveClient
        : oauthConfig.configured
          ? createDriveAppDataClient({
              authDb,
              oauthConfig,
              fetchImpl: options.driveFetch ?? options.oauthFetch ?? fetch,
              now: nowFn,
            })
          : null;

    const legacyDbPath =
      options.legacyDbPath !== undefined
        ? options.legacyDbPath
        : getLegacyDbPath();

    syncManager = new SyncManager({
      authDb,
      userDbManager,
      driveClient,
      debounceMs: options.syncDebounceMs,
      legacyDbPath,
      legacyConfigPath: options.configPath,
      allowLegacyClaim: options.allowLegacyClaim,
      now: nowFn,
    });
    syncManagerRef = syncManager;
  } else {
    const dbPath = getDbPath(options.dbPath);
    singleDbPath = dbPath;
    singleDb = initializeDatabase(dbPath);
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(express.json({ limit: "25mb" }));
  app.use(
    express.text({
      type: ["text/csv", "text/plain"],
      limit: "25mb",
    }),
  );

  // Convert malformed JSON body errors into structured ApiResult envelopes
  app.use(
    (err: unknown, _req: Request, res: Response, next: NextFunction) => {
      if (
        err &&
        typeof err === "object" &&
        "type" in err &&
        (err as { type?: string }).type === "entity.parse.failed"
      ) {
        const payload: ApiResult<never> = {
          ok: false,
          error: {
            code: "BAD_REQUEST",
            title: "Malformed JSON payload",
            message: "The request body could not be parsed as valid JSON.",
            steps: ["Verify JSON syntax and Content-Type headers, then retry."],
            httpStatusHint: 400,
          },
        };
        res.status(400).json(payload);
        return;
      }
      if (
        err &&
        typeof err === "object" &&
        "type" in err &&
        (err as { type?: string }).type === "entity.too.large"
      ) {
        const payload: ApiResult<never> = {
          ok: false,
          error: {
            code: "BAD_REQUEST",
            title: "Payload too large",
            message: "The request body exceeds the 25 MB limit.",
            steps: ["Split or trim the CSV export and retry."],
            httpStatusHint: 413,
          },
        };
        res.status(413).json(payload);
        return;
      }
      next(err);
    },
  );

  app.get("/api/health", (_req: Request, res: Response) => {
    const payload: HealthResponse = {
      ok: true,
      status: "ok",
      dbReady: true,
      entryCount: singleDb ? getHealthEntryCount(singleDb) : 0,
      authMode,
      googleOAuthConfigured: oauthConfig.configured,
    };
    res.json(payload);
  });

  app.use(
    "/api/auth",
    createAuthRouter({
      authMode,
      authDb,
      syncManager,
      oauthConfig,
      fetchImpl: options.oauthFetch ?? fetch,
      now: nowFn,
    }),
  );

  app.use(
    "/api/deuxcer",
    createDeuxCerRouter({
      authMode,
      db: singleDb ?? undefined,
      singleDbPath: singleDbPath ?? undefined,
      onSingleDbReplaced: (nextDb) => {
        singleDb = nextDb;
      },
      authDb,
      userDbManager,
      syncManager,
      now: nowFn,
      demoDbFactory: options.demoDbFactory,
      nerAdapter: options.nerAdapter,
      embeddingAdapter: options.embeddingAdapter,
      ollamaFetch: options.ollamaFetch,
      gdriveFetch: options.gdriveFetch,
    }),
  );

  const clientDistDir =
    options.clientDistDir ?? path.join(findProjectRoot(), "dist", "client");
  const indexHtmlPath = path.join(clientDistDir, "index.html");

  if (fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(clientDistDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === "sw.js" ||
            base === "precache-manifest.json" ||
            base === "manifest.webmanifest"
          ) {
            res.setHeader("Cache-Control", "no-cache");
          }
          if (base.endsWith(".wasm")) {
            res.setHeader("Content-Type", "application/wasm");
          }
        },
      }),
    );
    app.get("/{*splat}", (req: Request, res: Response, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  const createTestSession =
    authMode === "google" && authDb
      ? (input: UpsertGoogleUserInput): TestSessionResult => {
          const user = authDb!.upsertGoogleUser(input);
          const session = authDb!.createSession(user.id);
          return {
            user,
            sessionToken: session.rawToken,
            cookieHeader: `${SESSION_COOKIE_NAME}=${encodeURIComponent(session.rawToken)}`,
          };
        }
      : undefined;

  return {
    app,
    db: singleDb ?? authDb!.db,
    authMode,
    authDb,
    userDbManager,
    syncManager,
    createTestSession,
    close: () => {
      syncManager?.close();
      userDbManager?.closeAll();
      authDb?.close();
      singleDb?.close();
    },
  };
}
