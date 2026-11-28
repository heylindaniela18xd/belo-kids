import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { loadEnvConfig, type BackendEnvConfig } from "./config/env.ts";
import { ContractRegistry } from "./contracts/registry.ts";
import { openSqliteDatabase } from "./db/sqlite.ts";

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
  close: () => Promise<void>;
}

export function buildServer(options: BuildServerOptions = {}): BackendRuntime {
  const repoRoot = options.repoRoot ?? process.cwd();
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
      app_env: config.appEnv,
      belo_provider: config.beloProvider,
      belo_real_enabled: config.beloRealEnabled,
      pombo_provider: config.pomboProvider,
      pombo_force_mock: config.pomboForceMock,
      contracts_loaded: contracts.getLoadedSchemaNames(),
    };
  });

  app.addHook("onClose", async () => {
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
    close: async () => {
      await app.close();
    },
  };
}
