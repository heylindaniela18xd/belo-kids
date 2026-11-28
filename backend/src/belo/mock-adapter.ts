import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256Hex, type ContractRegistry } from "../contracts/registry.ts";
import type {
  CausaPendienteProveedor,
  ConsultaReferencia,
  CotizacionEjecucion,
  Monto,
  MotivoRechazoProveedor,
  RespuestaConsulta,
  ResultadoEjecucion,
  ResultadoTarjeta,
  SolicitudEjecucion,
  SolicitudTarjeta,
} from "../contracts/types.ts";
import { withImmediateTransaction } from "../db/sqlite.ts";
import type { BeloAdapter, HolderTransferPreviewQuote } from "./ports.ts";
import {
  MOCK_BELO_ASSUMPTIONS,
  MockBeloScenarioRegistry,
  type BeloAdapterAssumption,
  type MockCardScenario,
  type MockExecutionScenario,
  type MockLookupScenario,
} from "./scenarios.ts";

const QUOTE_TTL_MS = 5 * 60 * 1000;
const PENDING_APPROVAL_TTL_MS = 15 * 60 * 1000;

export const MOCK_BELO_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS ejecuciones_belo (
  clave_idempotencia TEXT NOT NULL,
  operacion TEXT NOT NULL,
  fase TEXT NOT NULL,
  propuesta_id TEXT,
  billetera_id TEXT NOT NULL,
  referencia_externa TEXT,
  referencia_proveedor TEXT,
  estado_resultado TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  solicitud_json TEXT NOT NULL,
  respuesta_json TEXT NOT NULL,
  creada_en TEXT NOT NULL,
  actualizada_en TEXT NOT NULL,
  PRIMARY KEY (clave_idempotencia, operacion, fase)
);

CREATE INDEX IF NOT EXISTS idx_ejecuciones_belo_ref_prov
  ON ejecuciones_belo(referencia_proveedor);

CREATE INDEX IF NOT EXISTS idx_ejecuciones_belo_ref_ext
  ON ejecuciones_belo(referencia_externa);

