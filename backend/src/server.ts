import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
  type BackendEnvConfig,
} from "./config/env.ts";
import { ContractRegistry } from "./contracts/registry.ts";
import { openSqliteDatabase } from "./db/sqlite.ts";
import { FamiliesService } from "./families/service.ts";
import { LedgerService } from "./ledger/service.ts";
import { buildBeloRealRuntime, type BeloRealRuntime } from "./orchestrator/belo-real-runtime.ts";
import { PomboExplanationGateway } from "./orchestrator/pombo-explanation-gateway.ts";
import { PomboProposalGateway } from "./orchestrator/pombo-proposal-gateway.ts";
import { LocalPomboReadPort, type PomboReadPort } from "./orchestrator/pombo-read-port.ts";
import { PomboRuntime } from "./pombo/runtime.ts";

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
  families: FamiliesService;
  ledger: LedgerService;
  pombo: PomboRuntime;
  /** Puerto de lectura de Pombo (BK-37); respaldado por el ledger local. */
  pomboRead: PomboReadPort;
  /** Pasarela que convierte la propuesta de Pombo y la pasa por el motor (BK-37). */
  pomboProposal: PomboProposalGateway;
  /** Pasarela que arma la explicación de Pombo a partir de una decisión del motor (BK-37). */
  pomboExplanation: PomboExplanationGateway;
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

  const families = new FamiliesService({ db, contracts, repoRoot });
  const ledger = new LedgerService({ db, contracts, families });
  const pomboRead = new LocalPomboReadPort(ledger);
  const pomboProposal = new PomboProposalGateway(contracts);

  // El servidor (que sí puede ver config/ y contracts/) inyecta en el runtime de
  // Pombo la config mínima, la ruta del repo y el validador del esquema, para
  // que pombo/ permanezca aislado de esas capas (architecture-isolation).
  const pombo = new PomboRuntime(config, {
    repoRoot,
    apiKey: (options.rawEnv ?? process.env).GEMINI_API_KEY ?? null,
    validarSalida: (payload) => contracts.validate("pombo-output", payload),
    validarEntrada: (tarea, entrada) => contracts.validateEntry(tarea, entrada),
  });

  const pomboExplanation = new PomboExplanationGateway(pombo);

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
    families,
    ledger,
    pombo,
    pomboRead,
    pomboProposal,
    pomboExplanation,
    beloReal,
    close: async () => {
      await app.close();
    },
  };
}
