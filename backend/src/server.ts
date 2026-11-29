import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
  type BackendEnvConfig,
} from "./config/env.ts";
import { ContractRegistry, ContractValidationError } from "./contracts/registry.ts";
import { openSqliteDatabase } from "./db/sqlite.ts";
import { DomainError, type ActorSession } from "./families/authorization.ts";
import { FamiliesService } from "./families/service.ts";
import { LedgerService } from "./ledger/service.ts";
import { buildBeloRealRuntime, type BeloRealRuntime } from "./orchestrator/belo-real-runtime.ts";

export interface BuildServerOptions {
  rawEnv?: Record<string, string | undefined>;
  repoRoot?: string;
  sqlitePathOverride?: string;
  clock?: () => Date;
}

export interface BackendRuntime {
  app: FastifyInstance;
  config: BackendEnvConfig;
  contracts: ContractRegistry;
  db: DatabaseSync;
  families: FamiliesService;
  ledger: LedgerService;
  /** Puente real con Belo; solo existe con `BELO_REAL_ENABLED=true` (config ya validada como local). */
  beloReal: BeloRealRuntime | null;
  close: () => Promise<void>;
}

function resolveActorFromRequest(families: FamiliesService, req: FastifyRequest): ActorSession {
  const headerUserId =
    typeof req.headers["x-actor-id"] === "string" ? req.headers["x-actor-id"].trim() : "";
  if (!headerUserId) {
    throw new DomainError({
      codigo: "no_autenticado",
      httpStatus: 401,
      mensaje: "Falta la cabecera de sesión 'x-actor-id'.",
    });
  }
  return families.resolveActorSession(headerUserId);
}

function sendErrorEnvelope(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof DomainError) {
    return reply.status(err.httpStatus).send(err.toEnvelope());
  }
  if (err instanceof ContractValidationError) {
    return reply.status(422).send({
      error: {
        codigo: "validacion_esquema",
        mensaje: err.message,
        reintentable: false,
        detalle: {
          schema: err.schemaName,
          errores: err.errors.map((e) => ({
            path: e.instancePath || "/",
            message: e.message ?? "inválido",
          })),
        },
      },
    });
  }
  return reply.status(500).send({
    error: {
      codigo: "error_interno",
      mensaje: "Ocurrió un error interno inesperado.",
      reintentable: true,
    },
  });
}

