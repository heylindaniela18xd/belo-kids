import type { DatabaseSync } from "node:sqlite";
import { appendAuditEventInTx } from "../audit/writer.ts";
import {
  BeloRequestNotSentError,
  type BeloAdapter,
  type BeloMcpBridge,
  type HolderBalanceSnapshot,
  type HolderTransferApproval,
  type HolderTransferConfirmResult,
  type HolderTransferPreviewInput,
  type HolderTransferPreviewQuote,
  type HolderTransferReconcileResult,
} from "../belo/ports.ts";
import { canonicalJson, type ContractRegistry } from "../contracts/registry.ts";
import type {
  AccionAuditoria,
  Aprobacion,
  CotizacionEjecucion,
  Decision,
  Monto,
  ResultadoEjecucion,
  SolicitudEjecucion,
} from "../contracts/types.ts";
import { withImmediateTransaction } from "../db/sqlite.ts";

export class ExecutionGuardError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExecutionGuardError";
    this.code = code;
  }
}

export interface ExecutionAuthorizationContext {
  decisionInicial: Decision;
  aprobacion?: Aprobacion | null;
  decisionReevaluacion?: Decision | null;
  nowIso: string;
}

export function assertCanExecuteInBelo(ctx: ExecutionAuthorizationContext): void {
  const { decisionInicial, aprobacion, decisionReevaluacion, nowIso } = ctx;

  if (decisionInicial.resultado_final === "BLOQUEAR") {
    throw new ExecutionGuardError(
      "EXECUTION_BLOCKED_BY_INITIAL_DECISION",
      "No se puede invocar BeloAdapter: la decisión inicial fue BLOQUEAR."
    );
  }

  if (decisionInicial.resultado_final === "PERMITIR") {
    return;
  }

  if (!aprobacion || aprobacion.estado !== "aprobada" || aprobacion.decision?.resultado !== "aprobar") {
    throw new ExecutionGuardError(
      "EXECUTION_REQUIRES_PARENTAL_APPROVAL",
      "No se puede invocar BeloAdapter: la propuesta requiere aprobación parental vigente."
    );
  }

  if (Date.parse(aprobacion.expira_en) <= Date.parse(nowIso)) {
    throw new ExecutionGuardError(
      "EXECUTION_APPROVAL_EXPIRED",
      "No se puede invocar BeloAdapter: la aprobación parental ha expirado."
    );
  }

  if (
    !decisionReevaluacion ||
    decisionReevaluacion.momento !== "reevaluacion_post_aprobacion" ||
    decisionReevaluacion.aprobacion_id !== aprobacion.aprobacion_id ||
    decisionReevaluacion.resultado_final !== "PERMITIR"
  ) {
    throw new ExecutionGuardError(
      "EXECUTION_REQUIRES_VALID_REEVALUATION",
      "No se puede invocar BeloAdapter tras aprobación sin una reevaluación post-aprobación con resultado PERMITIR."
    );
  }
}

export async function executeThroughOrchestratorGuard(
  adapter: BeloAdapter,
  authCtx: ExecutionAuthorizationContext,
  solicitud: SolicitudEjecucion
): Promise<CotizacionEjecucion | ResultadoEjecucion> {
  assertCanExecuteInBelo(authCtx);
  return adapter.ejecutar(solicitud);
}

export interface HolderSessionAuth {
  readonly actorTipo: "padre" | "cotutor" | "hijo" | "pombo";
  readonly titularId: string;
  readonly familiaId?: string;
  readonly billeteraReferenciaId?: string;
  readonly permisosOAuth: ReadonlyArray<"Consultar" | "Operar">;
}

export interface HolderMcpOrchestratorGatewayOptions {
  readonly bridge: BeloMcpBridge;
  readonly db: DatabaseSync;
  readonly contracts: ContractRegistry;
  readonly allowedBelotags: ReadonlyArray<string>;
  readonly maxTransferMinorUnits: number;
  readonly defaultFamiliaId?: string;
  readonly defaultBilleteraId?: string;
}

interface StoredHolderTransferRow {
  referencia_proveedor: string;
  familia_id: string;
  billetera_id: string;
  titular_id: string;
  belotag_destino: string;
  monto_json: string;
  comision_json: string | null;
  expira_en: string;
  estado:
    | "cotizada"
    | "confirmando"
    | "confirmada"
    | "pendiente_proveedor"
    | "rechazada"
    | "incierta";
  creada_en: string;
  actualizada_en: string;
}

