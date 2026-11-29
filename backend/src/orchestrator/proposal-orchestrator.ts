import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ApprovalsService, DEFAULT_DEMO_APPROVAL_TTL_SECONDS } from "../approvals/service.ts";
import { AuditChainService } from "../audit/service.ts";
import { MockBeloAdapter, verifyQuoteMatchesExpectedAmount } from "../belo/mock-adapter.ts";
import { BeloRequestNotSentError, type BeloAdapter } from "../belo/ports.ts";
import {
  ContractRegistry,
  ContractValidationError,
  computeProposalHash,
  canonicalJson, sha256Hex,
} from "../contracts/registry.ts";
import type {
  Actor,
  Aprobacion,
  Categoria,
  CodigoMotivo,
  ConsultaReferencia,
  CotizacionEjecucion,
  Decision,
  EstadoPropuesta,
  Monto,
  Politica,
  PomboOutput,
  Propuesta,
  RespuestaConsulta,
  ResultadoEjecucion,
  Saldo,
  SolicitudEjecucion,
  SolicitudTarjeta,
} from "../contracts/types.ts";
import {
  IdempotencyConflictError,
  executeIdempotent,
  isInImmediateTransaction,
  withImmediateTransaction,
} from "../db/sqlite.ts";
import {
  DomainError,
  type ActorSession,
  assertCanDecideApproval,
  assertCanFreezeWallet,
  assertCanReadWalletAndMovements,
  assertSameFamilyOrNotFound,
} from "../families/authorization.ts";
import { FamiliesService } from "../families/service.ts";
import { LedgerService } from "../ledger/service.ts";
import { evaluateProposalDecision } from "../rules/engine.ts";
import type { HistorialIntentoBilletera, RiskDetectionContext } from "../rules/risk-detector.ts";
import { ExecutionGuardError, assertCanExecuteInBelo, executeThroughOrchestratorGuard } from "./ports.ts";

/**
 * Las explicaciones de este módulo salen de plantillas del backend, no de Pombo: se auditan con el
 * orquestador como actor. Pombo solo figura cuando su salida (origen_texto "llm") es la explicación.
 */
const ACTOR_EXPLICACION_PLANTILLA: Actor = { tipo: "sistema", id: "orquestador" };

/** Tipos que pasan por este flujo de solicitudes; mesada y ahorro_meta se liquidan en el ledger (BK-12). */
const TIPOS_SOLICITUD_EJECUTABLES = ["compra", "suscripcion", "transferencia_p2p"] as const;

const COLUMNAS_PROPUESTA_MUTABLES = [
  "aprobacion_id",
  "explicacion_json",
  "decision_reevaluacion_id",
  "referencia_proveedor",
  "cotizacion_json",
  "ultimo_resultado_ejecucion_json",
  "intentos_conciliacion",
] as const;
type ColumnaPropuestaMutable = (typeof COLUMNAS_PROPUESTA_MUTABLES)[number];

