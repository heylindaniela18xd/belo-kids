import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AuditChainService } from "../audit/service.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import type { Actor, Aprobacion, EstadoPropuesta } from "../contracts/types.ts";
import {
  IdempotencyConflictError,
  executeIdempotent,
  withImmediateTransaction,
} from "../db/sqlite.ts";
import {
  DomainError,
  type ActorSession,
  assertCanDecideApproval,
  assertSameFamilyOrNotFound,
} from "../families/authorization.ts";

export const DEFAULT_DEMO_APPROVAL_TTL_SECONDS = 120;

export const APPROVALS_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS aprobaciones (
  aprobacion_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL,
  billetera_id TEXT NOT NULL,
  propuesta_id TEXT NOT NULL UNIQUE,
  hash_propuesta TEXT NOT NULL,
  estado TEXT NOT NULL,
  solicitada_en TEXT NOT NULL,
  expira_en TEXT NOT NULL,
  ttl_segundos INTEGER NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_aprobaciones_billetera_estado
  ON aprobaciones(billetera_id, estado, solicitada_en);

CREATE INDEX IF NOT EXISTS idx_aprobaciones_expiracion
  ON aprobaciones(estado, expira_en);
`;

interface AprobacionRow {
  aprobacion_id: string;
  familia_id: string;
  billetera_id: string;
  propuesta_id: string;
  hash_propuesta: string;
  estado: string;
  solicitada_en: string;
  expira_en: string;
  ttl_segundos: number;
  record_json: string;
  updated_at: string;
}

export interface CrearAprobacionParams {
  aprobacion_id: string;
  familia_id: string;
  billetera_id: string;
  propuesta_id: string;
  hash_propuesta: string;
  notificada_a?: string[];
  explicacion_pombo: {
    para_padre: string;
    generada_en: string;
    origen_texto: "llm" | "plantilla";
  };
  ttl_segundos?: number;
  now_iso: string;
  correlacion_id: string;
  evento_auditoria_solicitada_id: string;
  evento_auditoria_notificacion_id?: string;
}

export interface RegistrarDecisionAprobacionParams {
  aprobacion_id: string;
  actor: ActorSession;
  resultado: "aprobar" | "rechazar";
  hash_propuesta_esperado: string;
  canal: "app_padre" | "notificacion_push";
  comentario?: string;
  idempotency_key: string;
  now_iso: string;
  correlacion_id: string;
  evento_auditoria_id: string;
}

export interface DecisionAprobacionResult {
  aprobacion: Aprobacion;
  familia_id: string;
  billetera_id: string;
  replayed: boolean;
}

export interface ExpiracionAprobacionItem {
  aprobacion: Aprobacion;
  familia_id: string;
  billetera_id: string;
}

function defaultEventIdGenerator(prefix: string): (index: number) => string {
  const token = randomUUID().replace(/-/g, "").slice(0, 12);
  return (index: number) => `${prefix}_${token}_${index}`;
}

export class ApprovalsService {
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly audit: AuditChainService;
  private readonly approvalTtlSeconds: number;

  public constructor(options: {
    db: DatabaseSync;
    contracts: ContractRegistry;
    audit: AuditChainService;
    approvalTtlSeconds?: number;
  }) {
    this.db = options.db;
    this.contracts = options.contracts;
    this.audit = options.audit;
    this.approvalTtlSeconds =
      options.approvalTtlSeconds ?? DEFAULT_DEMO_APPROVAL_TTL_SECONDS;
    this.db.exec(APPROVALS_SQLITE_DDL);
  }

  public crearAprobacionInTx(params: CrearAprobacionParams): Aprobacion {
    const ttl = params.ttl_segundos ?? this.approvalTtlSeconds;
    const expiraEnMs = Date.parse(params.now_iso) + ttl * 1000;
    const expira_en = new Date(expiraEnMs).toISOString();

    const destinatarios = this.resolveNotifiedRecipientsInTx(
      params.familia_id,
      params.notificada_a
    );

    const record: Aprobacion = {
      schema_version: "1.1.0",
      aprobacion_id: params.aprobacion_id,
      propuesta_id: params.propuesta_id,
      hash_propuesta: params.hash_propuesta,
      estado: "pendiente",
      solicitada_en: params.now_iso,
      expira_en,
      ttl_segundos: ttl,
      notificada_a: destinatarios,
      explicacion_pombo: params.explicacion_pombo,
      decision: null,
      cancelacion: null,
    };

    const validated = this.contracts.assertValid("aprobacion", record);

    this.db
      .prepare(
        `INSERT INTO aprobaciones (
          aprobacion_id, familia_id, billetera_id, propuesta_id, hash_propuesta,
          estado, solicitada_en, expira_en, ttl_segundos, record_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        validated.aprobacion_id,
        params.familia_id,
        params.billetera_id,
        validated.propuesta_id,
        validated.hash_propuesta,
        validated.estado,
        validated.solicitada_en,
        validated.expira_en,
        validated.ttl_segundos,
        JSON.stringify(validated),
        params.now_iso
      );

    this.audit.appendInTx({
      evento_id: params.evento_auditoria_solicitada_id,
      ts: params.now_iso,
      familia_id: params.familia_id,
      billetera_id: params.billetera_id,
      propuesta_id: validated.propuesta_id,
      correlacion_id: params.correlacion_id,
      actor: { tipo: "sistema", id: "orquestador" },
      accion: "aprobacion_solicitada",
      de_estado: "pendiente_aprobacion",
      a_estado: "pendiente_aprobacion",
      motivos: [],
      payload: {
        aprobacion_id: validated.aprobacion_id,
        hash_propuesta: validated.hash_propuesta,
        expira_en: validated.expira_en,
        ttl_segundos: validated.ttl_segundos,
      },
      explicacion: null,
    });

    if (params.evento_auditoria_notificacion_id) {
      this.audit.appendInTx({
        evento_id: params.evento_auditoria_notificacion_id,
        ts: params.now_iso,
        familia_id: params.familia_id,
        billetera_id: params.billetera_id,
        propuesta_id: validated.propuesta_id,
        correlacion_id: params.correlacion_id,
        actor: { tipo: "sistema", id: "servicio_notificaciones" },
        accion: "notificacion_encolada",
        de_estado: "pendiente_aprobacion",
        a_estado: "pendiente_aprobacion",
        motivos: [],
        payload: {
          destinatarios: validated.notificada_a,
        },
        explicacion: null,
      });
    }

    return validated;
  }

  public materializarExpiracionPerezosa(params: {
    aprobacion_id?: string;
    propuesta_id?: string;
    billetera_id?: string;
    now_iso: string;
    correlacionIdFor?: (propuestaId: string) => string;
    makeEventId?: (index: number) => string;
  }): ExpiracionAprobacionItem[] {
    return withImmediateTransaction(this.db, () =>
      this.materializarExpiracionPerezosaInTx(params)
    );
  }

  public materializarExpiracionPerezosaInTx(params: {
    aprobacion_id?: string;
    propuesta_id?: string;
    billetera_id?: string;
    now_iso: string;
    correlacionIdFor?: (propuestaId: string) => string;
    makeEventId?: (index: number) => string;
  }): ExpiracionAprobacionItem[] {
    const clauses = ["estado = 'pendiente'"];
    const bind: string[] = [];
    if (params.aprobacion_id) {
      clauses.push("aprobacion_id = ?");
      bind.push(params.aprobacion_id);
    }
    if (params.propuesta_id) {
      clauses.push("propuesta_id = ?");
      bind.push(params.propuesta_id);
    }
    if (params.billetera_id) {
      clauses.push("billetera_id = ?");
      bind.push(params.billetera_id);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM aprobaciones WHERE ${clauses.join(" AND ")} ORDER BY solicitada_en ASC`
      )
      .all(...bind) as unknown as AprobacionRow[];

    const nowMs = Date.parse(params.now_iso);
    const expired: ExpiracionAprobacionItem[] = [];
    const makeEventId = params.makeEventId ?? defaultEventIdGenerator("aud_exp");
    let eventCounter = 0;

    for (const row of rows) {
      const expiraMs = Date.parse(row.expira_en);
      if (!Number.isFinite(expiraMs) || nowMs < expiraMs) {
        continue;
      }

      const current = JSON.parse(row.record_json) as Aprobacion;
      const updated = this.contracts.assertValid("aprobacion", {
        ...current,
        estado: "expirada" as const,
        decision: null,
        cancelacion: null,
      });

      const res = this.db
        .prepare(
          `UPDATE aprobaciones
           SET estado = 'expirada', record_json = ?, updated_at = ?
           WHERE aprobacion_id = ? AND estado = 'pendiente'`
        )
        .run(JSON.stringify(updated), params.now_iso, row.aprobacion_id);

      if (res.changes === 0) {
        continue;
      }

      this.audit.appendInTx({
        evento_id: makeEventId(eventCounter++),
        ts: params.now_iso,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: row.propuesta_id,
        correlacion_id: params.correlacionIdFor
          ? params.correlacionIdFor(row.propuesta_id)
          : `corr_${row.propuesta_id}`,
        actor: { tipo: "sistema", id: "orquestador" },
        accion: "aprobacion_expirada",
        de_estado: "pendiente_aprobacion",
        a_estado: "expirada",
        motivos: [],
        payload: {
          aprobacion_id: updated.aprobacion_id,
          expira_en: updated.expira_en,
        },
        explicacion: null,
      });

      expired.push({
        aprobacion: updated,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
      });
    }

    return expired;
  }

  public cancelarAprobacionesPendientesPorBilleteraInTx(params: {
    billetera_id: string;
    motivo: "billetera_congelada" | "propuesta_retirada";
    now_iso: string;
    actor: Actor;
    correlacionIdFor?: (propuestaId: string) => string;
    makeEventId?: (index: number) => string;
  }): ExpiracionAprobacionItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM aprobaciones WHERE billetera_id = ? AND estado = 'pendiente' ORDER BY solicitada_en ASC`
      )
      .all(params.billetera_id) as unknown as AprobacionRow[];

    const canceled: ExpiracionAprobacionItem[] = [];
    const makeEventId = params.makeEventId ?? defaultEventIdGenerator("aud_can");
    let eventCounter = 0;

    for (const row of rows) {
      const current = JSON.parse(row.record_json) as Aprobacion;
      const updated = this.contracts.assertValid("aprobacion", {
        ...current,
        estado: "cancelada" as const,
        decision: null,
        cancelacion: {
          motivo: params.motivo,
          cancelada_en: params.now_iso,
        },
      });

      const res = this.db
        .prepare(
          `UPDATE aprobaciones
           SET estado = 'cancelada', record_json = ?, updated_at = ?
           WHERE aprobacion_id = ? AND estado = 'pendiente'`
        )
        .run(JSON.stringify(updated), params.now_iso, row.aprobacion_id);

      if (res.changes === 0) {
        continue;
      }

      this.audit.appendInTx({
        evento_id: makeEventId(eventCounter++),
        ts: params.now_iso,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: row.propuesta_id,
        correlacion_id: params.correlacionIdFor
          ? params.correlacionIdFor(row.propuesta_id)
          : `corr_${row.propuesta_id}`,
        actor: params.actor,
        accion: "aprobacion_cancelada",
        de_estado: "pendiente_aprobacion",
        a_estado: "cancelada",
        motivos: params.motivo === "billetera_congelada" ? ["billetera_congelada"] : [],
        payload: {
          aprobacion_id: updated.aprobacion_id,
          motivo: params.motivo,
        },
        explicacion: null,
      });

      canceled.push({
        aprobacion: updated,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
      });
    }

    return canceled;
  }

  public obtenerAprobacion(
    actor: ActorSession,
    aprobacionId: string,
    nowIso: string
  ): {
    aprobacion: Aprobacion;
    familia_id: string;
    billetera_id: string;
    expired_now: boolean;
  } {
    const initial = this.getRowOrNotFound(aprobacionId);
    assertSameFamilyOrNotFound(actor, initial.familia_id, initial.billetera_id);
    const expired = this.materializarExpiracionPerezosa({
      aprobacion_id: aprobacionId,
      now_iso: nowIso,
    });
    const refreshed = this.getRowOrNotFound(aprobacionId);
    return {
      aprobacion: JSON.parse(refreshed.record_json) as Aprobacion,
      familia_id: refreshed.familia_id,
      billetera_id: refreshed.billetera_id,
      expired_now: expired.length > 0,
    };
  }

  public obtenerPorPropuestaId(propuestaId: string): Aprobacion | null {
    const row = this.db
      .prepare("SELECT record_json FROM aprobaciones WHERE propuesta_id = ?")
      .get(propuestaId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as Aprobacion) : null;
  }

  public listarAprobacionesBilletera(
    actor: ActorSession,
    billeteraId: string,
    nowIso: string
  ): Aprobacion[] {
    const walletRow = this.db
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

    this.materializarExpiracionPerezosa({
      billetera_id: billeteraId,
      now_iso: nowIso,
    });

    const rows = this.db
      .prepare(
        "SELECT record_json FROM aprobaciones WHERE billetera_id = ? ORDER BY solicitada_en DESC"
      )
      .all(billeteraId) as Array<{ record_json: string }>;

    return rows.map((r) => JSON.parse(r.record_json) as Aprobacion);
  }

  public registrarDecisionTitular(
    params: RegistrarDecisionAprobacionParams
  ): DecisionAprobacionResult {
    const actorDecision = assertCanDecideApproval(params.actor);
    const existingRow = this.getRowOrNotFound(params.aprobacion_id);
    assertSameFamilyOrNotFound(
      params.actor,
      existingRow.familia_id,
      existingRow.billetera_id
    );

    if (!params.idempotency_key || params.idempotency_key.trim().length === 0) {
      throw new DomainError({
        codigo: "idempotency_key_requerida",
        httpStatus: 400,
        mensaje: "Se requiere Idempotency-Key para decidir una aprobación.",
      });
    }

    // Materializar expiración antes del wrapper idempotente para persistir
    // el cambio de estado y evento de auditoría incluso si se responde 410.
    this.materializarExpiracionPerezosa({
      aprobacion_id: params.aprobacion_id,
      now_iso: params.now_iso,
      correlacionIdFor: () => params.correlacion_id,
    });

    try {
      const idem = executeIdempotent(
        this.db,
        {
          scope: `approvals.decision:${existingRow.billetera_id}`,
          idempotencyKey: `${params.aprobacion_id}:${params.idempotency_key}`,
          requestPayload: {
            aprobacion_id: params.aprobacion_id,
            resultado: params.resultado,
            hash_propuesta_esperado: params.hash_propuesta_esperado,
            canal: params.canal,
            comentario: params.comentario ?? null,
          },
          nowIso: params.now_iso,
        },
        () =>
          withImmediateTransaction(this.db, () => {
            const row = this.getRowOrNotFound(params.aprobacion_id);
            const current = JSON.parse(row.record_json) as Aprobacion;

            if (current.hash_propuesta !== params.hash_propuesta_esperado) {
              throw new DomainError({
                codigo: "hash_no_coincide",
                httpStatus: 409,
                mensaje:
                  "El hash_propuesta enviado no coincide con la propuesta asociada a la aprobación.",
              });
            }

            if (current.estado === "expirada") {
              throw new DomainError({
                codigo: "aprobacion_expirada",
                httpStatus: 410,
                mensaje: `La aprobación '${current.aprobacion_id}' expiró en ${current.expira_en}.`,
              });
            }

            if (current.estado === "cancelada" && current.cancelacion?.motivo === "billetera_congelada") {
              throw new DomainError({
                codigo: "billetera_congelada",
                httpStatus: 409,
                mensaje: `La aprobación '${current.aprobacion_id}' se canceló porque la billetera está congelada.`,
              });
            }

            if (current.estado !== "pendiente") {
              throw new DomainError({
                codigo: "ya_decidida",
                httpStatus: 409,
                mensaje: `La aprobación '${current.aprobacion_id}' ya se encuentra en estado '${current.estado}'.`,
              });
            }

            const nextEstado: Aprobacion["estado"] =
              params.resultado === "aprobar" ? "aprobada" : "rechazada";
            const nextPropEstado: EstadoPropuesta =
              params.resultado === "aprobar" ? "aprobada" : "rechazada";

            const decisionObj: NonNullable<Aprobacion["decision"]> = {
              resultado: params.resultado,
              decidido_por: actorDecision,
              decidido_en: params.now_iso,
              canal: params.canal,
              ...(params.comentario !== undefined
                ? { comentario: params.comentario }
                : {}),
            };

            const updated = this.contracts.assertValid("aprobacion", {
              ...current,
              estado: nextEstado,
              decision: decisionObj,
              cancelacion: null,
            });

            const res = this.db
              .prepare(
                `UPDATE aprobaciones
                 SET estado = ?, record_json = ?, updated_at = ?
                 WHERE aprobacion_id = ? AND estado = 'pendiente'`
              )
              .run(
                updated.estado,
                JSON.stringify(updated),
                params.now_iso,
                updated.aprobacion_id
              );

            if (res.changes === 0) {
              throw new DomainError({
                codigo: "ya_decidida",
                httpStatus: 409,
                mensaje: `La aprobación '${current.aprobacion_id}' ya fue decidida concurrentemente.`,
              });
            }

            this.audit.appendInTx({
              evento_id: params.evento_auditoria_id,
              ts: params.now_iso,
              familia_id: row.familia_id,
              billetera_id: row.billetera_id,
              propuesta_id: row.propuesta_id,
              correlacion_id: params.correlacion_id,
              actor: actorDecision,
              accion: "aprobacion_decidida",
              de_estado: "pendiente_aprobacion",
              a_estado: nextPropEstado,
              motivos: [],
              payload: {
                aprobacion_id: updated.aprobacion_id,
                resultado: params.resultado,
                canal: params.canal,
              },
              explicacion: null,
            });

            return {
              aprobacion: updated,
              familia_id: row.familia_id,
              billetera_id: row.billetera_id,
            };
          })
      );

      return {
        ...idem.result,
        replayed: idem.deduplicated,
      };
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        throw new DomainError({
          codigo: "idempotency_key_reuse",
          httpStatus: 422,
          mensaje: error.message,
        });
      }
      throw error;
    }
  }

  private resolveNotifiedRecipientsInTx(
    familiaId: string,
    explicit?: string[]
  ): string[] {
    if (explicit && explicit.length > 0) {
      return explicit;
    }
    // Solo se avisa a quien puede decidir: el titular y los cotutores con 'aprobaciones.decidir'.
    const rows = this.db
      .prepare(
        `SELECT usuario_id, rol, permisos_json FROM usuarios
         WHERE familia_id = ? AND rol IN ('padre', 'cotutor')
         ORDER BY usuario_id ASC`
      )
      .all(familiaId) as Array<{ usuario_id: string; rol: string; permisos_json: string | null }>;
    const destinatarios = rows.filter((r) => {
      if (r.rol === "padre") {
        return true;
      }
      const permisos = JSON.parse(r.permisos_json ?? "[]") as string[];
      return permisos.includes("aprobaciones.decidir") || permisos.includes("*");
    });
    if (destinatarios.length > 0) {
      return destinatarios.map((r) => r.usuario_id);
    }
    return ["usr_titular"];
  }

  private getRowOrNotFound(aprobacionId: string): AprobacionRow {
    const row = this.db
      .prepare("SELECT * FROM aprobaciones WHERE aprobacion_id = ?")
      .get(aprobacionId) as unknown as AprobacionRow | undefined;
    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: `Aprobación '${aprobacionId}' no encontrada.`,
      });
    }
    return row;
  }
}
