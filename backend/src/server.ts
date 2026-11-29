import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
  type BackendEnvConfig,
} from "./config/env.ts";
import { ContractRegistry } from "./contracts/registry.ts";
import { openSqliteDatabase } from "./db/sqlite.ts";
import { buildBeloRealRuntime, type BeloRealRuntime } from "./orchestrator/belo-real-runtime.ts";

export interface BuildServerOptions {
  rawEnv?: Record<string, string | undefined>;
  repoRoot?: string;
  sqlitePathOverride?: string;
}

export interface BackendRuntime {
  app: FastifyInstance;
  config: BackendEnvConfig;
  contracts: ContractRegistry;
  db: DatabaseSync;
  /** Puente real con Belo; solo existe con `BELO_REAL_ENABLED=true` (config ya validada como local). */
  beloReal: BeloRealRuntime | null;
  close: () => Promise<void>;
}

export function buildServer(options: BuildServerOptions = {}): BackendRuntime {
  const repoRoot = options.repoRoot ?? resolveRepoRootFromModuleDir(import.meta.dirname);
  const config = loadEnvConfig(options.rawEnv ?? process.env, repoRoot);
  const contracts = new ContractRegistry(repoRoot);
  const dbPath = options.sqlitePathOverride ?? config.demoDbPath;
  const db = openSqliteDatabase(dbPath);

  const app = Fastify({
    logger: false,
  });

  app.get("/health", async () => {
    return {
      status: "ok",
      contracts_loaded: contracts.getLoadedSchemaNames(),
    };
  });

  const beloReal = config.beloRealEnabled ? buildBeloRealRuntime(app, config, { db, contracts }) : null;

  app.addHook("onClose", async () => {
    await beloReal?.close().catch(() => undefined);
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  return {
    app,
    config,
    contracts,
    db,
    beloReal,
    close: async () => {
      await app.close();
    },
  };
}
