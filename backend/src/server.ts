import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { ApprovalsService } from "./approvals/service.ts";
import { AuditChainService } from "./audit/service.ts";
import {
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
  type BackendEnvConfig,
} from "./config/env.ts";
import { ContractRegistry, ContractValidationError } from "./contracts/registry.ts";
import { openSqliteDatabase } from "./db/sqlite.ts";
import {
  DomainError,
  type ActorSession,
  assertSameFamilyOrNotFound,
} from "./families/authorization.ts";
import { FamiliesService } from "./families/service.ts";
import { LedgerService } from "./ledger/service.ts";
import { buildBeloRealRuntime, type BeloRealRuntime } from "./orchestrator/belo-real-runtime.ts";
import {
  ProposalOrchestrator,
  createSimulatedProposalOrchestrator,
} from "./orchestrator/proposal-orchestrator.ts";
import { PomboRuntime } from "./pombo/runtime.ts";

export interface BuildServerOptions {
  rawEnv?: Record<string, string | undefined>;
  repoRoot?: string;
  sqlitePathOverride?: string;
  clock?: () => Date;
  approvalTtlSeconds?: number;
}

export interface BackendRuntime {
  app: FastifyInstance;
  config: BackendEnvConfig;
  contracts: ContractRegistry;
  db: DatabaseSync;
  audit: AuditChainService;
  families: FamiliesService;
  ledger: LedgerService;
  approvals: ApprovalsService;
  orchestrator: ProposalOrchestrator;
  pombo: PomboRuntime;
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

  const audit = new AuditChainService(db, contracts);
  const families = new FamiliesService({ db, contracts, repoRoot });
  const ledger = new LedgerService({ db, contracts, families });
  const approvals = new ApprovalsService({
    db,
    contracts,
    audit,
    approvalTtlSeconds: options.approvalTtlSeconds,
  });
  const { orchestrator } = createSimulatedProposalOrchestrator({
    db,
    contracts,
    audit,
    families,
    ledger,
    approvals,
    clock,
  });

  // El servidor (que sí puede ver config/ y contracts/) inyecta en el runtime de
  // Pombo la config mínima, la ruta del repo y el validador del esquema, para
  // que pombo/ permanezca aislado de esas capas (architecture-isolation).
  const pombo = new PomboRuntime(config, {
    repoRoot,
    apiKey: (options.rawEnv ?? process.env).GEMINI_API_KEY ?? null,
    validarSalida: (payload) => contracts.validate("pombo-output", payload),
    validarEntrada: (tarea, entrada) => contracts.validateEntry(tarea, entrada),
  });

  const app = Fastify({
    logger: false,
  });

  app.get("/health", async () => {
    return {
      status: "ok",
      contracts_loaded: contracts.getLoadedSchemaNames(),
    };
  });