CREATE TABLE IF NOT EXISTS tarjetas_simuladas_belo (
  billetera_id TEXT PRIMARY KEY,
  estado_tarjeta TEXT NOT NULL CHECK (estado_tarjeta IN ('activa', 'congelada', 'desconocido')),
  actualizada_en TEXT NOT NULL
);
`;

export interface MockBeloAdapterOptions {
  db: DatabaseSync;
  contracts: ContractRegistry;
  clock?: () => Date;
  scenarios?: MockBeloScenarioRegistry;
}

export interface SimulatedWalletBalanceView {
  billetera_id: string;
  moneda: string;
  exponente: number;
  total: number;
  reservado: number;
  ahorrado_en_metas: number;
  disponible: number;
  estado_billetera: "activa" | "congelada";
  estado_tarjeta: "activa" | "congelada" | "desconocido";
}

export interface SimulatedActivityRecord {
  movimiento_id: string;
  billetera_id: string;
  tipo: string;
  etiqueta: string;
  unidades_menores: number;
  moneda: string;
  exponente: number;
  ts: string;
}

export interface RawBeloProviderStatusInput {
  status: "success" | "pending" | "awaiting_approval" | "failed";
  approval?: "awaiting" | "rejected" | "expired" | null;
  failureCode?: MotivoRechazoProveedor;
  expiraEn?: string | null;
}

/**
 * Traduce el estado reportado por Belo (`status` + `approval`, incluyendo `approval: null` de OQ-18)
 * a los campos del contrato interno `ejecucion.schema.json` (`docs/arquitectura/04-contratos.md` §4).
 */
export function translateBeloProviderStatus(input: RawBeloProviderStatusInput): {
  resultado: "confirmado" | "pendiente_proveedor" | "rechazado";
  causa_pendiente: CausaPendienteProveedor | null;
  motivo_rechazo: MotivoRechazoProveedor | null;
  expira_en: string | null;
  requiere_paso_app_titular: boolean;
} {
  if (input.status === "success") {
    return {
      resultado: "confirmado",
      causa_pendiente: null,
      motivo_rechazo: null,
      expira_en: null,
      requiere_paso_app_titular: false,
    };
  }

  if (input.status === "awaiting_approval" || input.approval === "awaiting") {
    return {
      resultado: "pendiente_proveedor",
      causa_pendiente: "aprobacion_titular",
      motivo_rechazo: null,
      expira_en: input.expiraEn ?? null,
      requiere_paso_app_titular: true,
    };
  }

  if (input.status === "pending") {
    // OQ-18: con approval: null y status: pending, es pendiente por liquidación sin afirmar segundo paso en la app
    return {
      resultado: "pendiente_proveedor",
      causa_pendiente: "liquidacion",
      motivo_rechazo: null,
      expira_en: input.expiraEn ?? null,
      requiere_paso_app_titular: false,
    };
  }

  if (input.approval === "rejected") {
    return {
      resultado: "rechazado",
      causa_pendiente: null,
      motivo_rechazo: "aprobacion_proveedor_rechazada",
      expira_en: null,
      requiere_paso_app_titular: false,
    };
  }

  if (input.approval === "expired") {
    return {
      resultado: "rechazado",
      causa_pendiente: null,
      motivo_rechazo: "aprobacion_proveedor_vencida",
      expira_en: null,
      requiere_paso_app_titular: false,
    };
  }

  return {
    resultado: "rechazado",
    causa_pendiente: null,
    motivo_rechazo: input.failureCode ?? "operacion_invalida",
    expira_en: null,
    requiere_paso_app_titular: false,
  };
}

/**
 * Verifica que el monto de la cotización coincida exactamente con el monto autorizado (OQ-17 / guardia §6.7).
 * Si difiere, no se puede confirmar esa cotización y hace falta una nueva.
 */
export function verifyQuoteMatchesExpectedAmount(
  expectedMonto: Monto,
  quotedMonto: Monto
): { matches: boolean; reason: string | null } {
  if (
    expectedMonto.moneda !== quotedMonto.moneda ||
    expectedMonto.exponente !== quotedMonto.exponente ||
    expectedMonto.unidades_menores !== quotedMonto.unidades_menores
  ) {
    return {
      matches: false,
      reason: "El monto de la cotización difiere del monto autorizado; no se confirma (OQ-17).",
    };
  }
  return { matches: true, reason: null };
}

/**
 * Construye el payload de auditoría para la transferencia directa del titular en Belo real (D18 / OQ-17),
 * separada de la billetera del niño y sin inventar un propuesta_id infantil.
 */
export function buildHolderDirectTransferAuditPayload(params: {
  titular_id: string;
  cotizacion: HolderTransferPreviewQuote;
  fase: "cotizacion_recibida" | "ejecucion_confirmada" | "ejecucion_pendiente" | "ejecucion_rechazada" | "ejecucion_incierta" | "cotizacion_descartada_por_cambio";
  motivo_cambio?: string;
}): {
  propuesta_id: null;
  comision: Monto | null;
  payload: Record<string, unknown>;
} {
  return {
    propuesta_id: null,
    comision: params.cotizacion.comision,
    payload: {
      operacion_titular_directa: true,
      titular_id: params.titular_id,
      belotag_destino: params.cotizacion.belotag_destino,
      referencia_proveedor: params.cotizacion.referencia_proveedor,
      monto: params.cotizacion.monto,
      expira_en: params.cotizacion.expira_en,
      fase_directa: params.fase,
      ...(params.motivo_cambio ? { motivo_cambio: params.motivo_cambio } : {}),
    },
  };
}

function addMsToIso(baseIso: string, deltaMs: number): string {
  const baseMs = Date.parse(baseIso);
  const safeBase = Number.isNaN(baseMs) ? Date.now() : baseMs;
  return new Date(safeBase + deltaMs).toISOString();
}

function buildBusinessSignatureForExecution(solicitud: SolicitudEjecucion): string {
  return sha256Hex(
    canonicalJson({
      operacion: solicitud.operacion,
      fase: solicitud.fase,
      propuesta_id: solicitud.propuesta_id,
      billetera_id: solicitud.billetera_id,
      referencia_externa: solicitud.referencia_externa,
      referencia_proveedor: solicitud.referencia_proveedor ?? null,
      monto: solicitud.monto,
      comercio: solicitud.comercio ?? null,
      contraparte: solicitud.contraparte ?? null,
    })
  );
}

function buildBusinessSignatureForCard(solicitud: SolicitudTarjeta): string {
  return sha256Hex(
    canonicalJson({
      operacion: solicitud.operacion,
      billetera_id: solicitud.billetera_id,
      accion: solicitud.accion,
      motivo: solicitud.motivo,
    })
  );
}

export class MockBeloAdapter implements BeloAdapter {
  public readonly mode = "mock" as const;
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly clock: () => Date;
  public readonly scenarios: MockBeloScenarioRegistry;
  private sequenceCounter = 100;

  constructor(options: MockBeloAdapterOptions) {
    this.db = options.db;
    this.contracts = options.contracts;
    this.clock = options.clock ?? (() => new Date());
    this.scenarios = options.scenarios ?? new MockBeloScenarioRegistry();
    this.db.exec(MOCK_BELO_SQLITE_DDL);
  }

  public getAssumptions(): ReadonlyArray<BeloAdapterAssumption> {
    return MOCK_BELO_ASSUMPTIONS;
  }

  public obtenerSaldoSimulado(billeteraId: string): SimulatedWalletBalanceView | null {
    const row = this.db
      .prepare(
        `SELECT billetera_id, moneda, exponente, total, reservado, ahorrado_en_metas, disponible, estado_billetera
         FROM billeteras
         WHERE billetera_id = ?`
      )
      .get(billeteraId) as
      | {
          billetera_id: string;
          moneda: string;
          exponente: number;
          total: number;
          reservado: number;
          ahorrado_en_metas: number;
          disponible: number;
          estado_billetera: "activa" | "congelada";
        }
      | undefined;

    if (!row) {
      return null;
    }

    const card = this.db
      .prepare("SELECT estado_tarjeta FROM tarjetas_simuladas_belo WHERE billetera_id = ?")
      .get(billeteraId) as { estado_tarjeta: "activa" | "congelada" | "desconocido" } | undefined;

    return {
      ...row,
      estado_tarjeta:
        card?.estado_tarjeta ?? (row.estado_billetera === "congelada" ? "congelada" : "activa"),
    };
  }

  public listarActividadSimulada(billeteraId: string): SimulatedActivityRecord[] {
    const rows = this.db
      .prepare(
        `SELECT movimiento_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
         FROM movimientos_historial
         WHERE billetera_id = ?
         ORDER BY ts ASC`
      )
      .all(billeteraId) as unknown as SimulatedActivityRecord[];
    return rows;
  }

  public setExecutionScenario(targetKey: string, scenario: MockExecutionScenario): void {
    this.scenarios.setExecutionScenario(targetKey, scenario);
  }

  public setLookupScenario(targetKey: string, scenario: MockLookupScenario): void {
    this.scenarios.setLookupScenario(targetKey, scenario);
  }

  public setCardScenario(targetKey: string, scenario: MockCardScenario): void {
    this.scenarios.setCardScenario(targetKey, scenario);
  }

  private nextProviderReference(): string {
    this.sequenceCounter += 1;
    return `sim_tx_${String(this.sequenceCounter).padStart(6, "0")}`;
  }

  public async ejecutar(
    solicitud: SolicitudEjecucion
  ): Promise<CotizacionEjecucion | ResultadoEjecucion> {
    this.contracts.assertValid("ejecucion", solicitud);
    const nowIso = this.clock().toISOString();
    const requestHash = buildBusinessSignatureForExecution(solicitud);

    return withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare(
          `SELECT request_hash, respuesta_json
           FROM ejecuciones_belo
           WHERE clave_idempotencia = ? AND operacion = ? AND fase = ?`
        )
        .get(solicitud.clave_idempotencia, solicitud.operacion, solicitud.fase) as
        | { request_hash: string; respuesta_json: string }
        | undefined;

      if (existing) {
        if (existing.request_hash !== requestHash) {
          const conflictResponse: ResultadoEjecucion = {
            schema_version: "1.1.0",
            tipo_mensaje: "resultado_ejecucion",
            clave_idempotencia: solicitud.clave_idempotencia,
            propuesta_id: solicitud.propuesta_id,
            resultado: "rechazado",
            referencia_proveedor: solicitud.referencia_proveedor ?? null,
            motivo_rechazo: "operacion_invalida",
            causa_incertidumbre: null,
            reintentable: false,
            recibido_en: nowIso,
          };
          this.contracts.assertValid("ejecucion", conflictResponse);
          return conflictResponse;
        }
        const cached = JSON.parse(existing.respuesta_json) as
          | CotizacionEjecucion
          | ResultadoEjecucion;
        this.contracts.assertValid("ejecucion", cached);
        return cached;
      }

      if (solicitud.fase === "cotizar") {
        return this.handleCotizarInTx(solicitud, requestHash, nowIso);
      }

      return this.handleConfirmarInTx(solicitud, requestHash, nowIso);
    });
  }

  private handleCotizarInTx(
    solicitud: SolicitudEjecucion,
    requestHash: string,
    nowIso: string
  ): CotizacionEjecucion | ResultadoEjecucion {
    const scenario = this.scenarios.getExecutionScenario([
      `${solicitud.clave_idempotencia}:cotizar`,
      `${solicitud.propuesta_id}:cotizar`,
    ]);

    if (scenario && scenario.outcome !== "confirmado") {
      const failedQuoteResult = this.buildResultadoFromScenario(
        solicitud,
        scenario,
        null,
        nowIso
      );
      this.persistExecutionRecordInTx({
        claveIdempotencia: solicitud.clave_idempotencia,
        operacion: solicitud.operacion,
        fase: "cotizar",
        propuestaId: solicitud.propuesta_id,
        billeteraId: solicitud.billetera_id,
        referenciaExterna: solicitud.referencia_externa,
        referenciaProveedor: failedQuoteResult.referencia_proveedor,
        estadoResultado: failedQuoteResult.resultado,
        requestHash,
        solicitud,
        respuesta: failedQuoteResult,
        nowIso,
      });
      return failedQuoteResult;
    }

    const refProveedor =
      (scenario?.outcome === "confirmado" ? scenario.referencia_proveedor : undefined) ??
      this.nextProviderReference();
    const comisionUnidades =
      scenario?.outcome === "confirmado" ? (scenario.comision_unidades_menores ?? 0) : 0;
    const montoCotizado =
      (scenario?.outcome === "confirmado" ? scenario.monto_cotizado_override : undefined) ??
      solicitud.monto;

    const cotizacion: CotizacionEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "cotizacion",
      clave_idempotencia: solicitud.clave_idempotencia,
      propuesta_id: solicitud.propuesta_id,
      referencia_proveedor: refProveedor,
      monto: montoCotizado,
      comision: {
        unidades_menores: comisionUnidades,
        exponente: solicitud.monto.exponente,
        moneda: solicitud.monto.moneda,
      },
      debits: [montoCotizado],
      expira_en: addMsToIso(solicitud.solicitada_en, QUOTE_TTL_MS),
      recibido_en: nowIso,
    };

    this.contracts.assertValid("ejecucion", cotizacion);
    this.persistExecutionRecordInTx({
      claveIdempotencia: solicitud.clave_idempotencia,
      operacion: solicitud.operacion,
      fase: "cotizar",
      propuestaId: solicitud.propuesta_id,
      billeteraId: solicitud.billetera_id,
      referenciaExterna: solicitud.referencia_externa,
      referenciaProveedor: cotizacion.referencia_proveedor,
      estadoResultado: "cotizado",
      requestHash,
      solicitud,
      respuesta: cotizacion,
      nowIso,
    });

    return cotizacion;
  }

  private handleConfirmarInTx(
    solicitud: SolicitudEjecucion,
    requestHash: string,
    nowIso: string
  ): ResultadoEjecucion {
    const refProveedor = solicitud.referencia_proveedor ?? null;

    const quoteRow = this.db
      .prepare(
        `SELECT respuesta_json
         FROM ejecuciones_belo
         WHERE fase = 'cotizar'
           AND (referencia_proveedor = ? OR (clave_idempotencia = ? AND operacion = ?))
         ORDER BY creada_en DESC
         LIMIT 1`
      )
      .get(refProveedor, solicitud.clave_idempotencia, solicitud.operacion) as
      | { respuesta_json: string }
      | undefined;

    const explicitScenario = this.scenarios.getExecutionScenario([
      `${solicitud.clave_idempotencia}:confirmar`,
      solicitud.clave_idempotencia,
      solicitud.propuesta_id,
      refProveedor,
      solicitud.billetera_id,
    ]);

    if (!quoteRow && !explicitScenario) {
      const invalidWithoutQuote: ResultadoEjecucion = {
        schema_version: "1.1.0",
        tipo_mensaje: "resultado_ejecucion",
        clave_idempotencia: solicitud.clave_idempotencia,
        propuesta_id: solicitud.propuesta_id,
        resultado: "rechazado",
        referencia_proveedor: refProveedor,
        motivo_rechazo: "operacion_invalida",
        causa_incertidumbre: null,
        reintentable: false,
        recibido_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", invalidWithoutQuote);
      this.persistExecutionRecordInTx({
        claveIdempotencia: solicitud.clave_idempotencia,
        operacion: solicitud.operacion,
        fase: "confirmar",
        propuestaId: solicitud.propuesta_id,
        billeteraId: solicitud.billetera_id,
        referenciaExterna: solicitud.referencia_externa,
        referenciaProveedor: refProveedor,
        estadoResultado: "rechazado",
        requestHash,
        solicitud,
        respuesta: invalidWithoutQuote,
        nowIso,
      });
      return invalidWithoutQuote;
    }

    if (quoteRow) {
      const parsedQuote = JSON.parse(quoteRow.respuesta_json) as CotizacionEjecucion;
      if (parsedQuote.tipo_mensaje === "cotizacion") {
        const amountCheck = verifyQuoteMatchesExpectedAmount(
          solicitud.monto,
          parsedQuote.monto
        );

        if (parsedQuote.referencia_proveedor !== refProveedor || !amountCheck.matches) {
          const mismatchResult: ResultadoEjecucion = {
            schema_version: "1.1.0",
            tipo_mensaje: "resultado_ejecucion",
            clave_idempotencia: solicitud.clave_idempotencia,
            propuesta_id: solicitud.propuesta_id,
            resultado: "rechazado",
            referencia_proveedor: refProveedor,
            motivo_rechazo: "operacion_invalida",
            causa_incertidumbre: null,
            reintentable: false,
            recibido_en: nowIso,
          };
          this.contracts.assertValid("ejecucion", mismatchResult);
          return mismatchResult;
        }

        if (
          Date.parse(parsedQuote.expira_en) <= Date.parse(solicitud.solicitada_en) &&
          !explicitScenario
        ) {
          const expiredResult: ResultadoEjecucion = {
            schema_version: "1.1.0",
            tipo_mensaje: "resultado_ejecucion",
            clave_idempotencia: solicitud.clave_idempotencia,
            propuesta_id: solicitud.propuesta_id,
            resultado: "rechazado",
            referencia_proveedor: refProveedor,
            motivo_rechazo: "aprobacion_proveedor_vencida",
            causa_incertidumbre: null,
            reintentable: false,
            recibido_en: nowIso,
          };
          this.contracts.assertValid("ejecucion", expiredResult);
          this.persistExecutionRecordInTx({
            claveIdempotencia: solicitud.clave_idempotencia,
            operacion: solicitud.operacion,
            fase: "confirmar",
            propuestaId: solicitud.propuesta_id,
            billeteraId: solicitud.billetera_id,
            referenciaExterna: solicitud.referencia_externa,
            referenciaProveedor: refProveedor,
            estadoResultado: "rechazado",
            requestHash,
            solicitud,
            respuesta: expiredResult,
            nowIso,
          });
          return expiredResult;
        }
      }
    }

    const activeScenario: MockExecutionScenario = explicitScenario ?? {
      outcome: "confirmado",
      referencia_proveedor: refProveedor ?? this.nextProviderReference(),
    };

    const resultado = this.buildResultadoFromScenario(
      solicitud,
      activeScenario,
      refProveedor,
      nowIso
    );

    let storedOutcome: string = resultado.resultado;
    if (
      activeScenario.outcome === "incierto" &&
      activeScenario.final_lookup_hallazgo === "encontrada_confirmada"
    ) {
      storedOutcome = "confirmado_tras_incierto";
    } else if (
      activeScenario.outcome === "incierto" &&
      activeScenario.final_lookup_hallazgo === "encontrada_rechazada"
    ) {
      storedOutcome = "rechazado_tras_incierto";
    } else if (
      activeScenario.outcome === "incierto" &&
      activeScenario.final_lookup_hallazgo === "encontrada_pendiente"
    ) {
      storedOutcome = "pendiente_tras_incierto";
    } else if (
      activeScenario.outcome === "incierto" &&
      activeScenario.final_lookup_hallazgo === "no_encontrada"
    ) {
      storedOutcome = "no_encontrada_tras_incierto";
    }

    this.persistExecutionRecordInTx({
      claveIdempotencia: solicitud.clave_idempotencia,
      operacion: solicitud.operacion,
      fase: "confirmar",
      propuestaId: solicitud.propuesta_id,
      billeteraId: solicitud.billetera_id,
      referenciaExterna: solicitud.referencia_externa,
      referenciaProveedor: resultado.referencia_proveedor,
      estadoResultado: storedOutcome,
      requestHash,
      solicitud,
      respuesta: resultado,
      nowIso,
    });

    return resultado;
  }

  private buildResultadoFromScenario(
    solicitud: SolicitudEjecucion,
    scenario: MockExecutionScenario,
    fallbackRefProveedor: string | null,
    nowIso: string
  ): ResultadoEjecucion {
    if (scenario.outcome === "confirmado") {
      const ref = scenario.referencia_proveedor ?? fallbackRefProveedor ?? this.nextProviderReference();
      const comision: Monto = {
        unidades_menores: scenario.comision_unidades_menores ?? 0,
        exponente: solicitud.monto.exponente,
        moneda: solicitud.monto.moneda,
      };
      const out: ResultadoEjecucion = {
        schema_version: "1.1.0",
        tipo_mensaje: "resultado_ejecucion",
        clave_idempotencia: solicitud.clave_idempotencia,
        propuesta_id: solicitud.propuesta_id,
        resultado: "confirmado",
        referencia_proveedor: ref,
        motivo_rechazo: null,
        causa_incertidumbre: null,
        comision,
        reintentable: false,
        recibido_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", out);
      return out;
    }

    if (scenario.outcome === "rechazado") {
      const out: ResultadoEjecucion = {
        schema_version: "1.1.0",
        tipo_mensaje: "resultado_ejecucion",
        clave_idempotencia: solicitud.clave_idempotencia,
        propuesta_id: solicitud.propuesta_id,
        resultado: "rechazado",
        referencia_proveedor:
          scenario.referencia_proveedor !== undefined
            ? scenario.referencia_proveedor
            : fallbackRefProveedor,
        motivo_rechazo: scenario.motivo_rechazo,
        causa_incertidumbre: null,
        reintentable: false,
        recibido_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", out);
      return out;
    }

    if (scenario.outcome === "pendiente_proveedor") {
      const ref = scenario.referencia_proveedor ?? fallbackRefProveedor ?? this.nextProviderReference();
      const expiraEn = addMsToIso(nowIso, scenario.ttl_ms ?? PENDING_APPROVAL_TTL_MS);
      const out: ResultadoEjecucion = {
        schema_version: "1.1.0",
        tipo_mensaje: "resultado_ejecucion",
        clave_idempotencia: solicitud.clave_idempotencia,
        propuesta_id: solicitud.propuesta_id,
        resultado: "pendiente_proveedor",
        referencia_proveedor: ref,
        motivo_rechazo: null,
        causa_incertidumbre: null,
        causa_pendiente: scenario.causa_pendiente,
        expira_en: expiraEn,
        comision: null,
        reintentable: false,
        recibido_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", out);
      return out;
    }

    const out: ResultadoEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "resultado_ejecucion",
      clave_idempotencia: solicitud.clave_idempotencia,
      propuesta_id: solicitud.propuesta_id,
      resultado: "incierto",
      referencia_proveedor:
        scenario.referencia_proveedor !== undefined
          ? scenario.referencia_proveedor
          : fallbackRefProveedor,
      motivo_rechazo: null,
      causa_incertidumbre: scenario.causa_incertidumbre,
      reintentable: true,
      recibido_en: nowIso,
    };
    this.contracts.assertValid("ejecucion", out);
    return out;
  }

  private persistExecutionRecordInTx(params: {
    claveIdempotencia: string;
    operacion: string;
    fase: string;
    propuestaId: string;
    billeteraId: string;
    referenciaExterna: string;
    referenciaProveedor: string | null;
    estadoResultado: string;
    requestHash: string;
    solicitud: unknown;
    respuesta: unknown;
    nowIso: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ejecuciones_belo (
          clave_idempotencia,
          operacion,
          fase,
          propuesta_id,
          billetera_id,
          referencia_externa,
          referencia_proveedor,
          estado_resultado,
          request_hash,
          solicitud_json,
          respuesta_json,
          creada_en,
          actualizada_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.claveIdempotencia,
        params.operacion,
        params.fase,
        params.propuestaId,
        params.billeteraId,
        params.referenciaExterna,
        params.referenciaProveedor,
        params.estadoResultado,
        params.requestHash,
        JSON.stringify(params.solicitud),
        JSON.stringify(params.respuesta),
        params.nowIso,
        params.nowIso
      );
  }

  public async consultarOperacion(consulta: ConsultaReferencia): Promise<RespuestaConsulta> {
    this.contracts.assertValid("ejecucion", consulta);
    const nowIso = this.clock().toISOString();

    const lookupOverride = this.scenarios.consumeLookupScenario([
      consulta.referencia_proveedor,
      consulta.referencia_externa,
      consulta.billetera_id,
    ]);

    const row = this.db
      .prepare(
        `SELECT estado_resultado, referencia_proveedor, solicitud_json, respuesta_json
         FROM ejecuciones_belo
         WHERE billetera_id = ?
           AND (
             (? IS NOT NULL AND referencia_proveedor = ?)
             OR referencia_externa = ?
           )
         ORDER BY CASE WHEN fase = 'confirmar' THEN 0 ELSE 1 END, creada_en DESC
         LIMIT 1`
      )
      .get(
        consulta.billetera_id,
        consulta.referencia_proveedor ?? null,
        consulta.referencia_proveedor ?? null,
        consulta.referencia_externa
      ) as
      | {
          estado_resultado: string;
          referencia_proveedor: string | null;
          solicitud_json: string;
          respuesta_json: string;
        }
      | undefined;

    const solicitudOriginal = row
      ? (JSON.parse(row.solicitud_json) as SolicitudEjecucion)
      : undefined;
    const respuestaOriginal = row
      ? (JSON.parse(row.respuesta_json) as CotizacionEjecucion | ResultadoEjecucion)
      : undefined;

    if (lookupOverride) {
      const response: RespuestaConsulta = {
        schema_version: "1.1.0",
        tipo_mensaje: "respuesta_consulta",
        referencia_externa: consulta.referencia_externa,
        hallazgo: lookupOverride.hallazgo,
        ...(lookupOverride.motivo_rechazo !== undefined
          ? { motivo_rechazo: lookupOverride.motivo_rechazo }
          : {}),
        ...(lookupOverride.expira_en !== undefined ? { expira_en: lookupOverride.expira_en } : {}),
        referencia_proveedor:
          consulta.referencia_proveedor ?? row?.referencia_proveedor ?? null,
        monto:
          lookupOverride.hallazgo === "no_encontrada" ||
          lookupOverride.hallazgo === "consulta_fallida"
            ? null
            : (solicitudOriginal?.monto ?? null),
        consultado_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", response);
      return response;
    }

    if (!row || row.estado_resultado === "cotizado" || row.estado_resultado === "no_encontrada_tras_incierto") {
      const notFound: RespuestaConsulta = {
        schema_version: "1.1.0",
        tipo_mensaje: "respuesta_consulta",
        referencia_externa: consulta.referencia_externa,
        hallazgo: "no_encontrada",
        referencia_proveedor: consulta.referencia_proveedor ?? row?.referencia_proveedor ?? null,
        monto: null,
        consultado_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", notFound);
      return notFound;
    }

    if (
      row.estado_resultado === "confirmado" ||
      row.estado_resultado === "confirmado_tras_incierto"
    ) {
      const foundConfirmed: RespuestaConsulta = {
        schema_version: "1.1.0",
        tipo_mensaje: "respuesta_consulta",
        referencia_externa: consulta.referencia_externa,
        hallazgo: "encontrada_confirmada",
        referencia_proveedor: row.referencia_proveedor,
        monto: solicitudOriginal?.monto ?? null,
        consultado_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", foundConfirmed);
      return foundConfirmed;
    }

    if (
      row.estado_resultado === "rechazado" ||
      row.estado_resultado === "rechazado_tras_incierto"
    ) {
      const motivoRechazo =
        respuestaOriginal?.tipo_mensaje === "resultado_ejecucion"
          ? (respuestaOriginal.motivo_rechazo ?? "operacion_invalida")
          : "operacion_invalida";
      const foundRejected: RespuestaConsulta = {
        schema_version: "1.1.0",
        tipo_mensaje: "respuesta_consulta",
        referencia_externa: consulta.referencia_externa,
        hallazgo: "encontrada_rechazada",
        motivo_rechazo: motivoRechazo,
        referencia_proveedor: row.referencia_proveedor,
        monto: solicitudOriginal?.monto ?? null,
        consultado_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", foundRejected);
      return foundRejected;
    }

    if (
      row.estado_resultado === "pendiente_proveedor" ||
      row.estado_resultado === "pendiente_tras_incierto"
    ) {
      const expiraEn =
        respuestaOriginal?.tipo_mensaje === "resultado_ejecucion"
          ? (respuestaOriginal.expira_en ?? null)
          : null;
      const foundPending: RespuestaConsulta = {
        schema_version: "1.1.0",
        tipo_mensaje: "respuesta_consulta",
        referencia_externa: consulta.referencia_externa,
        hallazgo: "encontrada_pendiente",
        expira_en: expiraEn,
        referencia_proveedor: row.referencia_proveedor,
        monto: solicitudOriginal?.monto ?? null,
        consultado_en: nowIso,
      };
      this.contracts.assertValid("ejecucion", foundPending);
      return foundPending;
    }

    const failedLookup: RespuestaConsulta = {
      schema_version: "1.1.0",
      tipo_mensaje: "respuesta_consulta",
      referencia_externa: consulta.referencia_externa,
      hallazgo: "consulta_fallida",
      referencia_proveedor: row.referencia_proveedor,
      monto: null,
      consultado_en: nowIso,
    };
    this.contracts.assertValid("ejecucion", failedLookup);
    return failedLookup;
  }

  public async gestionarTarjeta(solicitud: SolicitudTarjeta): Promise<ResultadoTarjeta> {
    this.contracts.assertValid("ejecucion", solicitud);
    const nowIso = this.clock().toISOString();
    const requestHash = buildBusinessSignatureForCard(solicitud);

    return withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare(
          `SELECT request_hash, respuesta_json
           FROM ejecuciones_belo
           WHERE clave_idempotencia = ? AND operacion = 'gestionar_tarjeta' AND fase = 'tarjeta'`
        )
        .get(solicitud.clave_idempotencia) as
        | { request_hash: string; respuesta_json: string }
        | undefined;

      if (existing) {
        if (existing.request_hash !== requestHash) {
          const conflictCard: ResultadoTarjeta = {
            schema_version: "1.1.0",
            tipo_mensaje: "resultado_tarjeta",
            clave_idempotencia: solicitud.clave_idempotencia,
            billetera_id: solicitud.billetera_id,
            resultado: "rechazado",
            estado_tarjeta: "desconocido",
            reintentable: false,
            recibido_en: nowIso,
          };
          this.contracts.assertValid("ejecucion", conflictCard);
          return conflictCard;
        }
        const cached = JSON.parse(existing.respuesta_json) as ResultadoTarjeta;
        this.contracts.assertValid("ejecucion", cached);
        return cached;
      }

      const cardScenario = this.scenarios.getCardScenario([
        solicitud.clave_idempotencia,
        solicitud.billetera_id,
      ]);

      if (cardScenario) {
        const injected: ResultadoTarjeta = {
          schema_version: "1.1.0",
          tipo_mensaje: "resultado_tarjeta",
          clave_idempotencia: solicitud.clave_idempotencia,
          billetera_id: solicitud.billetera_id,
          resultado: cardScenario.resultado,
          estado_tarjeta:
            cardScenario.estado_tarjeta ??
            (cardScenario.resultado === "incierto" ? "desconocido" : "congelada"),
          reintentable:
            cardScenario.reintentable ?? (cardScenario.resultado === "incierto"),
          recibido_en: nowIso,
        };
        this.contracts.assertValid("ejecucion", injected);
        this.persistExecutionRecordInTx({
          claveIdempotencia: solicitud.clave_idempotencia,
          operacion: "gestionar_tarjeta",
          fase: "tarjeta",
          propuestaId: solicitud.billetera_id,
          billeteraId: solicitud.billetera_id,
          referenciaExterna: solicitud.billetera_id,
          referenciaProveedor: null,
          estadoResultado: injected.resultado,
          requestHash,
          solicitud,
          respuesta: injected,
          nowIso,
        });
        return injected;
      }

      const currentCard = this.db
        .prepare("SELECT estado_tarjeta FROM tarjetas_simuladas_belo WHERE billetera_id = ?")
        .get(solicitud.billetera_id) as { estado_tarjeta: "activa" | "congelada" | "desconocido" } | undefined;

      const targetState: "activa" | "congelada" =
        solicitud.accion === "congelar" ? "congelada" : "activa";
      const resultado: "aplicado" | "ya_aplicado" =
        currentCard?.estado_tarjeta === targetState ? "ya_aplicado" : "aplicado";

      this.db
        .prepare(
          `INSERT INTO tarjetas_simuladas_belo (billetera_id, estado_tarjeta, actualizada_en)
           VALUES (?, ?, ?)
           ON CONFLICT(billetera_id) DO UPDATE SET
             estado_tarjeta = excluded.estado_tarjeta,
             actualizada_en = excluded.actualizada_en`
        )
        .run(solicitud.billetera_id, targetState, nowIso);

      const response: ResultadoTarjeta = {
        schema_version: "1.1.0",
        tipo_mensaje: "resultado_tarjeta",
        clave_idempotencia: solicitud.clave_idempotencia,
        billetera_id: solicitud.billetera_id,
        resultado,
        estado_tarjeta: targetState,
        reintentable: false,
        recibido_en: nowIso,
      };

      this.contracts.assertValid("ejecucion", response);
      this.persistExecutionRecordInTx({
        claveIdempotencia: solicitud.clave_idempotencia,
        operacion: "gestionar_tarjeta",
        fase: "tarjeta",
        propuestaId: solicitud.billetera_id,
        billeteraId: solicitud.billetera_id,
        referenciaExterna: solicitud.billetera_id,
        referenciaProveedor: null,
        estadoResultado: response.resultado,
        requestHash,
        solicitud,
        respuesta: response,
        nowIso,
      });

      return response;
    });
  }
}