/**
 * Antigüedad mínima de una fila 'confirmando' para considerarla huérfana (el proceso cayó durante el
 * confirm) y permitir conciliarla. Mientras sea más reciente, el confirm puede seguir en curso.
 * Debe superar el timeout del puente real (BK-42); si no, un confirm lento puede conciliarse antes de
 * responder y el UPDATE final reporta HOLDER_CONFIRM_QUOTE_ALREADY_USED aunque SQLite quede correcto.
 */
const CONFIRMANDO_STALE_MS = 2 * 60 * 1000;

export class HolderMcpOrchestratorGateway {
  private readonly bridge: BeloMcpBridge;
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly allowedBelotags: ReadonlySet<string>;
  private readonly maxTransferMinorUnits: number;
  private readonly defaultFamiliaId: string;
  private readonly defaultBilleteraId: string;
  private auditSeqCounter = 0;

  constructor(options: HolderMcpOrchestratorGatewayOptions) {
    if (!Number.isInteger(options.maxTransferMinorUnits) || options.maxTransferMinorUnits <= 0) {
      throw new ExecutionGuardError(
        "HOLDER_GATEWAY_INVALID_MAX_AMOUNT",
        "HolderMcpOrchestratorGateway exige un tope positivo maxTransferMinorUnits desde la configuración."
      );
    }
    if (!options.allowedBelotags || options.allowedBelotags.length === 0) {
      throw new ExecutionGuardError(
        "HOLDER_GATEWAY_EMPTY_ALLOWED_BELOTAGS",
        "HolderMcpOrchestratorGateway exige al menos un belotag permitido desde la configuración."
      );
    }
    this.bridge = options.bridge;
    this.db = options.db;
    this.contracts = options.contracts;
    this.allowedBelotags = new Set(options.allowedBelotags);
    this.maxTransferMinorUnits = options.maxTransferMinorUnits;
    this.defaultFamiliaId = options.defaultFamiliaId ?? "fam_demo_01";
    this.defaultBilleteraId = options.defaultBilleteraId ?? "kid_santi";
  }

  private nextAuditEventId(prefix: string): string {
    this.auditSeqCounter += 1;
    const timestampTag = Date.now().toString(36);
    return `aud_${prefix}_${timestampTag}_${this.auditSeqCounter}`;
  }

  /** El bloqueo por incertidumbre se acota al titular: la transferencia incierta de uno no bloquea a otro. */
  private hasUncertainTransferInDb(titularId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT referencia_proveedor
         FROM transferencias_titular_belo
         WHERE titular_id = ? AND estado IN ('incierta', 'confirmando')
         LIMIT 1`
      )
      .get(titularId) as { referencia_proveedor: string } | undefined;
    return Boolean(row);
  }

  public async leerSaldoTitular(session: HolderSessionAuth): Promise<HolderBalanceSnapshot> {
    if (session.actorTipo !== "padre") {
      throw new ExecutionGuardError(
        "HOLDER_BALANCE_FORBIDDEN_ACTOR",
        "Solo el adulto titular autenticado puede consultar el saldo real de Belo."
      );
    }
    if (!session.permisosOAuth.includes("Consultar")) {
      throw new ExecutionGuardError(
        "HOLDER_BALANCE_MISSING_CONSULT_SCOPE",
        "Falta el permiso OAuth 'Consultar' para leer el saldo real del titular."
      );
    }
    return this.bridge.consultarSaldoTitular(session.titularId);
  }

  public async cotizarTransferenciaTitular(
    session: HolderSessionAuth,
    input: HolderTransferPreviewInput
  ): Promise<HolderTransferPreviewQuote> {
    if (session.actorTipo !== "padre" || session.titularId !== input.titular_id) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_FORBIDDEN_ACTOR",
        "Solo el titular autenticado puede iniciar una cotización de transferencia en BeloMcpBridge."
      );
    }
    if (!session.permisosOAuth.includes("Operar")) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_MISSING_OPERATE_SCOPE",
        "Falta el permiso OAuth 'Operar' para cotizar transferencia del titular."
      );
    }
    if (!this.allowedBelotags.has(input.belotag_destino)) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_DISALLOWED_BELOTAG",
        `El belotag '${input.belotag_destino}' no está en la lista permitida de configuración.`
      );
    }
    if (
      !Number.isInteger(input.monto.unidades_menores) ||
      input.monto.unidades_menores <= 0 ||
      input.monto.unidades_menores > this.maxTransferMinorUnits
    ) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_AMOUNT_EXCEEDS_LIMIT",
        `El monto ${input.monto.unidades_menores} excede el tope configurado (${this.maxTransferMinorUnits}) o no es válido.`
      );
    }
    if (this.hasUncertainTransferInDb(input.titular_id)) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION",
        "Existe una transferencia con resultado incierto persistida en SQLite; debe conciliarse por transactionId sin pedir otra preview."
      );
    }

    const quote = await this.bridge.cotizarTransferenciaTitular(input);
    const familiaId = session.familiaId ?? this.defaultFamiliaId;
    const billeteraId = session.billeteraReferenciaId ?? this.defaultBilleteraId;

    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO transferencias_titular_belo (
            referencia_proveedor, familia_id, billetera_id, titular_id, belotag_destino,
            monto_json, comision_json, expira_en, estado, creada_en, actualizada_en
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'cotizada', ?, ?)`
        )
        .run(
          quote.referencia_proveedor,
          familiaId,
          billeteraId,
          input.titular_id,
          quote.belotag_destino,
          JSON.stringify(quote.monto),
          quote.comision ? JSON.stringify(quote.comision) : null,
          quote.expira_en,
          quote.recibido_en,
          quote.recibido_en
        );