  // BK-11: Crear y evaluar solicitud de compra/suscripción/P2P
  app.post("/v1/solicitudes", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const headerIdem =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"].trim()
          : "";
      const body = (req.body ?? {}) as {
        billetera_id?: string;
        idempotency_key?: string;
        tipo?: "compra" | "suscripcion" | "transferencia_p2p" | "ahorro_meta" | "mesada";
        monto?: { unidades_menores: number; exponente: number; moneda: string };
        categoria?: string;
        recurrente?: boolean;
        comercio?: { id?: string; nombre: string };
        contraparte?: { contacto_id: string; nombre?: string };
        contexto?: { resumen_para_padre?: string; solicitud_nino?: string };
        creada_en?: string;
        ttl_aprobacion_segundos?: number;
      };

      const idempotencyKey = body.idempotency_key?.trim() || headerIdem;
      if (!idempotencyKey) {
        throw new DomainError({
          codigo: "idempotency_key_requerida",
          httpStatus: 400,
          mensaje: "La solicitud exige 'idempotency_key' o cabecera 'Idempotency-Key'.",
        });
      }

      if (!body.billetera_id || !body.tipo || !body.monto || !body.categoria) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "Faltan campos obligatorios ('billetera_id', 'tipo', 'monto', 'categoria').",
        });
      }

      const view = await orchestrator.procesarSolicitud(actor, {
        billetera_id: body.billetera_id,
        idempotency_key: idempotencyKey,
        tipo: body.tipo,
        monto: body.monto,
        categoria: body.categoria as Parameters<ProposalOrchestrator["procesarSolicitud"]>[1]["categoria"],
        recurrente: body.recurrente,
        comercio: body.comercio,
        contraparte: body.contraparte,
        contexto: body.contexto,
        creada_en: clock().toISOString(),
        ttl_aprobacion_segundos: body.ttl_aprobacion_segundos,
      });

      return reply.status(200).send(actor.rol === "hijo" ? orchestrator.toKidsView(view) : view);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Consultar estado de propuesta (vista Padre completa o vista Kids redactada)
  app.get("/v1/propuestas/:propuestaId", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { propuestaId } = req.params as { propuestaId: string };
      const view = orchestrator.obtenerVistaPropuesta(actor, propuestaId);
      return reply.status(200).send(view);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Bandeja de aprobaciones y propuestas para Padre/Cotutor
  app.get("/v1/billeteras/:billeteraId/bandeja-padre", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId } = req.params as { billeteraId: string };
      const bandeja = orchestrator.listarBandejaPadre(actor, billeteraId);
      return reply.status(200).send(bandeja);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Aprobar o rechazar una solicitud pendiente desde Padre
  app.post("/v1/aprobaciones/:aprobacionId/decision", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { aprobacionId } = req.params as { aprobacionId: string };
      const headerIdem =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"].trim()
          : "";
      const body = (req.body ?? {}) as {
        resultado?: "aprobar" | "rechazar";
        hash_propuesta?: string;
        canal?: "app_padre" | "notificacion_push";
        comentario?: string;
        idempotency_key?: string;
        decidido_en?: string;
      };

      const idempotencyKey = body.idempotency_key?.trim() || headerIdem;
      if (!idempotencyKey) {
        throw new DomainError({
          codigo: "idempotency_key_requerida",
          httpStatus: 400,
          mensaje: "Decidir una aprobación exige 'idempotency_key' o cabecera 'Idempotency-Key'.",
        });
      }

      if (
        (body.resultado !== "aprobar" && body.resultado !== "rechazar") ||
        !body.hash_propuesta
      ) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "Se requiere 'resultado' ('aprobar' | 'rechazar') y 'hash_propuesta'.",
        });
      }

      const view = await orchestrator.decidirAprobacion(actor, {
        aprobacion_id: aprobacionId,
        resultado: body.resultado,
        hash_propuesta: body.hash_propuesta,
        canal: body.canal,
        comentario: body.comentario,
        idempotency_key: idempotencyKey,
        decidido_en: clock().toISOString(),
      });

      return reply.status(200).send(view);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Conciliar operación incierto o pendiente_proveedor por referencia_proveedor
  app.post("/v1/propuestas/:propuestaId/conciliar", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { propuestaId } = req.params as { propuestaId: string };
      const body = (req.body ?? {}) as { now_iso?: string };
      const view = await orchestrator.conciliarPropuesta(actor, {
        propuesta_id: propuestaId,
        now_iso: clock().toISOString(),
      });
      return reply.status(200).send(view);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Resolución manual tras agotamiento de conciliación
  app.post("/v1/propuestas/:propuestaId/revision-manual", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { propuestaId } = req.params as { propuestaId: string };
      const body = (req.body ?? {}) as { resolucion?: "confirmar" | "liberar"; now_iso?: string };
      if (body.resolucion !== "confirmar" && body.resolucion !== "liberar") {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: "Se requiere 'resolucion' ('confirmar' | 'liberar').",
        });
      }
      const view = orchestrator.resolverRevisionManual(actor, {
        propuesta_id: propuestaId,
        resolucion: body.resolucion,
        now_iso: clock().toISOString(),
      });
      return reply.status(200).send(view);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Congelar billetera y cancelar aprobaciones pendientes en la misma familia
  app.post("/v1/billeteras/:billeteraId/congelar", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId } = req.params as { billeteraId: string };
      const body = (req.body ?? {}) as { now_iso?: string; correlacion_id?: string };
      const result = await orchestrator.congelarBilleteraYCancelarPendientes(actor, {
        billetera_id: billeteraId,
        now_iso: clock().toISOString(),
        correlacion_id: body.correlacion_id,
      });
      return reply.status(200).send(result);
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
  });

  // BK-11: Consultar auditoría verificable de una billetera (solo Padre / Cotutor)
  app.get("/v1/billeteras/:billeteraId/auditoria", async (req, reply) => {
    try {
      const actor = resolveActorFromRequest(families, req);
      const { billeteraId } = req.params as { billeteraId: string };
      const walletRow = db
        .prepare("SELECT familia_id FROM billeteras WHERE billetera_id = ?")
        .get(billeteraId) as { familia_id: string } | undefined;
      if (!walletRow) {
        throw new DomainError({
          codigo: "billetera_no_encontrada",
          httpStatus: 404,
          mensaje: `Billetera '${billeteraId}' no encontrada.`,
        });
      }
      assertSameFamilyOrNotFound(actor, walletRow.familia_id, billeteraId);
      if (actor.rol === "hijo") {
        throw new DomainError({
          codigo: "sin_permiso",
          httpStatus: 403,
          mensaje: "El perfil Kids no tiene acceso al registro interno de auditoría.",
        });
      }
      const eventos = audit
        .listFamilyEvents(walletRow.familia_id)
        .filter((e) => e.billetera_id === billeteraId);
      const cadena = audit.verifyFamilyAuditChain(walletRow.familia_id);
      return reply.status(200).send({
        billetera_id: billeteraId,
        cadena_valida: cadena.valid,
        eventos,
      });
    } catch (err) {
      return sendErrorEnvelope(reply, err);
    }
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
    audit,
    families,
    ledger,
    approvals,
    orchestrator,
    pombo,
    beloReal,
    close: async () => {
      await app.close();
    },
  };
}
