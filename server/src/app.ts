import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type { ApiResult, HealthResponse } from "../../shared/types.js";
import { findProjectRoot, getDbPath } from "./config.js";
import { initializeDatabase } from "./db/connection.js";
import { getHealthEntryCount } from "./repositories/entriesRepository.js";
import type { NerModelAdapter } from "./entities/nerExtractor.js";
import type { RagEmbeddingAdapter } from "./rag/ragEmbeddings.js";
import { createDeuxCerRouter } from "./router.js";

export interface CreateAppOptions {
  configPath?: string;
  dbPath?: string;
  clientDistDir?: string;
  now?: () => Date;
  demoDbFactory?: () => DatabaseSync;
  nerAdapter?: NerModelAdapter;
  embeddingAdapter?: RagEmbeddingAdapter;
  ollamaFetch?: typeof fetch;
}

export interface AppInstance {
  app: Express;
  db: DatabaseSync;
  close: () => void;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const nowFn = options.now ?? (() => new Date());
  const dbPath = getDbPath(options.dbPath);
  const db = initializeDatabase(dbPath);

  const app = express();
  app.disable("x-powered-by");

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
      entryCount: getHealthEntryCount(db),
    };
    res.json(payload);
  });

  app.use(
    "/api/deuxcer",
    createDeuxCerRouter({
      db,
      configPath: options.configPath,
      now: nowFn,
      demoDbFactory: options.demoDbFactory,
      nerAdapter: options.nerAdapter,
      embeddingAdapter: options.embeddingAdapter,
      ollamaFetch: options.ollamaFetch,
    }),
  );

  const clientDistDir =
    options.clientDistDir ?? path.join(findProjectRoot(), "dist", "client");
  const indexHtmlPath = path.join(clientDistDir, "index.html");

  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.get("/{*splat}", (req: Request, res: Response, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  return {
    app,
    db,
    close: () => {
      db.close();
    },
  };
}