      appendAuditEventInTx(this.db, this.contracts, {
        evento_id: this.nextAuditEventId("cot"),
        ts: quote.recibido_en,
        familia_id: familiaId,
        billetera_id: billeteraId,
        propuesta_id: null,
        correlacion_id: `corr_holder_${quote.referencia_proveedor}`,
        actor: { tipo: "padre", id: input.titular_id },
        accion: "cotizacion_recibida",
        de_estado: null,
        a_estado: null,
        motivos: [],
        comision: quote.comision,
        payload: {
          operacion_titular_directa: true,
          referencia_proveedor: quote.referencia_proveedor,
          belotag_destino: quote.belotag_destino,
          expira_en: quote.expira_en,
        },
        explicacion: null,
      });
    });

    return quote;
  }

  public async confirmarTransferenciaTitular(
    session: HolderSessionAuth,
    aprobacionCotizacion: HolderTransferApproval,
    nowIso: string
  ): Promise<HolderTransferConfirmResult> {
    if (session.actorTipo !== "padre" || session.titularId !== aprobacionCotizacion.titular_id) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_FORBIDDEN_ACTOR",
        "Solo el titular autenticado puede confirmar una transferencia en BeloMcpBridge."
      );
    }
    if (!session.permisosOAuth.includes("Operar")) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_MISSING_OPERATE_SCOPE",
        "Falta el permiso OAuth 'Operar' para confirmar transferencia del titular."
      );
    }

    const row = this.db
      .prepare(
        `SELECT *
         FROM transferencias_titular_belo
         WHERE referencia_proveedor = ?`
      )
      .get(aprobacionCotizacion.referencia_proveedor) as StoredHolderTransferRow | undefined;

    if (!row) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_UNKNOWN_QUOTE",
        "No existe una cotización previa registrada para el transactionId indicado."
      );
    }

    if (row.titular_id !== session.titularId) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_TITULAR_MISMATCH",
        "El titular que intenta confirmar no coincide con el titular que solicitó la cotización."
      );
    }

    if (
      row.estado === "incierta" ||
      row.estado === "confirmando" ||
      this.hasUncertainTransferInDb(row.titular_id)
    ) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION",
        "La transferencia se encuentra en estado incierto; debe conciliarse por transactionId sin re-confirmar ni pedir otra preview."
      );
    }

    if (row.estado !== "cotizada") {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_QUOTE_ALREADY_USED",
        `La cotización '${row.referencia_proveedor}' ya fue consumida (estado actual: ${row.estado}).`
      );
    }

    if (Date.parse(row.expira_en) <= Date.parse(nowIso)) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_QUOTE_EXPIRED",
        "La cotización aprobada ya venció; no se puede confirmar y requiere una nueva cotización."
      );
    }

    const storedMonto = JSON.parse(row.monto_json) as Monto;
    const storedComision = row.comision_json ? (JSON.parse(row.comision_json) as Monto) : null;

    const exactTermsMatch =
      row.belotag_destino === aprobacionCotizacion.belotag_destino &&
      canonicalJson(storedMonto) === canonicalJson(aprobacionCotizacion.monto) &&
      canonicalJson(storedComision) === canonicalJson(aprobacionCotizacion.comision);

    if (!exactTermsMatch) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_QUOTE_TERMS_MISMATCH",
        "Los términos aprobados por el titular no coinciden exactamente con la cotización vigente."
      );
    }

    // §8: se reserva la cotización como 'confirmando' ANTES de llamar al puente. Si el puente lanza
    // (timeout, red caída tras enviar) o el proceso cae antes del UPDATE final, la fila no vuelve a
    // 'cotizada': queda bloqueada hasta conciliar por transactionId, sin otra preview ni re-confirm.
    withImmediateTransaction(this.db, () => {
      const reserveRes = this.db
        .prepare(
          `UPDATE transferencias_titular_belo
           SET estado = 'confirmando', actualizada_en = ?
           WHERE referencia_proveedor = ? AND estado = 'cotizada'`
        )
        .run(nowIso, row.referencia_proveedor);

      if (reserveRes.changes !== 1) {
        throw new ExecutionGuardError(
          "HOLDER_CONFIRM_QUOTE_ALREADY_USED",
          `La cotización '${row.referencia_proveedor}' ya fue consumida concurrentemente.`
        );
      }
    });

    let result: HolderTransferConfirmResult;
    try {
      result = await this.bridge.confirmarTransferenciaTitular(row.referencia_proveedor);
    } catch (bridgeError) {
      if (bridgeError instanceof BeloRequestNotSentError) {
        // El confirm no llegó a Belo: nada quedó en vuelo, la cotización vuelve a poder confirmarse.
        withImmediateTransaction(this.db, () => {
          this.db
            .prepare(
              `UPDATE transferencias_titular_belo
               SET estado = 'cotizada', actualizada_en = ?
               WHERE referencia_proveedor = ? AND estado = 'confirmando'`
            )
            .run(nowIso, row.referencia_proveedor);
        });
        throw bridgeError;
      }
      withImmediateTransaction(this.db, () => {
        this.db
          .prepare(
            `UPDATE transferencias_titular_belo
             SET estado = 'incierta', actualizada_en = ?
             WHERE referencia_proveedor = ? AND estado = 'confirmando'`
          )
          .run(nowIso, row.referencia_proveedor);

        appendAuditEventInTx(this.db, this.contracts, {
          evento_id: this.nextAuditEventId("cnf"),
          ts: nowIso,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: null,
          correlacion_id: `corr_holder_${row.referencia_proveedor}`,
          actor: { tipo: "sistema", id: "orquestador" },
          accion: "ejecucion_incierta",
          de_estado: null,
          a_estado: null,
          motivos: [],
          comision: null,
          payload: {
            operacion_titular_directa: true,
            referencia_proveedor: row.referencia_proveedor,
            estado: "incierto",
            causa: "error_puente",
          },
          explicacion: null,
        });
      });
      throw bridgeError;
    }

    const nextDbState: StoredHolderTransferRow["estado"] =
      result.estado === "confirmado"
        ? "confirmada"
        : result.estado === "pendiente_proveedor"
          ? "pendiente_proveedor"
          : result.estado === "rechazado"
            ? "rechazada"
            : "incierta";

    const auditAction: AccionAuditoria =
      result.estado === "confirmado"
        ? "ejecucion_confirmada"
        : result.estado === "pendiente_proveedor"
          ? "ejecucion_pendiente"
          : result.estado === "rechazado"
            ? "ejecucion_rechazada"
            : "ejecucion_incierta";

    withImmediateTransaction(this.db, () => {
      const updateRes = this.db
        .prepare(
          `UPDATE transferencias_titular_belo
           SET estado = ?, actualizada_en = ?
           WHERE referencia_proveedor = ? AND estado = 'confirmando'`
        )
        .run(nextDbState, result.recibido_en, row.referencia_proveedor);

      if (updateRes.changes !== 1) {
        throw new ExecutionGuardError(
          "HOLDER_CONFIRM_QUOTE_ALREADY_USED",
          `La cotización '${row.referencia_proveedor}' ya fue consumida concurrentemente.`
        );
      }

      appendAuditEventInTx(this.db, this.contracts, {
        evento_id: this.nextAuditEventId("cnf"),
        ts: result.recibido_en,
        familia_id: row.familia_id,
        billetera_id: row.billetera_id,
        propuesta_id: null,
        correlacion_id: `corr_holder_${row.referencia_proveedor}`,
        actor: { tipo: "proveedor", id: "belo_mcp_real" },
        accion: auditAction,
        de_estado: null,
        a_estado: null,
        motivos: [],
        comision: result.comision,
        payload: {
          operacion_titular_directa: true,
          referencia_proveedor: row.referencia_proveedor,
          estado: result.estado,
        },
        explicacion: null,
      });
    });

    return result;
  }

  public async conciliarTransferenciaIncierto(
    session: HolderSessionAuth,
    referenciaProveedor: string,
    nowIso: string = new Date().toISOString()
  ): Promise<HolderTransferReconcileResult> {
    if (session.actorTipo !== "padre") {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_FORBIDDEN_ACTOR",
        "Solo el orquestador con sesión del titular puede conciliar una transferencia en BeloMcpBridge."
      );
    }
    if (!session.permisosOAuth.includes("Consultar")) {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_MISSING_CONSULT_SCOPE",
        "Falta el permiso OAuth 'Consultar' para conciliar la transferencia del titular."
      );
    }

    const row = this.db
      .prepare(
        `SELECT *
         FROM transferencias_titular_belo
         WHERE referencia_proveedor = ?`
      )
      .get(referenciaProveedor) as StoredHolderTransferRow | undefined;

    if (!row) {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_UNKNOWN_REFERENCE",
        `No existe registro para el transactionId '${referenciaProveedor}'.`
      );
    }

    if (row.titular_id !== session.titularId) {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_TITULAR_MISMATCH",
        "El titular que intenta conciliar no coincide con el titular que solicitó la cotización."
      );
    }

    // Se concilian las transferencias ya enviadas al proveedor cuyo resultado final no se conoce:
    // 'incierta', 'confirmando' huérfana y 'pendiente_proveedor' (§8: pendiente hasta conciliar).
    if (
      row.estado !== "incierta" &&
      row.estado !== "confirmando" &&
      row.estado !== "pendiente_proveedor"
    ) {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_NOT_UNCERTAIN",
        `Solo se concilian transferencias inciertas, confirmando o pendientes del proveedor (estado actual: ${row.estado}).`
      );
    }

    // Un 'confirmando' reciente puede tener el confirm todavía en curso: conciliarlo ahora podría
    // cerrarlo antes de que el puente responda. Solo se concilia si quedó huérfano (caída del proceso).
    if (
      row.estado === "confirmando" &&
      Date.parse(nowIso) - Date.parse(row.actualizada_en) < CONFIRMANDO_STALE_MS
    ) {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_CONFIRM_IN_PROGRESS",
        "El confirm de esta transferencia sigue en curso; se puede conciliar cuando termine o quede huérfano."
      );
    }

    const consulta = await this.bridge.conciliarTransferenciaTitular(referenciaProveedor);

    // §8: solo `success` permite afirmar que se movió dinero. Un `no_encontrada` de una transferencia
    // ya enviada al proveedor no prueba que se haya rechazado: sigue incierta y bloqueada.
    let resolvedState: StoredHolderTransferRow["estado"] | null = null;
    if (consulta.hallazgo === "encontrada_confirmada") {
      resolvedState = "confirmada";
    } else if (consulta.hallazgo === "encontrada_rechazada") {
      resolvedState = "rechazada";
    } else if (consulta.hallazgo === "encontrada_pendiente") {
      resolvedState = "pendiente_proveedor";
    }

    if (resolvedState !== null) {
      withImmediateTransaction(this.db, () => {
        const updateRes = this.db
          .prepare(
            `UPDATE transferencias_titular_belo
             SET estado = ?, actualizada_en = ?
             WHERE referencia_proveedor = ? AND estado IN ('incierta', 'confirmando', 'pendiente_proveedor')`
          )
          .run(resolvedState, consulta.consultado_en, referenciaProveedor);

        if (updateRes.changes !== 1) {
          throw new ExecutionGuardError(
            "HOLDER_RECONCILE_STATE_CHANGED",
            `La transferencia '${referenciaProveedor}' cambió de estado durante la conciliación.`
          );
        }

        appendAuditEventInTx(this.db, this.contracts, {
          evento_id: this.nextAuditEventId("rec"),
          ts: consulta.consultado_en,
          familia_id: row.familia_id,
          billetera_id: row.billetera_id,
          propuesta_id: null,
          correlacion_id: `corr_holder_${row.referencia_proveedor}`,
          actor: { tipo: "sistema", id: "orquestador" },
          accion: "conciliacion_resuelta",
          de_estado: null,
          a_estado: null,
          motivos: [],
          comision: consulta.comision,
          payload: {
            operacion_titular_directa: true,
            referencia_proveedor: referenciaProveedor,
            hallazgo: consulta.hallazgo,
            estado_final: resolvedState,
          },
          explicacion: null,
        });
      });
    }

    return consulta;
  }
}