export function buildServer(options: BuildServerOptions = {}): BackendRuntime {
  const repoRoot = options.repoRoot ?? resolveRepoRootFromModuleDir(import.meta.dirname);
  const config = loadEnvConfig(options.rawEnv ?? process.env, repoRoot);
  const contracts = new ContractRegistry(repoRoot);
  const dbPath = options.sqlitePathOverride ?? config.demoDbPath;
  const db = openSqliteDatabase(dbPath);
  const clock = options.clock ?? (() => new Date());

  const families = new FamiliesService({ db, contracts, repoRoot });
  const ledger = new LedgerService({ db, contracts, families });

  const app = Fastify({
    logger: false,
  });

  app.get("/health", async () => {
    return {
      status: "ok",
      contracts_loaded: contracts.getLoadedSchemaNames(),
    };
  });

  // BK-12: Recibir evento sintético de mesada y separar ahorro para la meta
  app.post("/v1/billeteras/:billeteraId/mesadas", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId } = req.params as { billeteraId: string };
      const headerIdem =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"].trim()
          : "";
      const body = (req.body ?? {}) as {
        clave_idempotencia?: string;
        propuesta_id?: string;
        unidades_menores?: number;
        movimiento_mesada_id?: string;
        movimiento_ahorro_id?: string;
        evento_auditoria_id?: string;
        correlacion_id?: string;
        now_iso?: string;
      };

      const claveIdempotencia = body.clave_idempotencia?.trim() || headerIdem;
      if (!claveIdempotencia) {
        throw new DomainError({
          codigo: "idempotency_key_requerida",
          httpStatus: 400,
          mensaje: "El evento de mesada exige 'clave_idempotencia' o cabecera 'Idempotency-Key'.",
        });
      }

      if (typeof body.unidades_menores !== "number") {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "El cuerpo debe incluir 'unidades_menores' como entero positivo.",
        });
      }

      const nowIso = clock().toISOString();
      const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
      const result = ledger.procesarEventoMesada(actor, {
        billetera_id: billeteraId,
        clave_idempotencia: claveIdempotencia,
        propuesta_id: body.propuesta_id ?? `prop_mesada_${randTag}`,
        unidades_menores: body.unidades_menores,
        movimiento_mesada_id: body.movimiento_mesada_id ?? `mov_mesada_${randTag}`,
        movimiento_ahorro_id: body.movimiento_ahorro_id ?? `mov_ahorro_${randTag}`,
        evento_auditoria_id: body.evento_auditoria_id ?? `aud_mesada_${randTag}`,
        correlacion_id: body.correlacion_id ?? `corr_mesada_${randTag}`,
        now_iso: nowIso,
      });

      return reply.status(200).send(result);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-12: Configurar porcentaje de ahorro automático de una meta (0..100%)
  app.put("/v1/billeteras/:billeteraId/metas/:metaId/ahorro", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId, metaId } = req.params as { billeteraId: string; metaId: string };
      const body = (req.body ?? {}) as {
        porcentaje_mesada?: number;
        evento_auditoria_id?: string;
        correlacion_id?: string;
        actualizada_en?: string;
      };

      if (typeof body.porcentaje_mesada !== "number") {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "El cuerpo debe incluir 'porcentaje_mesada' como entero entre 0 y 100.",
        });
      }

      const nowIso = clock().toISOString();
      const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
      const result = ledger.configurarAhorroMeta(actor, {
        billetera_id: billeteraId,
        meta_id: metaId,
        porcentaje_mesada: body.porcentaje_mesada,
        evento_auditoria_id: body.evento_auditoria_id ?? `aud_cfg_meta_${randTag}`,
        correlacion_id: body.correlacion_id ?? `corr_cfg_meta_${metaId}`,
        actualizada_en: nowIso,
      });

      return reply.status(200).send(result);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-12: Separar saldo disponible hacia una meta de ahorro
  app.post("/v1/billeteras/:billeteraId/metas/:metaId/aportes", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId, metaId } = req.params as { billeteraId: string; metaId: string };
      const headerIdem =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"].trim()
          : "";
      const body = (req.body ?? {}) as {
        clave_idempotencia?: string;
        unidades_menores?: number;
        movimiento_ahorro_id?: string;
        evento_auditoria_id?: string;
        correlacion_id?: string;
        now_iso?: string;
      };

      const claveIdempotencia = body.clave_idempotencia?.trim() || headerIdem;
      if (!claveIdempotencia) {
        throw new DomainError({
          codigo: "idempotency_key_requerida",
          httpStatus: 400,
          mensaje: "El aporte a meta exige 'clave_idempotencia' o cabecera 'Idempotency-Key'.",
        });
      }

      if (typeof body.unidades_menores !== "number") {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "El cuerpo debe incluir 'unidades_menores' como entero positivo.",
        });
      }

      const nowIso = clock().toISOString();
      const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
      const result = ledger.separarAhorroDisponibleAMeta(actor, {
        billetera_id: billeteraId,
        meta_id: metaId,
        clave_idempotencia: claveIdempotencia,
        unidades_menores: body.unidades_menores,
        movimiento_ahorro_id: body.movimiento_ahorro_id ?? `mov_aporte_${randTag}`,
        evento_auditoria_id: body.evento_auditoria_id ?? `aud_aporte_${randTag}`,
        correlacion_id: body.correlacion_id ?? `corr_aporte_${randTag}`,
        now_iso: nowIso,
      });

      return reply.status(200).send(result);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-12: Consultar progreso de metas y saldos para Kids y Padre
  app.get("/v1/billeteras/:billeteraId/metas", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId } = req.params as { billeteraId: string };
      const progress = ledger.obtenerProgresoMetas(actor, billeteraId);
      return reply.status(200).send(progress);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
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
    beloReal,
    close: async () => {
      await app.close();
    },
  };
}