export const ORCHESTRATOR_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS propuestas (
  propuesta_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL,
  billetera_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  hash_propuesta TEXT NOT NULL,
  correlacion_id TEXT NOT NULL,
  estado TEXT NOT NULL,
  propuesta_json TEXT NOT NULL,
  decision_inicial_id TEXT,
  aprobacion_id TEXT,
  decision_reevaluacion_id TEXT,
  referencia_proveedor TEXT,
  cotizacion_json TEXT,
  ultimo_resultado_ejecucion_json TEXT,
  explicacion_json TEXT,
  intentos_conciliacion INTEGER NOT NULL DEFAULT 0,
  creada_en TEXT NOT NULL,
  actualizada_en TEXT NOT NULL,
  UNIQUE(billetera_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_propuestas_billetera_creada
  ON propuestas(billetera_id, creada_en DESC);

CREATE TABLE IF NOT EXISTS decisiones (
  decision_id TEXT PRIMARY KEY,
  propuesta_id TEXT NOT NULL,
  familia_id TEXT NOT NULL,
  billetera_id TEXT NOT NULL,
  momento TEXT NOT NULL,
  resultado_final TEXT NOT NULL,
  decision_json TEXT NOT NULL,
  evaluado_en TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_decisiones_propuesta
  ON decisiones(propuesta_id, evaluado_en);
`;

interface PropuestaRow {
  propuesta_id: string;
  familia_id: string;
  billetera_id: string;
  idempotency_key: string;
  hash_propuesta: string;
  correlacion_id: string;
  estado: EstadoPropuesta;
  propuesta_json: string;
  decision_inicial_id: string | null;
  aprobacion_id: string | null;
  decision_reevaluacion_id: string | null;
  referencia_proveedor: string | null;
  cotizacion_json: string | null;
  ultimo_resultado_ejecucion_json: string | null;
  explicacion_json: string | null;
  intentos_conciliacion: number;
  creada_en: string;
  actualizada_en: string;
}

export interface ProcesarSolicitudInput {
  billetera_id: string;
  idempotency_key: string;
  propuesta_id?: string;
  correlacion_id?: string;
  origen?: Propuesta["origen"];
  tipo: Propuesta["tipo"];
  monto: Monto;
  categoria: Categoria;
  recurrente?: boolean;
  comercio?: Propuesta["comercio"];
  contraparte?: Propuesta["contraparte"];
  precio_original?: Propuesta["precio_original"];
  contexto?: Propuesta["contexto"];
  creada_en?: string;
  riesgo_contexto?: Partial<Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">>;
  decision_sugerida_pombo?: PomboOutput["decision_sugerida"] | null;
  revision_cobro_pombo?: Pick<PomboOutput["alerta_riesgo"], "es_sospechoso"> | null;
}

export interface DecidirAprobacionInput {
  aprobacion_id: string;
  resultado: "aprobar" | "rechazar";
  hash_propuesta: string;
  canal?: "app_padre" | "notificacion_push";
  comentario?: string;
  idempotency_key: string;
  decidido_en?: string;
  riesgo_contexto?: Partial<Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">>;
}

export interface ConciliarPropuestaInput {
  propuesta_id: string;
  now_iso?: string;
}

export interface ResolverRevisionManualInput {
  propuesta_id: string;
  resolucion: "confirmar" | "liberar";
  now_iso?: string;
}

export interface PropuestaViewPadre {
  propuesta: Propuesta;
  hash_propuesta: string;
  correlacion_id: string;
  estado: EstadoPropuesta;
  decision_inicial: Decision | null;
  aprobacion: Aprobacion | null;
  decision_reevaluacion: Decision | null;
  referencia_proveedor: string | null;
  cotizacion: CotizacionEjecucion | null;
  ultimo_resultado_ejecucion: ResultadoEjecucion | null;
  explicacion: {
    para_padre: string;
    para_nino: string;
    origen_texto: "llm" | "plantilla";
  } | null;
  intentos_conciliacion: number;
  actualizada_en: string;
  saldo: Saldo;
  replayed?: boolean;
}

export interface PropuestaViewKids {
  propuesta_id: string;
  billetera_id: string;
  tipo: Propuesta["tipo"];
  monto: Monto;
  categoria: Categoria;
  comercio?: Propuesta["comercio"];
  contraparte?: Propuesta["contraparte"];
  estado: EstadoPropuesta;
  aprobacion_id: string | null;
  expira_en: string | null;
  motivo_nino: string | null;
  creada_en: string;
  actualizada_en: string;
  saldo: Saldo;
  replayed?: boolean;
}

function clampString(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;
}

function formatMoneyLabel(monto: Monto): string {
  const value = monto.unidades_menores / Math.pow(10, monto.exponente);
  return `${value.toLocaleString("es-AR")} ${monto.moneda}`;
}

function buildTemplateExplanation(params: {
  propuesta: Propuesta;
  estado: EstadoPropuesta;
  motivos: CodigoMotivo[];
  saldo: Saldo;
}): {
  para_padre: string;
  para_nino: string;
  origen_texto: "plantilla";
} {
  const destino =
    params.propuesta.comercio?.nombre ??
    params.propuesta.contraparte?.nombre ??
    params.propuesta.contraparte?.contacto_id ??
    params.propuesta.categoria;
  const montoText = formatMoneyLabel(params.propuesta.monto);

  if (params.estado === "pendiente_aprobacion") {
    return {
      para_padre: clampString(
        `Solicitud en ${destino} por ${montoText} (${params.motivos.join(", ")}). Disponible tras aprobar: ${formatMoneyLabel({ unidades_menores: Math.max(0, params.saldo.disponible - params.propuesta.monto.unidades_menores), moneda: params.saldo.moneda, exponente: params.saldo.exponente })}.`,
        400
      ),
      para_nino: clampString(
        `Le pedi permiso a tu familia para ${destino} por ${montoText}. Cuando respondan te aviso.`,
        600
      ),
      origen_texto: "plantilla",
    };
  }

  if (params.estado === "ejecutada") {
    return {
      para_padre: clampString(
        `Se ejecuto ${destino} por ${montoText}. Disponible restante: ${formatMoneyLabel({ unidades_menores: params.saldo.disponible, moneda: params.saldo.moneda, exponente: params.saldo.exponente })}.`,
        400
      ),
      para_nino: clampString(
        `Listo, se realizo tu operacion en ${destino} por ${montoText}. Te quedan ${formatMoneyLabel({ unidades_menores: params.saldo.disponible, moneda: params.saldo.moneda, exponente: params.saldo.exponente })} disponibles.`,
        600
      ),
      origen_texto: "plantilla",
    };
  }

  if (params.estado === "bloqueada") {
    return {
      para_padre: clampString(
        `Operacion bloqueada en ${destino} por ${montoText} (${params.motivos.join(", ")}).`,
        400
      ),
      para_nino: clampString(
        `No pudimos completar ${destino} por ${montoText} porque no cumple con las reglas o el saldo disponible.`,
        600
      ),
      origen_texto: "plantilla",
    };
  }

  return {
    para_padre: clampString(
      `Operacion en ${destino} por ${montoText} en estado '${params.estado}'.`,
      400
    ),
    para_nino: clampString(
      `Tu solicitud en ${destino} por ${montoText} quedo en estado '${params.estado}'.`,
      600
    ),
    origen_texto: "plantilla",
  };
}

export class ProposalOrchestrator {
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly audit: AuditChainService;
  private readonly families: FamiliesService;
  private readonly ledger: LedgerService;
  private readonly approvals: ApprovalsService;
  private readonly belo: BeloAdapter;
  private readonly clock: () => Date;
  private readonly maxReconciliationAttempts: number;

  public constructor(options: {
    db: DatabaseSync;
    contracts: ContractRegistry;
    audit: AuditChainService;
    families: FamiliesService;
    ledger: LedgerService;
    approvals: ApprovalsService;
    belo: BeloAdapter;
    clock?: () => Date;
    maxReconciliationAttempts?: number;
  }) {
    this.db = options.db;
    this.contracts = options.contracts;
    this.audit = options.audit;
    this.families = options.families;
    this.ledger = options.ledger;
    this.approvals = options.approvals;
    this.belo = options.belo;
    this.clock = options.clock ?? (() => new Date());
    this.maxReconciliationAttempts = options.maxReconciliationAttempts ?? 3;
    this.db.exec(ORCHESTRATOR_SQLITE_DDL);
  }

  public async procesarSolicitud(
    actor: ActorSession,
    input: ProcesarSolicitudInput
  ): Promise<PropuestaViewPadre> {
    if (!input.idempotency_key || input.idempotency_key.trim().length === 0) {
      throw new DomainError({
        codigo: "idempotency_key_requerida",
        httpStatus: 400,
        mensaje: "Se requiere idempotency_key para procesar la solicitud.",
      });
    }

    if (!(TIPOS_SOLICITUD_EJECUTABLES as readonly string[]).includes(input.tipo)) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: `El tipo '${input.tipo}' no se pide por este flujo: la mesada y el ahorro a meta se registran en el libro mayor (POST /v1/billeteras/:billeteraId/mesadas y /metas/:metaId/aportes).`,
        detalle: { tipos_permitidos: [...TIPOS_SOLICITUD_EJECUTABLES] },
      });
    }

    const wallet = this.getWalletMetaOrNotFound(input.billetera_id);
    assertCanReadWalletAndMovements(
      actor,
      wallet.familia_id,
      wallet.hijo_usuario_id,
      input.billetera_id
    );

    const nowIso = input.creada_en ?? this.nowIso();
    this.materializarExpiracionesPorBilletera(input.billetera_id, nowIso);

    const propuestaId = input.propuesta_id ?? this.nextId("prop");
    const correlacionId =
      input.correlacion_id ?? `corr_${propuestaId}`.slice(0, 64);

    const solicitadaPor: Actor =
      actor.rol === "hijo"
        ? { tipo: "hijo", id: actor.usuario_id }
        : actor.rol === "cotutor"
          ? { tipo: "cotutor", id: actor.usuario_id }
          : { tipo: "padre", id: actor.usuario_id };

    const propuestaDraft: Propuesta = {
      schema_version: "1.1.0",
      propuesta_id: propuestaId,
      idempotency_key: input.idempotency_key,
      familia_id: wallet.familia_id,
      billetera_id: input.billetera_id,
      origen: input.origen ?? "nino",
      tipo: input.tipo,
      solicitada_por: solicitadaPor,
      monto: input.monto,
      categoria: input.categoria,
      recurrente: input.recurrente ?? input.tipo === "suscripcion",
      ...(input.comercio ? { comercio: input.comercio } : {}),
      ...(input.contraparte ? { contraparte: input.contraparte } : {}),
      ...(input.precio_original ? { precio_original: input.precio_original } : {}),
      ...(input.contexto ? { contexto: input.contexto } : {}),
      creada_en: nowIso,
    };

    const propuesta = this.contracts.assertValid("propuesta", propuestaDraft);
    const hashPropuesta = computeProposalHash(propuesta);

    let executed: {
      createdNew: boolean;
      propuesta_id: string;
      decision?: Decision;
    };

    try {
      const idem = executeIdempotent<{ propuesta_id: string }>(
        this.db,
        {
          scope: `orchestrator.solicitud:${input.billetera_id}`,
          idempotencyKey: input.idempotency_key,
          requestPayload: {
            billetera_id: propuesta.billetera_id,
            tipo: propuesta.tipo,
            monto: propuesta.monto,
            categoria: propuesta.categoria,
            recurrente: propuesta.recurrente,
            comercio: propuesta.comercio ?? null,
            contraparte: propuesta.contraparte ?? null,
          },
          nowIso,
        },
        () => {
          const politica = this.families.obtenerPoliticaVigente(actor, input.billetera_id);
          const saldo = this.ledger.obtenerSaldo(actor, input.billetera_id);
          const edadMenor = this.getUserAge(wallet.hijo_usuario_id);
          // El TTL de la aprobación sale solo de la configuración de la familia, nunca del pedido.
          const ttlSegundos = this.getFamilyApprovalTtl(wallet.familia_id);
          const riskCtx = this.buildRiskContext(
            input.billetera_id,
            politica,
            input.riesgo_contexto
          );

          const decision = this.contracts.assertValid(
            "decision",
            evaluateProposalDecision({
              decision_id: this.nextId("dec"),
              propuesta,
              politica,
              saldo,
              momento: "evaluacion_inicial",
              edad_menor: edadMenor,
              ttl_aprobacion_segundos: ttlSegundos,
              evaluado_en: nowIso,
              riesgo_contexto: riskCtx,
              decision_sugerida_pombo: input.decision_sugerida_pombo ?? null,
              revision_cobro_pombo: input.revision_cobro_pombo ?? null,
              contracts: this.contracts,
            })
          );

          const nextEstado: EstadoPropuesta =
            decision.resultado_final === "PERMITIR"
              ? "aprobada"
              : decision.resultado_final === "PEDIR_APROBACION"
                ? "pendiente_aprobacion"
                : "bloqueada";

          const motivosCodigos = decision.motivos.map((m) => m.codigo);

          withImmediateTransaction(this.db, () => {
            this.db
              .prepare(
                `INSERT INTO propuestas (
                  propuesta_id, familia_id, billetera_id, idempotency_key, hash_propuesta,
                  correlacion_id, estado, propuesta_json, decision_inicial_id,
                  creada_en, actualizada_en
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                propuesta.propuesta_id,
                propuesta.familia_id,
                propuesta.billetera_id,
                propuesta.idempotency_key,
                hashPropuesta,
                correlacionId,
                "recibida",
                JSON.stringify(propuesta),
                decision.decision_id,
                nowIso,
                nowIso
              );

            this.audit.appendInTx({
              evento_id: this.nextId("aud"),
              ts: nowIso,
              familia_id: propuesta.familia_id,
              billetera_id: propuesta.billetera_id,
              propuesta_id: propuesta.propuesta_id,
              correlacion_id: correlacionId,
              actor: propuesta.solicitada_por,
              accion: "propuesta_recibida",
              de_estado: null,
              a_estado: "recibida",
              motivos: [],
              payload: {
                hash_propuesta: hashPropuesta,
                tipo: propuesta.tipo,
                monto_unidades_menores: propuesta.monto.unidades_menores,
              },
              explicacion: null,
            });

            this.persistDecisionInTx(propuesta.familia_id, propuesta.billetera_id, decision);

            this.audit.appendInTx({
              evento_id: this.nextId("aud"),
              ts: nowIso,
              familia_id: propuesta.familia_id,
              billetera_id: propuesta.billetera_id,
              propuesta_id: propuesta.propuesta_id,
              correlacion_id: correlacionId,
              actor: { tipo: "motor", id: "motor_reglas" },
              accion: "evaluacion_motor",
              de_estado: "recibida",
              a_estado: "en_evaluacion",
              motivos: motivosCodigos,
              payload: {
                decision_id: decision.decision_id,
                resultado_motor: decision.resultado_motor,
                version_reglas: decision.version_reglas,
                saldo_version: decision.saldo_version,
              },
              explicacion: null,
            });

            this.audit.appendInTx({
              evento_id: this.nextId("aud"),
              ts: nowIso,
              familia_id: propuesta.familia_id,
              billetera_id: propuesta.billetera_id,
              propuesta_id: propuesta.propuesta_id,
              correlacion_id: correlacionId,
              actor: { tipo: "detector", id: "detector_riesgo" },
              accion: "evaluacion_riesgo",
              de_estado: "en_evaluacion",
              a_estado: "en_evaluacion",
              motivos: motivosCodigos,
              payload: {
                score: decision.riesgo.score,
                nivel: decision.riesgo.nivel,
                resultado_riesgo: decision.resultado_riesgo,
                senales: decision.riesgo.senales,
              },
              explicacion: null,
            });

            this.audit.appendInTx({
              evento_id: this.nextId("aud"),
              ts: nowIso,
              familia_id: propuesta.familia_id,
              billetera_id: propuesta.billetera_id,
              propuesta_id: propuesta.propuesta_id,
              correlacion_id: correlacionId,
              actor: { tipo: "motor", id: "motor_reglas" },
              accion: "decision_emitida",
              de_estado: "en_evaluacion",
              a_estado: nextEstado,
              motivos: motivosCodigos,
              payload: {
                decision_id: decision.decision_id,
                resultado_final: decision.resultado_final,
                hash_propuesta: hashPropuesta,
                version_reglas: decision.version_reglas,
                saldo_version: decision.saldo_version,
              },
              explicacion: null,
            });

            let aprobacionId: string | null = null;
            const explicacion = buildTemplateExplanation({
              propuesta,
              estado: nextEstado,
              motivos: motivosCodigos,
              saldo,
            });

            if (decision.resultado_final === "PEDIR_APROBACION") {
              const aprobacion = this.approvals.crearAprobacionInTx({
                aprobacion_id: this.nextId("apr"),
                familia_id: propuesta.familia_id,
                billetera_id: propuesta.billetera_id,
                propuesta_id: propuesta.propuesta_id,
                hash_propuesta: hashPropuesta,
                explicacion_pombo: {
                  para_padre: explicacion.para_padre,
                  generada_en: nowIso,
                  origen_texto: "plantilla",
                },
                ttl_segundos: ttlSegundos,
                now_iso: nowIso,
                correlacion_id: correlacionId,
                evento_auditoria_solicitada_id: this.nextId("aud"),
                evento_auditoria_notificacion_id: this.nextId("aud"),
              });
              aprobacionId = aprobacion.aprobacion_id;

              this.audit.appendInTx({
                evento_id: this.nextId("aud"),
                ts: nowIso,
                familia_id: propuesta.familia_id,
                billetera_id: propuesta.billetera_id,
                propuesta_id: propuesta.propuesta_id,
                correlacion_id: correlacionId,
                actor: ACTOR_EXPLICACION_PLANTILLA,
                accion: "explicacion_generada",
                de_estado: "pendiente_aprobacion",
                a_estado: "pendiente_aprobacion",
                motivos: [],
                payload: { destinatario: "padre_y_nino" },
                explicacion,
              });
            } else if (decision.resultado_final === "BLOQUEAR") {
              this.audit.appendInTx({
                evento_id: this.nextId("aud"),
                ts: nowIso,
                familia_id: propuesta.familia_id,
                billetera_id: propuesta.billetera_id,
                propuesta_id: propuesta.propuesta_id,
                correlacion_id: correlacionId,
                actor: ACTOR_EXPLICACION_PLANTILLA,
                accion: "explicacion_generada",
                de_estado: "bloqueada",
                a_estado: "bloqueada",
                motivos: motivosCodigos,
                payload: { destinatario: "padre_y_nino" },
                explicacion,
              });
            }

            if (decision.acciones.includes("revision_padres")) {
              this.audit.appendInTx({
                evento_id: this.nextId("aud"),
                ts: nowIso,
                familia_id: propuesta.familia_id,
                billetera_id: propuesta.billetera_id,
                propuesta_id: propuesta.propuesta_id,
                correlacion_id: correlacionId,
                actor: { tipo: "detector", id: "detector_riesgo" },
                accion: "revision_padres_solicitada",
                de_estado: nextEstado,
                a_estado: nextEstado,
                motivos: motivosCodigos,
                payload: { score: decision.riesgo.score },
                explicacion: null,
              });
            }

            this.transicionarPropuestaInTx({
              propuesta_id: propuesta.propuesta_id,
              desde: "recibida",
              hacia: nextEstado,
              now_iso: nowIso,
              campos: { aprobacion_id: aprobacionId, explicacion_json: JSON.stringify(explicacion) },
            });
          });

          return { propuesta_id: propuesta.propuesta_id };
        }
      );

      executed = {
        createdNew: !idem.deduplicated,
        propuesta_id: idem.result.propuesta_id,
      };
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        throw new DomainError({
          codigo: "idempotency_key_reuse",
          httpStatus: 422,
          mensaje: error.message,
        });
      }
      if (error instanceof ContractValidationError) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: error.message,
        });
      }
      throw error;
    }

    if (!executed.createdNew) {
      // Si un intento anterior se cortó con la propuesta en `aprobada`, la repetición la retoma.
      await this.reanudarPropuestaAprobada(actor, executed.propuesta_id, nowIso, input.riesgo_contexto);
      const view = this.obtenerVistaPropuestaPadreInternal(actor, executed.propuesta_id, nowIso);
      return { ...view, replayed: true };
    }

    const row = this.getPropuestaRowOrNotFound(executed.propuesta_id);
    const decisionInicial = this.getDecisionOrNull(row.decision_inicial_id)!;

    if (decisionInicial.resultado_final === "BLOQUEAR") {
      if (decisionInicial.acciones.includes("congelar_billetera")) {
        await this.aplicarCongelamientoPorRiesgo(
          propuesta.familia_id,
          propuesta.billetera_id,
          propuesta.propuesta_id,
          correlacionId,
          nowIso
        );
      }
      return {
        ...this.obtenerVistaPropuestaPadreInternal(actor, executed.propuesta_id, nowIso),
        replayed: false,
      };
    }

    if (decisionInicial.resultado_final === "PEDIR_APROBACION") {
      return {
        ...this.obtenerVistaPropuestaPadreInternal(actor, executed.propuesta_id, nowIso),
        replayed: false,
      };
    }

    await this.reservarYEjecutarPropuesta({
      actor,
      propuesta,
      correlacionId,
      decisionInicial,
      aprobacion: null,
      decisionReevaluacion: null,
      saldoVersionEsperada: decisionInicial.saldo_version,
      nowIso,
      riesgoContexto: input.riesgo_contexto,
    });

    return {
      ...this.obtenerVistaPropuestaPadreInternal(actor, executed.propuesta_id, nowIso),
      replayed: false,
    };
  }

  public async decidirAprobacion(
    actor: ActorSession,
    input: DecidirAprobacionInput
  ): Promise<PropuestaViewPadre> {
    if (!input.idempotency_key || input.idempotency_key.trim().length === 0) {
      throw new DomainError({
        codigo: "idempotency_key_requerida",
        httpStatus: 400,
        mensaje: "Se requiere Idempotency-Key para decidir la aprobacion.",
      });
    }

    assertCanDecideApproval(actor);

    const existingApprovalRow = this.db
      .prepare("SELECT familia_id, billetera_id FROM aprobaciones WHERE aprobacion_id = ?")
      .get(input.aprobacion_id) as { familia_id: string; billetera_id: string } | undefined;
    if (!existingApprovalRow) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: `Aprobacion '${input.aprobacion_id}' no encontrada.`,
      });
    }
    assertSameFamilyOrNotFound(
      actor,
      existingApprovalRow.familia_id,
      existingApprovalRow.billetera_id
    );
    this.vencerCotizacionesReales(actor, existingApprovalRow.billetera_id);

    const nowIso = input.decidido_en ?? this.nowIso();

    // La expiración se materializa en su propia transacción: el 410 posterior no debe revertirla.
    const expired = this.approvals.materializarExpiracionPerezosa({
      aprobacion_id: input.aprobacion_id,
      now_iso: nowIso,
    });
    if (expired.length > 0) {
      this.syncExpiredApprovalsToProposals(expired, nowIso);
    }

    const propByApproval = this.db
      .prepare("SELECT correlacion_id, propuesta_id FROM propuestas WHERE aprobacion_id = ?")
      .get(input.aprobacion_id) as
      | { correlacion_id: string; propuesta_id: string }
      | undefined;

    // Decisión del titular, rechazo o reevaluación post-aprobación (D7) y el estado resultante de la
    // propuesta se confirman juntos: si algo falla en el medio, la aprobación sigue pendiente y la
    // misma clave de idempotencia puede reintentarse.
    const outcome = withImmediateTransaction(this.db, () => {
      const decisionRes = this.approvals.registrarDecisionTitular({
        aprobacion_id: input.aprobacion_id,
        actor,
        resultado: input.resultado,
        hash_propuesta_esperado: input.hash_propuesta,
        canal: input.canal ?? "app_padre",
        ...(input.comentario !== undefined ? { comentario: input.comentario } : {}),
        idempotency_key: input.idempotency_key,
        now_iso: nowIso,
        correlacion_id: propByApproval?.correlacion_id ?? `corr_${input.aprobacion_id}`,
        evento_auditoria_id: this.nextId("aud"),
      });

      const row = this.getPropuestaRowOrNotFound(decisionRes.aprobacion.propuesta_id);
      if (decisionRes.replayed) {
        return { tipo: "repeticion" as const, row };
      }

      const propuesta = JSON.parse(row.propuesta_json) as Propuesta;
      const decisionInicial = this.getDecisionOrNull(row.decision_inicial_id)!;

      if (input.resultado === "rechazar") {
        const saldoActual = this.ledger.obtenerSaldo(actor, row.billetera_id);
        const explicacion = buildTemplateExplanation({
          propuesta,
          estado: "bloqueada",
          motivos: decisionInicial.motivos.map((m) => m.codigo),
          saldo: saldoActual,
        });
        const explicacionRechazo = {
          para_padre: clampString(
            `Rechazaste la solicitud en ${propuesta.comercio?.nombre ?? propuesta.categoria} por ${formatMoneyLabel(propuesta.monto)}. No se desconto saldo.`,
            400
          ),
          para_nino: clampString(
            `Tu familia rechazo la solicitud en ${propuesta.comercio?.nombre ?? propuesta.categoria} por ${formatMoneyLabel(propuesta.monto)}.`,
            600
          ),
          origen_texto: explicacion.origen_texto,
        };

        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: "pendiente_aprobacion",
          hacia: "rechazada",
          now_iso: nowIso,
          campos: { explicacion_json: JSON.stringify(explicacionRechazo) },
        });

        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: row.propuesta_id,
          correlacion_id: row.correlacion_id,
          actor: ACTOR_EXPLICACION_PLANTILLA,
          accion: "explicacion_generada",
          de_estado: "rechazada",
          a_estado: "rechazada",
          motivos: [],
          payload: { destinatario: "padre_y_nino" },
          explicacion: explicacionRechazo,
        });
        return { tipo: "rechazada" as const, row };
      }

      // Reevaluacion post-aprobacion (D7)
      const politica = this.families.obtenerPoliticaVigente(actor, row.billetera_id);
      const saldo = this.ledger.obtenerSaldo(actor, row.billetera_id);
      const wallet = this.getWalletMetaOrNotFound(row.billetera_id);
      const edadMenor = this.getUserAge(wallet.hijo_usuario_id);
      const riskCtx = this.buildRiskContext(row.billetera_id, politica, input.riesgo_contexto);

      const decisionReevaluacion = this.contracts.assertValid(
        "decision",
        evaluateProposalDecision({
          decision_id: this.nextId("dec"),
          propuesta,
          politica,
          saldo,
          momento: "reevaluacion_post_aprobacion",
          aprobacion: decisionRes.aprobacion,
          edad_menor: edadMenor,
          ttl_aprobacion_segundos: decisionInicial.ttl_aprobacion_segundos ?? undefined,
          evaluado_en: nowIso,
          riesgo_contexto: riskCtx,
          contracts: this.contracts,
        })
      );

      const postReevalEstado: EstadoPropuesta =
        decisionReevaluacion.resultado_final === "PERMITIR" ? "aprobada" : "bloqueada";
      const motivosReeval = decisionReevaluacion.motivos.map((m) => m.codigo);

      this.persistDecisionInTx(row.familia_id, row.billetera_id, decisionReevaluacion);

      const expBloq =
        postReevalEstado === "bloqueada"
          ? buildTemplateExplanation({
              propuesta,
              estado: "bloqueada",
              motivos: motivosReeval,
              saldo,
            })
          : null;

      this.transicionarPropuestaInTx({
        propuesta_id: row.propuesta_id,
        desde: "pendiente_aprobacion",
        hacia: postReevalEstado,
        now_iso: nowIso,
        campos: {
          decision_reevaluacion_id: decisionReevaluacion.decision_id,
          ...(expBloq ? { explicacion_json: JSON.stringify(expBloq) } : {}),
        },
      });

      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: row.propuesta_id,
        correlacion_id: row.correlacion_id,
        actor: { tipo: "motor", id: "motor_reglas" },
        accion: "reevaluacion_emitida",
        de_estado: "aprobada",
        a_estado: postReevalEstado,
        motivos: motivosReeval,
        payload: {
          decision_id: decisionReevaluacion.decision_id,
          resultado_final: decisionReevaluacion.resultado_final,
          saldo_version: decisionReevaluacion.saldo_version,
        },
        explicacion: null,
      });

      if (expBloq) {
        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: row.propuesta_id,
          correlacion_id: row.correlacion_id,
          actor: ACTOR_EXPLICACION_PLANTILLA,
          accion: "explicacion_generada",
          de_estado: "bloqueada",
          a_estado: "bloqueada",
          motivos: motivosReeval,
          payload: { destinatario: "padre_y_nino" },
          explicacion: expBloq,
        });
        return { tipo: "bloqueada" as const, row, decisionReevaluacion };
      }

      return { tipo: "aprobada" as const, row };
    });

    const { row } = outcome;

    if (outcome.tipo === "bloqueada") {
      if (outcome.decisionReevaluacion.acciones.includes("congelar_billetera")) {
        await this.aplicarCongelamientoPorRiesgo(
          row.familia_id,
          row.billetera_id,
          row.propuesta_id,
          row.correlacion_id,
          nowIso
        );
      }
    } else if (outcome.tipo === "aprobada" || outcome.tipo === "repeticion") {
      // Una repetición también reanuda: si la ejecución se cortó tras confirmar la decisión, la propuesta
      // quedó en `aprobada` con su reevaluación PERMITIR guardada y nadie más la va a avanzar.
      await this.reanudarPropuestaAprobada(actor, row.propuesta_id, nowIso, input.riesgo_contexto);
    }

    return {
      ...this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso),
      replayed: outcome.tipo === "repeticion",
    };
  }

  /**
   * Retoma la reserva y ejecución de una propuesta que quedó en `aprobada` (decisión inicial PERMITIR,
   * o aprobación con reevaluación PERMITIR ya guardada). Si la propuesta ya avanzó, no hace nada.
   * La reserva es única por propuesta y la ejecución usa la clave estable `bk-exec-<propuesta_id>`,
   * así que retomar nunca duplica el cargo.
   */
  private async reanudarPropuestaAprobada(
    actor: ActorSession,
    propuestaId: string,
    nowIso: string,
    riesgoContexto?: Partial<Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">>
  ): Promise<void> {
    const row = this.getPropuestaRowOrNotFound(propuestaId);
    if (row.estado !== "aprobada") {
      return;
    }
    const decisionInicial = this.getDecisionOrNull(row.decision_inicial_id);
    if (!decisionInicial) {
      return;
    }
    const decisionReevaluacion = this.getDecisionOrNull(row.decision_reevaluacion_id);
    const aprobacion = this.approvals.obtenerPorPropuestaId(row.propuesta_id);
    const requiereAprobacion = decisionInicial.resultado_final === "PEDIR_APROBACION";
    if (requiereAprobacion && (!aprobacion || decisionReevaluacion?.resultado_final !== "PERMITIR")) {
      return;
    }

    try {
      await this.reservarYEjecutarPropuesta({
        actor,
        propuesta: JSON.parse(row.propuesta_json) as Propuesta,
        correlacionId: row.correlacion_id,
        decisionInicial,
        aprobacion: requiereAprobacion ? aprobacion : null,
        decisionReevaluacion: requiereAprobacion ? decisionReevaluacion : null,
        saldoVersionEsperada: (requiereAprobacion ? decisionReevaluacion! : decisionInicial).saldo_version,
        nowIso,
        riesgoContexto,
      });
    } catch (error) {
      // Otro pedido concurrente ya tomó la propuesta: la vista mostrará su avance.
      if (error instanceof DomainError && error.codigo === "propuesta_en_proceso") {
        return;
      }
      throw error;
    }
  }

  public vencerCotizacionesReales(actor:ActorSession,billeteraId:string):void {
    if(this.belo.requiresQuoteApproval!==true)return;
    this.ledger.obtenerSaldo(actor,billeteraId);
    const nowIso=this.nowIso(),now=Date.parse(nowIso);
    const rows=this.db.prepare("SELECT * FROM propuestas WHERE billetera_id=? AND estado='ejecutando'").all(billeteraId) as unknown as PropuestaRow[];
    for(const row of rows)withImmediateTransaction(this.db,()=>{
      const current=this.getPropuestaRowOrNotFound(row.propuesta_id);
      if(current.estado!=="ejecutando"||this.belo.confirmacionRealEnviada?.(row.propuesta_id)!==false||this.belo.cotizacionRealEnCurso?.(row.propuesta_id)||this.belo.confirmacionRealEnCurso?.(row.propuesta_id))return;
      const quote=current.cotizacion_json?JSON.parse(current.cotizacion_json) as CotizacionEjecucion:null;
      const approval=this.approvals.obtenerPorPropuestaId(row.propuesta_id);
      const approvalExpired=approval && Date.parse(approval.expira_en)<=now;
      if(!approvalExpired && (quote?Date.parse(quote.expira_en)>now:Date.parse(current.actualizada_en)+120000>now))return;
      this.belo.cancelarCotizacionNoEnviada?.(row.propuesta_id);
      this.belo.limpiarAprobacionCotizacion?.(row.propuesta_id);
      this.handlePreConfirmFailure({propuesta:JSON.parse(current.propuesta_json) as Propuesta,correlacionId:current.correlacion_id,nowIso,isNotSent:true,reason:approvalExpired?"aprobacion_vencida_sin_confirmar":quote?"cotizacion_vencida_sin_confirmar":"cotizacion_interrumpida_sin_confirmar"});
    });
  }

  public async confirmarCotizacionReal(actor: ActorSession, input: { propuesta_id: string; referencia_proveedor: string; hash_cotizacion: string }): Promise<PropuestaViewPadre> {
    if (actor.rol !== "padre" || this.belo.requiresQuoteApproval !== true || !this.belo.registrarAprobacionCotizacion) throw new DomainError({codigo:"sin_permiso",httpStatus:403,mensaje:"Solo el titular puede aprobar la cotización real."});
    let row=this.getPropuestaRowOrNotFound(input.propuesta_id);
    assertSameFamilyOrNotFound(actor,row.familia_id,row.billetera_id);
    this.vencerCotizacionesReales(actor,row.billetera_id);
    row=this.getPropuestaRowOrNotFound(input.propuesta_id);
    if (!row.cotizacion_json || row.referencia_proveedor !== input.referencia_proveedor || sha256Hex(canonicalJson(JSON.parse(row.cotizacion_json))) !== input.hash_cotizacion) throw new DomainError({codigo:"validacion_esquema",httpStatus:409,mensaje:"La cotización cambió o no coincide; revisá el pago antes de confirmar."});
    const nowIso=this.nowIso();
    const lastDecision=this.getDecisionOrNull(row.decision_reevaluacion_id ?? row.decision_inicial_id);
    const policy=this.families.obtenerPoliticaVigente(actor,row.billetera_id);
    if(row.estado === "ejecutando" && (!lastDecision || (policy.version !== lastDecision.version_reglas && !this.families.reglasSinCambiosDesde(actor,row.billetera_id,lastDecision.version_reglas)))) throw new DomainError({codigo:"sin_permiso",httpStatus:409,mensaje:"Las reglas cambiaron después de la aprobación; no se confirma este pago."});
    if (row.estado !== "ejecutando") return this.obtenerVistaPropuestaPadreInternal(actor,row.propuesta_id,nowIso);
    // Revalidar antes de guardar el consentimiento: la aprobación original puede vencer
    // mientras el titular revisa el precio. Si nunca se envió, no hay dinero incierto.
    try {
      const initial=this.getDecisionOrNull(row.decision_inicial_id)!;
      assertCanExecuteInBelo({decisionInicial:initial,aprobacion:this.approvals.obtenerPorPropuestaId(row.propuesta_id),decisionReevaluacion:this.getDecisionOrNull(row.decision_reevaluacion_id),nowIso});
    } catch(error) {
      if(!(error instanceof ExecutionGuardError) || this.belo.confirmacionRealEnviada?.(row.propuesta_id)!==false)throw error;
      this.belo.cancelarCotizacionNoEnviada?.(row.propuesta_id);
      this.handlePreConfirmFailure({propuesta:JSON.parse(row.propuesta_json) as Propuesta,correlacionId:row.correlacion_id,nowIso,isNotSent:true,reason:error.code});
      return this.obtenerVistaPropuestaPadreInternal(actor,row.propuesta_id,nowIso);
    }
    try {
      const accepted=withImmediateTransaction(this.db,()=>{
        if(this.belo.aprobacionCotizacionPendiente?.(row.propuesta_id))return false;
        if(!this.belo.registrarAprobacionCotizacion!(row.propuesta_id,input.referencia_proveedor,input.hash_cotizacion,actor.usuario_id))return false;
        this.audit.appendInTx({evento_id:this.nextId("aud"),ts:nowIso,familia_id:row.familia_id,billetera_id:row.billetera_id,propuesta_id:row.propuesta_id,correlacion_id:row.correlacion_id,actor:{tipo:"padre",id:actor.usuario_id},accion:"aprobacion_decidida",de_estado:"ejecutando",a_estado:"ejecutando",motivos:[],payload:{aprobacion_cotizacion_real:true,referencia_proveedor:input.referencia_proveedor,hash_cotizacion:input.hash_cotizacion},explicacion:null});
        return true;
      });
      if(accepted){
        try { await this.reintentarConfirmTrasNoEncontrada(actor,row,JSON.parse(row.propuesta_json) as Propuesta,nowIso,true); }
        finally { if(this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false)this.belo.limpiarAprobacionCotizacion?.(row.propuesta_id); }
      }
    } catch(error) {
      if(error instanceof BeloRequestNotSentError && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false){
        throw new DomainError({codigo:"proveedor_no_disponible",httpStatus:409,mensaje:`No se envió el pago a Belo. ${error.message}`,reintentable:true,detalle:{confirmacion_enviada:false}});
      }
      throw error;
    }
    return this.obtenerVistaPropuestaPadreInternal(actor,row.propuesta_id,this.nowIso());
  }

  public async conciliarPropuesta(
    actor: ActorSession,
    input: ConciliarPropuestaInput
  ): Promise<PropuestaViewPadre> {
    assertCanDecideApproval(actor);
    const nowIso = input.now_iso ?? this.nowIso();
    const row = this.getPropuestaRowOrNotFound(input.propuesta_id);
    assertSameFamilyOrNotFound(actor, row.familia_id, row.billetera_id);

    if(this.belo.confirmacionRealEnCurso?.(row.propuesta_id))return this.obtenerVistaPropuestaPadreInternal(actor,row.propuesta_id,nowIso);
    // Solo se concilia una confirmación aprobada que ya salió hacia Belo. Si aún no se envió,
    // no hay nada que buscar y consultar consumiría intentos hasta requiere_revision.
    const realConfirmPending = this.belo.requiresQuoteApproval === true && row.estado === "ejecutando" && this.belo.aprobacionCotizacionPendiente?.(row.propuesta_id)===true && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===true;
    const realNeedsReview=this.belo.requiresQuoteApproval===true && row.estado==="requiere_revision" && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===true;
    if (row.estado !== "incierta" && row.estado !== "pendiente_proveedor" && !realConfirmPending && !realNeedsReview) {
      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    const propuesta = JSON.parse(row.propuesta_json) as Propuesta;
    const consulta: ConsultaReferencia = {
      schema_version: "1.1.0",
      tipo_mensaje: "consulta_referencia",
      operacion: "consultar_operacion",
      referencia_externa: propuesta.propuesta_id,
      referencia_proveedor: row.referencia_proveedor,
      billetera_id: propuesta.billetera_id,
      desde: row.creada_en,
      plazo_ms: 5000,
    };

    const respuesta: RespuestaConsulta = await this.belo.consultarOperacion(consulta);
    const estadoActual = row.estado;
    // Desde requiere_revision solo una evidencia concluyente cambia el estado: sin hallazgo no se
    // reenvía el confirm ni se repite la auditoría de conciliación agotada en cada clic.
    if (realNeedsReview && (respuesta.hallazgo === "no_encontrada" || respuesta.hallazgo === "consulta_fallida")) {
      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    if (respuesta.hallazgo === "encontrada_confirmada") {
      const refProv = respuesta.referencia_proveedor ?? row.referencia_proveedor ?? propuesta.propuesta_id;
      const etiqueta =
        propuesta.comercio?.nombre ??
        propuesta.contraparte?.nombre ??
        propuesta.contraparte?.contacto_id ??
        propuesta.categoria;

      withImmediateTransaction(this.db, () => {
        const updatedSaldo = this.ledger.confirmarReservaComoDebito({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          movimiento_id: this.nextId("mov"),
          tipo_movimiento: propuesta.tipo === "transferencia_p2p" ? "transferencia_p2p" : "compra",
          etiqueta,
          referencia_proveedor: refProv,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: row.correlacion_id,
          now_iso: nowIso,
          de_estado: estadoActual,
          a_estado: "ejecutada",
          accion_auditoria: "conciliacion_resuelta",
          actor_auditoria: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
          comision: respuesta.comision ?? {
            unidades_menores: 0,
            exponente: propuesta.monto.exponente,
            moneda: propuesta.monto.moneda,
          },
          payload_extra: { hallazgo: respuesta.hallazgo },
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "ejecutada",
          motivos: [],
          saldo: updatedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: estadoActual,
          hacia: "ejecutada",
          now_iso: nowIso,
          campos: { referencia_proveedor: refProv, explicacion_json: JSON.stringify(exp) },
        });

        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: row.propuesta_id,
          correlacion_id: row.correlacion_id,
          actor: ACTOR_EXPLICACION_PLANTILLA,
          accion: "explicacion_generada",
          de_estado: "ejecutada",
          a_estado: "ejecutada",
          motivos: [],
          payload: { destinatario: "padre_y_nino" },
          explicacion: exp,
        });
      });

      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    if (respuesta.hallazgo === "encontrada_rechazada") {
      withImmediateTransaction(this.db, () => {
        const updatedSaldo = this.ledger.liberarReserva({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: row.correlacion_id,
          now_iso: nowIso,
          de_estado: estadoActual,
          a_estado: "fallida",
          accion_auditoria: "conciliacion_resuelta",
          actor_auditoria: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
          payload_extra: {
            hallazgo: respuesta.hallazgo,
            motivo_rechazo: respuesta.motivo_rechazo ?? null,
            referencia_proveedor: respuesta.referencia_proveedor ?? row.referencia_proveedor,
          },
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "fallida",
          motivos: [],
          saldo: updatedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: estadoActual,
          hacia: "fallida",
          now_iso: nowIso,
          campos: { explicacion_json: JSON.stringify(exp) },
        });
      });

      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    if (respuesta.hallazgo === "no_encontrada") {
      // D9 y 02-flujos F5: la cotización nunca se confirmó. Se repite el mismo confirm con la misma
      // referencia_proveedor (intento siguiente), nunca una cotización nueva y nunca se libera a ciegas.
      await this.reintentarConfirmTrasNoEncontrada(actor, row, propuesta, nowIso);
      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    if (respuesta.hallazgo === "encontrada_pendiente") {
      // Segun ejecucion.schema.json, encontrada_pendiente lleva o mantiene la propuesta en pendiente_proveedor.
      const nextAttempts = row.intentos_conciliacion + 1;
      const refProv = respuesta.referencia_proveedor ?? row.referencia_proveedor;
      withImmediateTransaction(this.db, () => {
        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: estadoActual,
          hacia: "pendiente_proveedor",
          now_iso: nowIso,
          campos: { referencia_proveedor: refProv, intentos_conciliacion: nextAttempts },
        });

        if (estadoActual === "incierta") {
          this.audit.appendInTx({
            evento_id: this.nextId("aud"),
            ts: nowIso,
            familia_id: row.familia_id,
            billetera_id: row.billetera_id,
            propuesta_id: row.propuesta_id,
            correlacion_id: row.correlacion_id,
            actor: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
            accion: "ejecucion_pendiente",
            de_estado: "incierta",
            a_estado: "pendiente_proveedor",
            motivos: [],
            comision: respuesta.comision ?? null,
            payload: {
              referencia_proveedor: refProv,
              expira_en: respuesta.expira_en ?? null,
              hallazgo: respuesta.hallazgo,
            },
            explicacion: null,
          });
        }
      });
      return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
    }

    // consulta_fallida: incrementar intentos y pasar a requiere_revision si se agotan, SIEMPRE reteniendo la reserva.
    const nextAttempts = row.intentos_conciliacion + 1;
    const exhausted = nextAttempts >= this.maxReconciliationAttempts;
    const nextState: EstadoPropuesta = exhausted ? "requiere_revision" : estadoActual;

    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: row.propuesta_id,
        desde: estadoActual,
        hacia: nextState,
        now_iso: nowIso,
        campos: { intentos_conciliacion: nextAttempts },
      });

      if (exhausted) {
        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: row.propuesta_id,
          correlacion_id: row.correlacion_id,
          actor: { tipo: "sistema", id: "orquestador" },
          accion: "conciliacion_agotada",
          de_estado: estadoActual,
          a_estado: "requiere_revision",
          motivos: [],
          payload: {
            intentos: nextAttempts,
            referencia_proveedor: row.referencia_proveedor,
            hallazgo: respuesta.hallazgo,
          },
          explicacion: null,
        });
      }
    });

    return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
  }

  public resolverRevisionManual(
    actor: ActorSession,
    input: ResolverRevisionManualInput
  ): PropuestaViewPadre {
    const actorDecision = assertCanDecideApproval(actor);
    const nowIso = input.now_iso ?? this.nowIso();
    const row = this.getPropuestaRowOrNotFound(input.propuesta_id);
    assertSameFamilyOrNotFound(actor, row.familia_id, row.billetera_id);

    if (row.estado !== "requiere_revision") {
      throw new DomainError({
        codigo: "ya_decidida",
        httpStatus: 409,
        mensaje: `La propuesta '${row.propuesta_id}' no esta en estado 'requiere_revision' (actual: '${row.estado}').`,
      });
    }

    const propuesta = JSON.parse(row.propuesta_json) as Propuesta;

    if (input.resolucion === "confirmar") {
      const refProv = row.referencia_proveedor ?? `manual_${propuesta.propuesta_id}`;
      const etiqueta =
        propuesta.comercio?.nombre ??
        propuesta.contraparte?.nombre ??
        propuesta.contraparte?.contacto_id ??
        propuesta.categoria;

      withImmediateTransaction(this.db, () => {
        const updatedSaldo = this.ledger.confirmarReservaComoDebito({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          movimiento_id: this.nextId("mov"),
          tipo_movimiento: propuesta.tipo === "transferencia_p2p" ? "transferencia_p2p" : "compra",
          etiqueta,
          referencia_proveedor: refProv,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: row.correlacion_id,
          now_iso: nowIso,
          de_estado: "requiere_revision",
          a_estado: "ejecutada",
          accion_auditoria: "resolucion_manual",
          actor_auditoria: actorDecision,
          payload_extra: { resolucion: "confirmar" },
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "ejecutada",
          motivos: [],
          saldo: updatedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: "requiere_revision",
          hacia: "ejecutada",
          now_iso: nowIso,
          campos: { explicacion_json: JSON.stringify(exp) },
        });
      });
    } else {
      withImmediateTransaction(this.db, () => {
        const updatedSaldo = this.ledger.liberarReserva({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: row.correlacion_id,
          now_iso: nowIso,
          de_estado: "requiere_revision",
          a_estado: "fallida",
          accion_auditoria: "resolucion_manual",
          actor_auditoria: actorDecision,
          payload_extra: { resolucion: "liberar" },
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "fallida",
          motivos: [],
          saldo: updatedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: row.propuesta_id,
          desde: "requiere_revision",
          hacia: "fallida",
          now_iso: nowIso,
          campos: { explicacion_json: JSON.stringify(exp) },
        });
      });
    }

    return this.obtenerVistaPropuestaPadreInternal(actor, row.propuesta_id, nowIso);
  }

  public async congelarBilleteraYCancelarPendientes(
    actor: ActorSession,
    params: { billetera_id: string; now_iso?: string; correlacion_id?: string }
  ): Promise<{ saldo: Saldo; canceladas: Aprobacion[] }> {
    assertCanFreezeWallet(actor);
    const actorCongela: Actor = {
      tipo: actor.rol === "cotutor" ? "cotutor" : "padre",
      id: actor.usuario_id,
    };
    const nowIso = params.now_iso ?? this.nowIso();
    const correlacionId = params.correlacion_id ?? `corr_freeze_${params.billetera_id}`.slice(0, 64);

    const saldo = this.ledger.congelarBilletera(actor, {
      billetera_id: params.billetera_id,
      evento_auditoria_id: this.nextId("aud"),
      correlacion_id: correlacionId,
      now_iso: nowIso,
    });

    const canceladas = withImmediateTransaction(this.db, () => {
      const expired = this.approvals.materializarExpiracionPerezosaInTx({
        billetera_id: params.billetera_id,
        now_iso: nowIso,
        correlacionIdFor: (propId) => `corr_${propId}`,
      });
      this.syncExpiredApprovalsToProposalsInTx(expired, nowIso);

      const canceled = this.approvals.cancelarAprobacionesPendientesPorBilleteraInTx({
        billetera_id: params.billetera_id,
        motivo: "billetera_congelada",
        now_iso: nowIso,
        actor: actorCongela,
        correlacionIdFor: (propId) => `corr_${propId}`,
      });
      for (const item of canceled) {
        this.db
          .prepare(
            `UPDATE propuestas SET estado = 'cancelada', actualizada_en = ? WHERE propuesta_id = ? AND estado = 'pendiente_aprobacion'`
          )
          .run(nowIso, item.aprobacion.propuesta_id);
      }
      return canceled.map((c) => c.aprobacion);
    });

    await this.freezeCardSafe(
      saldo.familia_id,
      params.billetera_id,
      null,
      correlacionId,
      "pedido_titular",
      nowIso,
      actorCongela
    );

    return { saldo, canceladas };
  }

  public obtenerVistaPropuesta(
    actor: ActorSession,
    propuestaId: string,
    nowIso = this.nowIso()
  ): PropuestaViewPadre | PropuestaViewKids {
    const padreView = this.obtenerVistaPropuestaPadreInternal(actor, propuestaId, nowIso);
    if (actor.rol === "hijo") {
      return this.toKidsView(padreView);
    }
    return padreView;
  }

  public toKidsView(view: PropuestaViewPadre): PropuestaViewKids {
    // El perfil Kids nunca recibe senales, scores ni campos internos de riesgo ni explicacion para_padre.
    return {
      propuesta_id: view.propuesta.propuesta_id,
      billetera_id: view.propuesta.billetera_id,
      tipo: view.propuesta.tipo,
      monto: view.propuesta.monto,
      categoria: view.propuesta.categoria,
      ...(view.propuesta.comercio ? { comercio: view.propuesta.comercio } : {}),
      ...(view.propuesta.contraparte ? { contraparte: view.propuesta.contraparte } : {}),
      estado: view.estado,
      aprobacion_id: view.aprobacion?.aprobacion_id ?? null,
      expira_en: view.aprobacion?.expira_en ?? null,
      motivo_nino: view.explicacion?.para_nino ?? null,
      creada_en: view.propuesta.creada_en,
      actualizada_en: view.actualizada_en,
      saldo: view.saldo,
      ...(view.replayed !== undefined ? { replayed: view.replayed } : {}),
    };
  }

  public listarBandejaPadre(
    actor: ActorSession,
    billeteraId: string,
    nowIso = this.nowIso()
  ): {
    billetera_id: string;
    saldo: Saldo;
    aprobaciones: Aprobacion[];
    propuestas: PropuestaViewPadre[];
  } {
    const wallet = this.getWalletMetaOrNotFound(billeteraId);
    assertCanReadWalletAndMovements(actor, wallet.familia_id, wallet.hijo_usuario_id, billeteraId);
    if (actor.rol === "hijo") {
      throw new DomainError({
        codigo: "sin_permiso",
        httpStatus: 403,
        mensaje: "Solo el titular o cotutor puede consultar la bandeja de Padre.",
      });
    }

    this.materializarExpiracionesPorBilletera(billeteraId, nowIso);
    const aprobaciones = this.approvals.listarAprobacionesBilletera(actor, billeteraId, nowIso);
    const saldo = this.ledger.obtenerSaldo(actor, billeteraId);

    const aprobacionByPropId = new Map<string, Aprobacion>();
    for (const apr of aprobaciones) {
      aprobacionByPropId.set(apr.propuesta_id, apr);
    }

    const decisionRows = this.db
      .prepare("SELECT decision_id, decision_json FROM decisiones WHERE billetera_id = ?")
      .all(billeteraId) as Array<{ decision_id: string; decision_json: string }>;
    const decisionById = new Map<string, Decision>();
    for (const d of decisionRows) {
      decisionById.set(d.decision_id, JSON.parse(d.decision_json) as Decision);
    }

    const rows = this.db
      .prepare("SELECT * FROM propuestas WHERE billetera_id = ? ORDER BY creada_en DESC")
      .all(billeteraId) as unknown as PropuestaRow[];

    const propuestas: PropuestaViewPadre[] = rows.map((row) => ({
      propuesta: JSON.parse(row.propuesta_json) as Propuesta,
      hash_propuesta: row.hash_propuesta,
      correlacion_id: row.correlacion_id,
      estado: row.estado,
      decision_inicial: row.decision_inicial_id
        ? (decisionById.get(row.decision_inicial_id) ?? null)
        : null,
      aprobacion: aprobacionByPropId.get(row.propuesta_id) ?? null,
      decision_reevaluacion: row.decision_reevaluacion_id
        ? (decisionById.get(row.decision_reevaluacion_id) ?? null)
        : null,
      referencia_proveedor: row.referencia_proveedor,
      cotizacion: row.cotizacion_json
        ? (JSON.parse(row.cotizacion_json) as CotizacionEjecucion)
        : null,
      ultimo_resultado_ejecucion: row.ultimo_resultado_ejecucion_json
        ? (JSON.parse(row.ultimo_resultado_ejecucion_json) as ResultadoEjecucion)
        : null,
      explicacion: row.explicacion_json
        ? (JSON.parse(row.explicacion_json) as PropuestaViewPadre["explicacion"])
        : null,
      intentos_conciliacion: row.intentos_conciliacion,
      actualizada_en: row.actualizada_en,
      saldo,
    }));

    return { billetera_id: billeteraId, saldo, aprobaciones, propuestas };
  }

  private async reservarYEjecutarPropuesta(params: {
    actor: ActorSession;
    propuesta: Propuesta;
    correlacionId: string;
    decisionInicial: Decision;
    aprobacion: Aprobacion | null;
    decisionReevaluacion: Decision | null;
    saldoVersionEsperada: number;
    nowIso: string;
    riesgoContexto?: Partial<Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">>;
  }): Promise<void> {
    const {
      actor,
      propuesta,
      correlacionId,
      decisionInicial,
      aprobacion,
      nowIso,
    } = params;
    let activeDecisionReeval = params.decisionReevaluacion;
    let expectedVersion = params.saldoVersionEsperada;
    let reservedSaldo: Saldo | null = null;

    // Reserva tardia con 1 reintento en caso de saldo_cambiado concurrente (con reevaluacion previa).
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        reservedSaldo = withImmediateTransaction(this.db, () => {
          const saldoReservado = this.ledger.reservarFondos({
            billetera_id: propuesta.billetera_id,
            propuesta_id: propuesta.propuesta_id,
            unidades_menores: propuesta.monto.unidades_menores,
            saldo_version_esperada: expectedVersion,
            evento_auditoria_id: this.nextId("aud"),
            correlacion_id: correlacionId,
            now_iso: nowIso,
            de_estado: "aprobada",
            a_estado: "reservada",
          });
          this.transicionarPropuestaInTx({
            propuesta_id: propuesta.propuesta_id,
            desde: "aprobada",
            hacia: "reservada",
            now_iso: nowIso,
          });
          return saldoReservado;
        });
        break;
      } catch (error) {
        if (error instanceof DomainError && error.codigo === "saldo_cambiado" && attempt === 0) {
          const freshSaldo = this.ledger.obtenerSaldo(actor, propuesta.billetera_id);
          const freshPolitica = this.families.obtenerPoliticaVigente(actor, propuesta.billetera_id);
          const wallet = this.getWalletMetaOrNotFound(propuesta.billetera_id);
          const edadMenor = this.getUserAge(wallet.hijo_usuario_id);
          const riskCtx = this.buildRiskContext(
            propuesta.billetera_id,
            freshPolitica,
            params.riesgoContexto
          );

          if (aprobacion) {
            const reevalRetry = this.contracts.assertValid(
              "decision",
              evaluateProposalDecision({
                decision_id: this.nextId("dec"),
                propuesta,
                politica: freshPolitica,
                saldo: freshSaldo,
                momento: "reevaluacion_post_aprobacion",
                aprobacion,
                edad_menor: edadMenor,
                ttl_aprobacion_segundos: decisionInicial.ttl_aprobacion_segundos ?? undefined,
                evaluado_en: nowIso,
                riesgo_contexto: riskCtx,
                contracts: this.contracts,
              })
            );
            withImmediateTransaction(this.db, () => {
              this.persistDecisionInTx(propuesta.familia_id, propuesta.billetera_id, reevalRetry);
              this.db
                .prepare("UPDATE propuestas SET decision_reevaluacion_id = ?, actualizada_en = ? WHERE propuesta_id = ?")
                .run(reevalRetry.decision_id, nowIso, propuesta.propuesta_id);
            });
            activeDecisionReeval = reevalRetry;
            if (reevalRetry.resultado_final !== "PERMITIR") {
              this.markBlockedPostAttempt(propuesta, correlacionId, freshSaldo, reevalRetry, nowIso);
              return;
            }
          }
          expectedVersion = freshSaldo.version;
          continue;
        }

        const freshSaldo = this.ledger.obtenerSaldo(actor, propuesta.billetera_id);
        const motivosFallo: CodigoMotivo[] =
          error instanceof DomainError && error.codigo === "saldo_insuficiente" ? ["saldo_insuficiente"] : [];
        const exp = buildTemplateExplanation({
          propuesta,
          estado: "fallida",
          motivos: motivosFallo,
          saldo: freshSaldo,
        });
        withImmediateTransaction(this.db, () => {
          this.transicionarPropuestaInTx({
            propuesta_id: propuesta.propuesta_id,
            desde: "aprobada",
            hacia: "fallida",
            now_iso: nowIso,
            campos: { explicacion_json: JSON.stringify(exp) },
          });
          this.audit.appendInTx({
            evento_id: this.nextId("aud"),
            ts: nowIso,
            familia_id: propuesta.familia_id,
            billetera_id: propuesta.billetera_id,
            propuesta_id: propuesta.propuesta_id,
            correlacion_id: correlacionId,
            actor: { tipo: "sistema", id: "orquestador" },
            accion: "ejecucion_rechazada",
            de_estado: "aprobada",
            a_estado: "fallida",
            motivos: motivosFallo,
            payload: {
              motivo: "reserva_fallida",
              codigo_error: error instanceof DomainError ? error.codigo : "error_interno",
            },
            explicacion: null,
          });
        });
        return;
      }
    }

    if (!reservedSaldo) {
      return;
    }

    const claveExec = `bk-exec-${propuesta.propuesta_id}`;
    const operacion: SolicitudEjecucion["operacion"] =
      propuesta.tipo === "transferencia_p2p" ? "transferir" : "pagar_comercio";

    const quoteRequest: SolicitudEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "solicitud_ejecucion",
      operacion,
      fase: "cotizar",
      clave_idempotencia: claveExec,
      referencia_externa: propuesta.propuesta_id,
      propuesta_id: propuesta.propuesta_id,
      billetera_id: propuesta.billetera_id,
      monto: propuesta.monto,
      ...(propuesta.comercio ? { comercio: propuesta.comercio } : {}),
      ...(propuesta.contraparte ? { contraparte: propuesta.contraparte } : {}),
      intento: 1,
      plazo_ms: 5000,
      solicitada_en: nowIso,
    };

    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: propuesta.propuesta_id,
        desde: "reservada",
        hacia: "ejecutando",
        now_iso: nowIso,
      });
      this.ledger.actualizarEstadoReservaActivaInTx({
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        estado_ejecucion: "ejecutando",
        now_iso: nowIso,
      });

      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "ejecucion_solicitada",
        de_estado: "reservada",
        a_estado: "ejecutando",
        motivos: [],
        payload: {
          clave_idempotencia: claveExec,
          intento: 1,
          fase: "cotizar",
        },
        explicacion: null,
      });
    });

    let cotizacion: CotizacionEjecucion;
    try {
      const quoteRes = await executeThroughOrchestratorGuard(
        this.belo,
        {
          decisionInicial,
          aprobacion,
          decisionReevaluacion: activeDecisionReeval,
          nowIso,
        },
        quoteRequest
      );
      if (quoteRes.tipo_mensaje !== "cotizacion") {
        throw new Error(`Respuesta inesperada en fase cotizar: ${quoteRes.tipo_mensaje}`);
      }
      cotizacion = quoteRes;
    } catch (error) {
      await this.handlePreConfirmFailure({
        propuesta,
        correlacionId,
        nowIso,
        isNotSent: error instanceof BeloRequestNotSentError,
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE propuestas
           SET referencia_proveedor = ?, cotizacion_json = ?, actualizada_en = ?
           WHERE propuesta_id = ?`
        )
        .run(
          cotizacion.referencia_proveedor,
          JSON.stringify(cotizacion),
          nowIso,
          propuesta.propuesta_id
        );

      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
        accion: "cotizacion_recibida",
        de_estado: "ejecutando",
        a_estado: "ejecutando",
        motivos: [],
        comision: cotizacion.comision,
        payload: {
          referencia_proveedor: cotizacion.referencia_proveedor,
          expira_en: cotizacion.expira_en,
          monto_cotizado: cotizacion.monto,
        },
        explicacion: null,
      });
    });

    const quoteMatch = verifyQuoteMatchesExpectedAmount(propuesta.monto, cotizacion.monto);
    if (!quoteMatch.matches) {
      withImmediateTransaction(this.db, () => {
        this.transicionarPropuestaInTx({
          propuesta_id: propuesta.propuesta_id,
          desde: "ejecutando",
          hacia: "fallida",
          now_iso: nowIso,
        });
        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: propuesta.familia_id,
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          correlacion_id: correlacionId,
          actor: { tipo: "sistema", id: "orquestador" },
          accion: "ejecucion_rechazada",
          de_estado: "ejecutando",
          a_estado: "fallida",
          motivos: [],
          payload: {
            motivo: "cotizacion_monto_distinto",
            referencia_proveedor: cotizacion.referencia_proveedor,
            monto_propuesta: propuesta.monto,
            monto_cotizado: cotizacion.monto,
          },
          explicacion: null,
        });

        const freedSaldo = this.ledger.liberarReserva({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: correlacionId,
          now_iso: nowIso,
          de_estado: "fallida",
          a_estado: "fallida",
          payload_extra: { motivo: "cotizacion_monto_distinto" },
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "fallida",
          motivos: [],
          saldo: freedSaldo,
        });
        this.db
          .prepare("UPDATE propuestas SET explicacion_json = ? WHERE propuesta_id = ?")
          .run(JSON.stringify(exp), propuesta.propuesta_id);
      });
      return;
    }

    // Si el adapter requiere aprobación de cotización, se conserva la reserva; el titular debe aprobar esa
    // cotización exacta en una acción posterior antes de enviar el confirm.
    if (this.belo.requiresQuoteApproval === true) return;

    // Guardia previa al confirm (03-estados §6): entre cotizar y confirmar pudo congelarse la billetera,
    // cambiar la propuesta o la reserva, o vencer la cotización.
    if (!this.verificarGuardiaPreConfirm({ actor, propuesta, cotizacion, correlacionId, nowIso, desde: "ejecutando" })) {
      return;
    }

    const confirmRequest: SolicitudEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "solicitud_ejecucion",
      operacion,
      fase: "confirmar",
      referencia_proveedor: cotizacion.referencia_proveedor,
      clave_idempotencia: claveExec,
      referencia_externa: propuesta.propuesta_id,
      propuesta_id: propuesta.propuesta_id,
      billetera_id: propuesta.billetera_id,
      monto: propuesta.monto,
      ...(propuesta.comercio ? { comercio: propuesta.comercio } : {}),
      ...(propuesta.contraparte ? { contraparte: propuesta.contraparte } : {}),
      intento: 1,
      plazo_ms: 5000,
      solicitada_en: nowIso,
    };

    withImmediateTransaction(this.db, () => {
      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "ejecucion_solicitada",
        de_estado: "ejecutando",
        a_estado: "ejecutando",
        motivos: [],
        payload: {
          clave_idempotencia: claveExec,
          intento: 1,
          fase: "confirmar",
          referencia_proveedor: cotizacion.referencia_proveedor,
        },
        explicacion: null,
      });
    });

    let confirmRes: ResultadoEjecucion;
    try {
      const rawRes = await executeThroughOrchestratorGuard(
        this.belo,
        {
          decisionInicial,
          aprobacion,
          decisionReevaluacion: activeDecisionReeval,
          nowIso,
        },
        confirmRequest
      );
      if (rawRes.tipo_mensaje !== "resultado_ejecucion") {
        throw new Error(`Respuesta inesperada en fase confirmar: ${rawRes.tipo_mensaje}`);
      }
      confirmRes = rawRes;
    } catch (error) {
      if (error instanceof BeloRequestNotSentError) {
        await this.handlePreConfirmFailure({
          propuesta,
          correlacionId,
          nowIso,
          isNotSent: true,
          reason: error.message,
        });
        return;
      }

      withImmediateTransaction(this.db, () => {
        this.transicionarPropuestaInTx({
          propuesta_id: propuesta.propuesta_id,
          desde: "ejecutando",
          hacia: "incierta",
          now_iso: nowIso,
        });

        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: propuesta.familia_id,
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          correlacion_id: correlacionId,
          actor: { tipo: "sistema", id: "orquestador" },
          accion: "ejecucion_incierta",
          de_estado: "ejecutando",
          a_estado: "incierta",
          motivos: [],
          payload: {
            referencia_proveedor: cotizacion.referencia_proveedor,
            error: error instanceof Error ? error.message : String(error),
          },
          explicacion: null,
        });
      });
      return;
    }

    await this.applyExecutionOutcome({
      propuesta,
      correlacionId,
      cotizacion,
      resultado: confirmRes,
      nowIso,
    });
  }

  private async applyExecutionOutcome(params: {
    propuesta: Propuesta;
    correlacionId: string;
    cotizacion: CotizacionEjecucion;
    resultado: ResultadoEjecucion;
    nowIso: string;
    desde?: EstadoPropuesta;
  }): Promise<void> {
    const { propuesta, correlacionId, cotizacion, resultado, nowIso } = params;
    const desde: EstadoPropuesta = params.desde ?? "ejecutando";
    const refProv = resultado.referencia_proveedor ?? cotizacion.referencia_proveedor;

    if (resultado.resultado === "confirmado") {
      const etiqueta =
        propuesta.comercio?.nombre ??
        propuesta.contraparte?.nombre ??
        propuesta.contraparte?.contacto_id ??
        propuesta.categoria;

      withImmediateTransaction(this.db, () => {
        const updatedSaldo = this.ledger.confirmarReservaComoDebito({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          movimiento_id: this.nextId("mov"),
          tipo_movimiento: propuesta.tipo === "transferencia_p2p" ? "transferencia_p2p" : "compra",
          etiqueta,
          referencia_proveedor: refProv,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: correlacionId,
          now_iso: nowIso,
          de_estado: desde,
          a_estado: "ejecutada",
          actor_auditoria: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
          comision: resultado.comision ?? cotizacion.comision,
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "ejecutada",
          motivos: [],
          saldo: updatedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: propuesta.propuesta_id,
          desde,
          hacia: "ejecutada",
          now_iso: nowIso,
          campos: {
            referencia_proveedor: refProv,
            ultimo_resultado_ejecucion_json: JSON.stringify(resultado),
            explicacion_json: JSON.stringify(exp),
          },
        });

        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: propuesta.familia_id,
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          correlacion_id: correlacionId,
          actor: ACTOR_EXPLICACION_PLANTILLA,
          accion: "explicacion_generada",
          de_estado: "ejecutada",
          a_estado: "ejecutada",
          motivos: [],
          payload: { destinatario: "padre_y_nino" },
          explicacion: exp,
        });
      });
      return;
    }

    if (resultado.resultado === "rechazado") {
      withImmediateTransaction(this.db, () => {
        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: propuesta.familia_id,
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          correlacion_id: correlacionId,
          actor: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
          accion: "ejecucion_rechazada",
          de_estado: desde,
          a_estado: "fallida",
          motivos: [],
          payload: {
            referencia_proveedor: refProv,
            motivo_rechazo: resultado.motivo_rechazo,
          },
          explicacion: null,
        });

        const freedSaldo = this.ledger.liberarReserva({
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          evento_auditoria_id: this.nextId("aud"),
          correlacion_id: correlacionId,
          now_iso: nowIso,
          de_estado: "fallida",
          a_estado: "fallida",
        });

        const exp = buildTemplateExplanation({
          propuesta,
          estado: "fallida",
          motivos: [],
          saldo: freedSaldo,
        });

        this.transicionarPropuestaInTx({
          propuesta_id: propuesta.propuesta_id,
          desde,
          hacia: "fallida",
          now_iso: nowIso,
          campos: {
            referencia_proveedor: refProv,
            ultimo_resultado_ejecucion_json: JSON.stringify(resultado),
            explicacion_json: JSON.stringify(exp),
          },
        });
      });
      return;
    }

    if (resultado.resultado === "pendiente_proveedor") {
      // Mantiene reserva activa hasta conciliar liquidacion o aprobacion del titular en Belo.
      withImmediateTransaction(this.db, () => {
        this.transicionarPropuestaInTx({
          propuesta_id: propuesta.propuesta_id,
          desde,
          hacia: "pendiente_proveedor",
          now_iso: nowIso,
          campos: {
            referencia_proveedor: refProv,
            ultimo_resultado_ejecucion_json: JSON.stringify(resultado),
          },
        });

        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: propuesta.familia_id,
          billetera_id: propuesta.billetera_id,
          propuesta_id: propuesta.propuesta_id,
          correlacion_id: correlacionId,
          actor: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
          accion: "ejecucion_pendiente",
          de_estado: desde,
          a_estado: "pendiente_proveedor",
          motivos: [],
          comision: resultado.comision ?? cotizacion.comision,
          payload: {
            referencia_proveedor: refProv,
            causa_pendiente: resultado.causa_pendiente ?? null,
            expira_en: resultado.expira_en ?? null,
          },
          explicacion: null,
        });
      });
      return;
    }

    // resultado === "incierto": mantiene la reserva retenida (D9) hasta conciliar por referencia_proveedor.
    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: propuesta.propuesta_id,
        desde,
        hacia: "incierta",
        now_iso: nowIso,
        campos: {
          referencia_proveedor: refProv,
          ultimo_resultado_ejecucion_json: JSON.stringify(resultado),
        },
      });

      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "proveedor", id: `belo_${this.belo.mode}` },
        accion: "ejecucion_incierta",
        de_estado: desde,
        a_estado: "incierta",
        motivos: [],
        payload: {
          referencia_proveedor: refProv,
          causa_incertidumbre: resultado.causa_incertidumbre,
        },
        explicacion: null,
      });
    });
  }

  /**
   * Guardia previa al confirm (03-estados §6, D9). Justo antes de confirmar revalida, en una sola
   * transacción, lo que pudo cambiar desde la cotización: estado y hash de la propuesta, billetera
   * activa, reserva activa por el mismo monto y vigencia de la cotización. Si algo no se cumple, no
   * confirma. En la ejecución normal (`alFallar: "fallida"`, el confirm nunca salió) audita
   * `ejecucion_rechazada`, libera la reserva y deja la propuesta `fallida`. En la conciliación
   * (`alFallar: "requiere_revision"`) un confirm anterior pudo haber llegado al proveedor, así que no se
   * libera nada: la propuesta pasa a `requiere_revision` con la reserva retenida (03-estados, D9).
   * Devuelve true solo si se puede confirmar.
   */
  private verificarGuardiaPreConfirm(params: {
    actor: ActorSession;
    propuesta: Propuesta;
    cotizacion: CotizacionEjecucion;
    correlacionId: string;
    nowIso: string;
    desde: EstadoPropuesta;
    alFallar?: "fallida" | "requiere_revision";
    intentosConciliacion?: number;
  }): boolean {
    const { actor, propuesta, cotizacion, correlacionId, nowIso, desde } = params;
    return withImmediateTransaction(this.db, () => {
      const row = this.getPropuestaRowOrNotFound(propuesta.propuesta_id);
      const saldo = this.ledger.obtenerSaldo(actor, propuesta.billetera_id);
      const reserva = saldo.reservas_activas.find((r) => r.propuesta_id === propuesta.propuesta_id);

      let motivo: string | null = null;
      const motivos: CodigoMotivo[] = [];
      if (row.estado !== desde) {
        motivo = "estado_propuesta_cambiado";
      } else if (row.hash_propuesta !== computeProposalHash(propuesta)) {
        motivo = "hash_propuesta_cambiado";
      } else if (saldo.estado_billetera !== "activa") {
        motivo = "billetera_congelada";
        motivos.push("billetera_congelada");
      } else if (!reserva || reserva.unidades_menores !== propuesta.monto.unidades_menores) {
        motivo = "reserva_ausente";
      } else if (
        // La vigencia se mide con el reloj en el momento del confirm, no con la hora de inicio del pedido.
        Date.parse(cotizacion.expira_en) <= Math.max(Date.parse(nowIso), this.clock().getTime())
      ) {
        motivo = "cotizacion_vencida";
      }

      if (!motivo) {
        return true;
      }
      if (row.estado !== desde) {
        // Otro proceso ya movió la propuesta: no se toca nada más.
        return false;
      }

      if (params.alFallar === "requiere_revision") {
        this.marcarConciliacionAgotada(
          row,
          params.intentosConciliacion ?? row.intentos_conciliacion + 1,
          "no_encontrada",
          nowIso,
          motivo
        );
        return false;
      }

      this.transicionarPropuestaInTx({
        propuesta_id: propuesta.propuesta_id,
        desde,
        hacia: "fallida",
        now_iso: nowIso,
      });
      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "ejecucion_rechazada",
        de_estado: desde,
        a_estado: "fallida",
        motivos,
        payload: {
          motivo,
          fase: "confirmar",
          referencia_proveedor: cotizacion.referencia_proveedor,
        },
        explicacion: null,
      });

      const saldoFinal = reserva
        ? this.ledger.liberarReserva({
            billetera_id: propuesta.billetera_id,
            propuesta_id: propuesta.propuesta_id,
            evento_auditoria_id: this.nextId("aud"),
            correlacion_id: correlacionId,
            now_iso: nowIso,
            de_estado: "fallida",
            a_estado: "fallida",
            payload_extra: { motivo },
          })
        : saldo;
      const exp = buildTemplateExplanation({ propuesta, estado: "fallida", motivos, saldo: saldoFinal });
      this.db
        .prepare("UPDATE propuestas SET explicacion_json = ? WHERE propuesta_id = ?")
        .run(JSON.stringify(exp), propuesta.propuesta_id);
      return false;
    });
  }

  /**
   * Conciliación con hallazgo `no_encontrada` (02-flujos F5, D9): la cotización nunca se confirmó en el
   * proveedor. Se repite el mismo confirm con la misma `referencia_proveedor` y el intento siguiente,
   * nunca una cotización nueva. La reserva se conserva hasta que el resultado la resuelva; si los
   * intentos se agotan sin resolver, la propuesta pasa a `requiere_revision`.
   */
  private async reintentarConfirmTrasNoEncontrada(
    actor: ActorSession,
    row: PropuestaRow,
    propuesta: Propuesta,
    nowIso: string,
    primeraConfirmacionReal = false
  ): Promise<void> {
    const desde = row.estado;
    const intentosConciliacion = row.intentos_conciliacion + (primeraConfirmacionReal ? 0 : 1);

    if (!row.cotizacion_json || !row.referencia_proveedor) {
      this.marcarConciliacionAgotada(row, intentosConciliacion, "no_encontrada", nowIso);
      return;
    }
    const cotizacion = JSON.parse(row.cotizacion_json) as CotizacionEjecucion;

    if (
      !this.verificarGuardiaPreConfirm({
        actor,
        propuesta,
        cotizacion,
        correlacionId: row.correlacion_id,
        nowIso,
        desde,
        alFallar: primeraConfirmacionReal && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false ? "fallida" : "requiere_revision",
        intentosConciliacion,
      })
    ) {
      if(primeraConfirmacionReal && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false)this.belo.cancelarCotizacionNoEnviada?.(row.propuesta_id);
      return;
    }

    const intento = intentosConciliacion + 1;
    const claveExec = `bk-exec-${propuesta.propuesta_id}`;
    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: row.propuesta_id,
        desde,
        hacia: desde,
        now_iso: nowIso,
        campos: { intentos_conciliacion: intentosConciliacion },
      });
      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: row.propuesta_id,
        correlacion_id: row.correlacion_id,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "ejecucion_solicitada",
        de_estado: desde,
        a_estado: desde,
        motivos: [],
        payload: {
          clave_idempotencia: claveExec,
          intento,
          fase: "confirmar",
          referencia_proveedor: cotizacion.referencia_proveedor,
          ...(primeraConfirmacionReal ? { aprobacion_cotizacion_real: true } : { hallazgo_previo: "no_encontrada" }),
        },
        explicacion: null,
      });
    });

    const confirmRequest: SolicitudEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "solicitud_ejecucion",
      operacion: propuesta.tipo === "transferencia_p2p" ? "transferir" : "pagar_comercio",
      fase: "confirmar",
      referencia_proveedor: cotizacion.referencia_proveedor,
      clave_idempotencia: claveExec,
      referencia_externa: propuesta.propuesta_id,
      propuesta_id: propuesta.propuesta_id,
      billetera_id: propuesta.billetera_id,
      monto: propuesta.monto,
      ...(propuesta.comercio ? { comercio: propuesta.comercio } : {}),
      ...(propuesta.contraparte ? { contraparte: propuesta.contraparte } : {}),
      intento,
      plazo_ms: 5000,
      solicitada_en: nowIso,
    };

    const decisionInicial = this.getDecisionOrNull(row.decision_inicial_id)!;
    const requiereAprobacion = decisionInicial.resultado_final === "PEDIR_APROBACION";
    let resultado: ResultadoEjecucion | null = null;
    try {
      const raw = await executeThroughOrchestratorGuard(
        this.belo,
        {
          decisionInicial,
          aprobacion: requiereAprobacion ? this.approvals.obtenerPorPropuestaId(row.propuesta_id) : null,
          decisionReevaluacion: requiereAprobacion ? this.getDecisionOrNull(row.decision_reevaluacion_id) : null,
          nowIso,
        },
        confirmRequest
      );
      if (raw.tipo_mensaje === "resultado_ejecucion") {
        resultado = raw;
      }
    } catch (error) {
      if(primeraConfirmacionReal && error instanceof BeloRequestNotSentError && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false){
        withImmediateTransaction(this.db,()=>this.audit.appendInTx({evento_id:this.nextId("aud"),ts:this.nowIso(),familia_id:row.familia_id,billetera_id:row.billetera_id,propuesta_id:row.propuesta_id,correlacion_id:row.correlacion_id,actor:{tipo:"sistema",id:"orquestador"},accion:"ejecucion_rechazada",de_estado:desde,a_estado:desde,motivos:[],payload:{motivo:"belo_no_enviado",fase:"confirmar",confirmacion_enviada:false,referencia_proveedor:cotizacion.referencia_proveedor},explicacion:null}));
        throw error;
      }
      if (error instanceof ExecutionGuardError) {
        if(primeraConfirmacionReal && this.belo.confirmacionRealEnviada?.(row.propuesta_id)===false){
          this.belo.cancelarCotizacionNoEnviada?.(row.propuesta_id);
          this.handlePreConfirmFailure({propuesta,correlacionId:row.correlacion_id,nowIso,isNotSent:true,reason:error.code,desde});
          return;
        }
        // La autorización ya no está vigente: este confirm no sale, pero el original pudo haber llegado
        // al proveedor. No se libera nada: requiere_revision con la reserva retenida.
        this.marcarConciliacionAgotada(
          this.getPropuestaRowOrNotFound(row.propuesta_id),
          intentosConciliacion,
          "no_encontrada",
          nowIso,
          `autorizacion_no_vigente:${error.code}`
        );
        return;
      }
      // Transporte: la propuesta sigue en su estado con la reserva retenida.
    }

    if (resultado) {
      await this.applyExecutionOutcome({
        propuesta,
        correlacionId: row.correlacion_id,
        cotizacion,
        resultado,
        nowIso,
        desde,
      });
    }

    const actual = this.getPropuestaRowOrNotFound(row.propuesta_id);
    if (
      (actual.estado === "incierta" || actual.estado === "pendiente_proveedor") &&
      actual.intentos_conciliacion >= this.maxReconciliationAttempts
    ) {
      this.marcarConciliacionAgotada(actual, actual.intentos_conciliacion, "no_encontrada", nowIso);
    }
  }

  private marcarConciliacionAgotada(
    row: PropuestaRow,
    intentos: number,
    hallazgo: RespuestaConsulta["hallazgo"],
    nowIso: string,
    motivo?: string
  ): void {
    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: row.propuesta_id,
        desde: row.estado,
        hacia: "requiere_revision",
        now_iso: nowIso,
        campos: { intentos_conciliacion: intentos },
      });
      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: row.propuesta_id,
        correlacion_id: row.correlacion_id,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "conciliacion_agotada",
        de_estado: row.estado,
        a_estado: "requiere_revision",
        motivos: [],
        payload: {
          intentos,
          referencia_proveedor: row.referencia_proveedor,
          hallazgo,
          ...(motivo ? { motivo } : {}),
        },
        explicacion: null,
      });
    });
  }

  private handlePreConfirmFailure(params: {
    propuesta: Propuesta;
    correlacionId: string;
    nowIso: string;
    isNotSent: boolean;
    reason: string;
    desde?: EstadoPropuesta;
  }): void {
    withImmediateTransaction(this.db, () => {
      const freed = this.ledger.liberarReserva({
        billetera_id: params.propuesta.billetera_id,
        propuesta_id: params.propuesta.propuesta_id,
        evento_auditoria_id: this.nextId("aud"),
        correlacion_id: params.correlacionId,
        now_iso: params.nowIso,
        de_estado: params.desde ?? "ejecutando",
        a_estado: "fallida",
        payload_extra: {
          motivo: params.isNotSent ? "belo_no_enviado" : "cotizacion_fallida",
          detalle: clampString(params.reason, 200),
        },
      });
      const exp = buildTemplateExplanation({
        propuesta: params.propuesta,
        estado: "fallida",
        motivos: [],
        saldo: freed,
      });
      this.transicionarPropuestaInTx({
        propuesta_id: params.propuesta.propuesta_id,
        desde: params.desde ?? "ejecutando",
        hacia: "fallida",
        now_iso: params.nowIso,
        campos: { explicacion_json: JSON.stringify(exp) },
      });
    });
  }

  private markBlockedPostAttempt(
    propuesta: Propuesta,
    correlacionId: string,
    saldo: Saldo,
    decisionReeval: Decision,
    nowIso: string
  ): void {
    const exp = buildTemplateExplanation({
      propuesta,
      estado: "bloqueada",
      motivos: decisionReeval.motivos.map((m) => m.codigo),
      saldo,
    });
    withImmediateTransaction(this.db, () => {
      this.transicionarPropuestaInTx({
        propuesta_id: propuesta.propuesta_id,
        desde: "aprobada",
        hacia: "bloqueada",
        now_iso: nowIso,
        campos: { explicacion_json: JSON.stringify(exp) },
      });

      this.audit.appendInTx({
        evento_id: this.nextId("aud"),
        ts: nowIso,
        familia_id: propuesta.familia_id,
        billetera_id: propuesta.billetera_id,
        propuesta_id: propuesta.propuesta_id,
        correlacion_id: correlacionId,
        actor: { tipo: "motor", id: "motor_reglas" },
        accion: "decision_emitida",
        de_estado: "aprobada",
        a_estado: "bloqueada",
        motivos: decisionReeval.motivos.map((m) => m.codigo),
        payload: {
          decision_id: decisionReeval.decision_id,
          resultado_final: decisionReeval.resultado_final,
          saldo_version: decisionReeval.saldo_version,
        },
        explicacion: null,
      });
    });
  }

  private async aplicarCongelamientoPorRiesgo(
    familiaId: string,
    billeteraId: string,
    propuestaId: string,
    correlacionId: string,
    nowIso: string
  ): Promise<void> {
    this.ledger.congelarBilleteraPorSistema({
      billetera_id: billeteraId,
      propuesta_id: propuestaId,
      actor: { tipo: "detector", id: "detector_riesgo" },
      motivos: ["riesgo_alto", "billetera_congelada"],
      evento_auditoria_id: this.nextId("aud"),
      correlacion_id: correlacionId,
      now_iso: nowIso,
    });

    withImmediateTransaction(this.db, () => {
      const canceled = this.approvals.cancelarAprobacionesPendientesPorBilleteraInTx({
        billetera_id: billeteraId,
        motivo: "billetera_congelada",
        now_iso: nowIso,
        actor: { tipo: "detector", id: "detector_riesgo" },
        correlacionIdFor: () => correlacionId,
      });
      for (const item of canceled) {
        this.db
          .prepare(
            "UPDATE propuestas SET estado = 'cancelada', actualizada_en = ? WHERE propuesta_id = ? AND estado = 'pendiente_aprobacion'"
          )
          .run(nowIso, item.aprobacion.propuesta_id);
      }
    });

    await this.freezeCardSafe(
      familiaId,
      billeteraId,
      propuestaId,
      correlacionId,
      "riesgo_alto",
      nowIso,
      { tipo: "detector", id: "detector_riesgo" }
    );
  }

  private async freezeCardSafe(
    familiaId: string,
    billeteraId: string,
    propuestaId: string | null,
    correlacionId: string,
    motivo: SolicitudTarjeta["motivo"],
    nowIso: string,
    actor: Actor = { tipo: "sistema", id: "orquestador" }
  ): Promise<void> {
    const tag = `evt_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const req: SolicitudTarjeta = {
      schema_version: "1.1.0",
      tipo_mensaje: "solicitud_tarjeta",
      operacion: "gestionar_tarjeta",
      clave_idempotencia: `bk-card-${billeteraId}-${tag}`,
      billetera_id: billeteraId,
      accion: "congelar",
      motivo,
      solicitada_en: nowIso,
    };

    try {
      const res = await this.belo.gestionarTarjeta(req);
      withImmediateTransaction(this.db, () => {
        this.audit.appendInTx({
          evento_id: this.nextId("aud"),
          ts: nowIso,
          familia_id: familiaId,
          billetera_id: billeteraId,
          propuesta_id: propuestaId,
          correlacion_id: correlacionId,
          actor,
          accion: "tarjeta_gestionada",
          de_estado: null,
          a_estado: null,
          motivos: motivo === "riesgo_alto" ? ["riesgo_alto", "billetera_congelada"] : ["billetera_congelada"],
          payload: {
            accion: "congelar",
            resultado: res.resultado,
            estado_tarjeta: res.estado_tarjeta,
          },
          explicacion: null,
        });
      });
    } catch {
      // El congelamiento interno del ledger prevalece incluso si la tarjeta externa falla.
    }
  }

  private materializarExpiracionesPorBilletera(billeteraId: string, nowIso: string): void {
    const expired = this.approvals.materializarExpiracionPerezosa({
      billetera_id: billeteraId,
      now_iso: nowIso,
    });
    if (expired.length > 0) {
      this.syncExpiredApprovalsToProposals(expired, nowIso);
    }
  }

  private syncExpiredApprovalsToProposals(
    expired: Array<{ aprobacion: Aprobacion }>,
    nowIso: string
  ): void {
    withImmediateTransaction(this.db, () => {
      this.syncExpiredApprovalsToProposalsInTx(expired, nowIso);
    });
  }

  private syncExpiredApprovalsToProposalsInTx(
    expired: Array<{ aprobacion: Aprobacion }>,
    nowIso: string
  ): void {
    for (const item of expired) {
      this.db
        .prepare(
          `UPDATE propuestas
           SET estado = 'expirada', actualizada_en = ?
           WHERE propuesta_id = ? AND estado = 'pendiente_aprobacion'`
        )
        .run(nowIso, item.aprobacion.propuesta_id);
    }
  }

  private buildRiskContext(
    billeteraId: string,
    politica: Politica,
    overrides?: Partial<Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">>
  ): Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en"> {
    const rows = this.db
      .prepare(
        `SELECT p.propuesta_id, p.estado, p.propuesta_json, p.creada_en, d.resultado_final
         FROM propuestas p
         LEFT JOIN decisiones d ON d.decision_id = p.decision_inicial_id
         WHERE p.billetera_id = ?
         ORDER BY p.creada_en ASC`
      )
      .all(billeteraId) as Array<{
      propuesta_id: string;
      estado: EstadoPropuesta;
      propuesta_json: string;
      creada_en: string;
      resultado_final: Decision["resultado_final"] | null;
    }>;

    const historialReciente: HistorialIntentoBilletera[] = [];
    const comerciosConocidos = new Set<string>();
    const suscripcionesAprobadas = new Set<string>();

    for (const row of rows) {
      const p = JSON.parse(row.propuesta_json) as Propuesta;
      historialReciente.push({
        propuesta_id: p.propuesta_id,
        ts: row.creada_en,
        monto_unidades_menores: p.monto.unidades_menores,
        moneda: p.monto.moneda,
        categoria: p.categoria,
        tipo: p.tipo,
        recurrente: p.recurrente,
        comercio_id: p.comercio?.id,
        comercio_nombre: p.comercio?.nombre,
        contacto_id: p.contraparte?.contacto_id,
        resultado_decision: row.resultado_final ?? undefined,
      });

      if (row.estado === "ejecutada" && p.comercio) {
        if (p.comercio.id) comerciosConocidos.add(p.comercio.id);
        comerciosConocidos.add(p.comercio.nombre);
      }

      if (
        p.tipo === "suscripcion" &&
        (row.estado === "aprobada" || row.estado === "ejecutada") &&
        p.comercio
      ) {
        suscripcionesAprobadas.add(p.comercio.id ?? p.comercio.nombre);
      }
    }

    const contactosConocidos = new Set<string>();
    for (const regla of politica.reglas) {
      if (regla.tipo === "contactos_p2p_aprobados" && regla.activa) {
        for (const c of regla.valores) {
          contactosConocidos.add(c);
        }
      }
    }

    return {
      historial_reciente: overrides?.historial_reciente ?? historialReciente,
      comercios_conocidos: overrides?.comercios_conocidos ?? [...comerciosConocidos],
      contactos_conocidos: overrides?.contactos_conocidos ?? [...contactosConocidos],
      ...(overrides?.suscripciones_aprobadas
        ? { suscripciones_aprobadas: overrides.suscripciones_aprobadas }
        : suscripcionesAprobadas.size > 0
          ? { suscripciones_aprobadas: [...suscripcionesAprobadas] }
          : {}),
      ...(overrides?.promedio_monto_unidades_menores !== undefined
        ? { promedio_monto_unidades_menores: overrides.promedio_monto_unidades_menores }
        : {}),
      ...(overrides?.dispositivo_nuevo !== undefined
        ? { dispositivo_nuevo: overrides.dispositivo_nuevo }
        : {}),
      ...(overrides?.micropagos_config ? { micropagos_config: overrides.micropagos_config } : {}),
      ...(overrides?.score_base !== undefined ? { score_base: overrides.score_base } : {}),
    };
  }

  private obtenerVistaPropuestaPadreInternal(
    actor: ActorSession,
    propuestaId: string,
    nowIso: string
  ): PropuestaViewPadre {
    const initial = this.getPropuestaRowOrNotFound(propuestaId);
    const wallet = this.getWalletMetaOrNotFound(initial.billetera_id);
    assertCanReadWalletAndMovements(
      actor,
      wallet.familia_id,
      wallet.hijo_usuario_id,
      initial.billetera_id
    );

    if (initial.estado === "pendiente_aprobacion") {
      this.materializarExpiracionesPorBilletera(initial.billetera_id, nowIso);
    }

    const row = this.getPropuestaRowOrNotFound(propuestaId);
    const saldo = this.ledger.obtenerSaldo(actor, row.billetera_id);

    return {
      propuesta: JSON.parse(row.propuesta_json) as Propuesta,
      hash_propuesta: row.hash_propuesta,
      correlacion_id: row.correlacion_id,
      estado: row.estado,
      decision_inicial: this.getDecisionOrNull(row.decision_inicial_id),
      aprobacion: this.approvals.obtenerPorPropuestaId(row.propuesta_id),
      decision_reevaluacion: this.getDecisionOrNull(row.decision_reevaluacion_id),
      referencia_proveedor: row.referencia_proveedor,
      cotizacion: row.cotizacion_json
        ? (JSON.parse(row.cotizacion_json) as CotizacionEjecucion)
        : null,
      ultimo_resultado_ejecucion: row.ultimo_resultado_ejecucion_json
        ? (JSON.parse(row.ultimo_resultado_ejecucion_json) as ResultadoEjecucion)
        : null,
      explicacion: row.explicacion_json
        ? (JSON.parse(row.explicacion_json) as PropuestaViewPadre["explicacion"])
        : null,
      intentos_conciliacion: row.intentos_conciliacion,
      actualizada_en: row.actualizada_en,
      saldo,
    };
  }

  private persistDecisionInTx(
    familiaId: string,
    billeteraId: string,
    decision: Decision
  ): void {
    this.db
      .prepare(
        `INSERT INTO decisiones (
          decision_id, propuesta_id, familia_id, billetera_id, momento,
          resultado_final, decision_json, evaluado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        decision.decision_id,
        decision.propuesta_id,
        familiaId,
        billeteraId,
        decision.momento,
        decision.resultado_final,
        JSON.stringify(decision),
        decision.evaluado_en
      );
  }

  private getDecisionOrNull(decisionId: string | null): Decision | null {
    if (!decisionId) return null;
    const row = this.db
      .prepare("SELECT decision_json FROM decisiones WHERE decision_id = ?")
      .get(decisionId) as { decision_json: string } | undefined;
    return row ? (JSON.parse(row.decision_json) as Decision) : null;
  }

  private getPropuestaRowOrNotFound(propuestaId: string): PropuestaRow {
    const row = this.db
      .prepare("SELECT * FROM propuestas WHERE propuesta_id = ?")
      .get(propuestaId) as unknown as PropuestaRow | undefined;
    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: `Propuesta '${propuestaId}' no encontrada.`,
      });
    }
    return row;
  }

  private getWalletMetaOrNotFound(billeteraId: string): {
    familia_id: string;
    hijo_usuario_id: string;
  } {
    const row = this.db
      .prepare("SELECT familia_id, hijo_usuario_id FROM billeteras WHERE billetera_id = ?")
      .get(billeteraId) as { familia_id: string; hijo_usuario_id: string } | undefined;
    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: `Billetera '${billeteraId}' no encontrada.`,
      });
    }
    return row;
  }

  private getUserAge(usuarioId: string): number | undefined {
    const row = this.db
      .prepare("SELECT edad FROM usuarios WHERE usuario_id = ?")
      .get(usuarioId) as { edad: number | null } | undefined;
    return row?.edad ?? undefined;
  }

  private getFamilyApprovalTtl(familiaId: string): number {
    const row = this.db
      .prepare("SELECT ttl_aprobacion_segundos FROM config_familia WHERE familia_id = ?")
      .get(familiaId) as { ttl_aprobacion_segundos: number } | undefined;
    return row?.ttl_aprobacion_segundos ?? DEFAULT_DEMO_APPROVAL_TTL_SECONDS;
  }

  /**
   * Transición de estado con compare-and-set (D11, D12): solo avanza si la propuesta sigue en uno de
   * los estados esperados, y se llama dentro de la misma transacción que su evento de auditoría.
   * Si otro proceso ya la movió, responde 409 `propuesta_en_proceso` y la transacción se revierte.
   */
  private transicionarPropuestaInTx(params: {
    propuesta_id: string;
    desde: EstadoPropuesta | readonly EstadoPropuesta[];
    hacia: EstadoPropuesta;
    now_iso: string;
    campos?: Partial<Record<ColumnaPropuestaMutable, string | number | null>>;
  }): void {
    if (!isInImmediateTransaction(this.db)) {
      throw new Error("transicionarPropuestaInTx exige una transacción BEGIN IMMEDIATE abierta.");
    }
    const desde = (Array.isArray(params.desde) ? params.desde : [params.desde]) as EstadoPropuesta[];
    const campos = Object.entries(params.campos ?? {}) as Array<[ColumnaPropuestaMutable, string | number | null]>;
    for (const [columna] of campos) {
      if (!COLUMNAS_PROPUESTA_MUTABLES.includes(columna)) {
        throw new Error(`Columna de propuesta no permitida: ${columna}`);
      }
    }
    const sets = ["estado = ?", ...campos.map(([columna]) => `${columna} = ?`), "actualizada_en = ?"];
    const res = this.db
      .prepare(
        `UPDATE propuestas SET ${sets.join(", ")}
         WHERE propuesta_id = ? AND estado IN (${desde.map(() => "?").join(", ")})`
      )
      .run(
        params.hacia,
        ...campos.map(([, valor]) => valor),
        params.now_iso,
        params.propuesta_id,
        ...desde
      );
    if (res.changes !== 1) {
      const actual = this.db
        .prepare("SELECT estado FROM propuestas WHERE propuesta_id = ?")
        .get(params.propuesta_id) as { estado: EstadoPropuesta } | undefined;
      throw new DomainError({
        codigo: "propuesta_en_proceso",
        httpStatus: 409,
        reintentable: true,
        mensaje: `La propuesta '${params.propuesta_id}' ya no está en ${desde.join(" | ")} (actual: ${actual?.estado ?? "inexistente"}).`,
        detalle: { estado_actual: actual?.estado ?? null, estado_esperado: desde, estado_destino: params.hacia },
      });
    }
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private nextId(prefix: string): string {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }
}

export function createSimulatedProposalOrchestrator(options: {
  db: DatabaseSync;
  contracts: ContractRegistry;
  audit: AuditChainService;
  families: FamiliesService;
  ledger: LedgerService;
  approvals: ApprovalsService;
  clock?: () => Date;
}): { orchestrator: ProposalOrchestrator; mockBelo: MockBeloAdapter } {
  const mockBelo = new MockBeloAdapter({
    db: options.db,
    contracts: options.contracts,
    clock: options.clock,
  });
  const orchestrator = new ProposalOrchestrator({
    ...options,
    belo: mockBelo,
  });
  return { orchestrator, mockBelo };
}
