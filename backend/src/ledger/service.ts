import type { DatabaseSync } from "node:sqlite";
import { AuditChainService } from "../audit/service.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import type {
  AccionAuditoria,
  Actor,
  CodigoMotivo,
  EstadoPropuesta,
  Monto,
  PeriodoSaldo,
  PlantillaEdad,
  Politica,
  Propuesta,
  ReglaPolitica,
  ReservaActiva,
  Saldo,
} from "../contracts/types.ts";
import { IdempotencyConflictError,
  executeIdempotent,
  withImmediateTransaction } from "../db/sqlite.ts";
import { buildCurrentPeriods, localCalendarBounds, rotatePeriods } from "./periods.ts";
import {
  DomainError,
  assertCanDownloadAnnualTaxReport,
  assertCanDownloadMonthlyStatement,
  assertCanEditPolicy,
  assertCanFreezeWallet,
  assertCanMoveSavings,
  assertCanReadWalletAndMovements,
  assertCanUnfreezeWallet,
  assertIsTitular,
  assertSameFamilyOrNotFound,
  type ActorSession,
} from "../families/authorization.ts";
import { buildTemplatePolicy } from "../families/policy-templates.ts";
import type { FamiliesService } from "../families/service.ts";

export interface CreateWalletInput {
  billetera_id: string;
  hijo_usuario_id: string;
  plantilla_edad?: PlantillaEdad;
  saldo_inicial_unidades_menores?: number;
  meta_inicial?: {
    meta_id: string;
    nombre: string;
    objetivo_unidades_menores: number;
    acumulado_inicial_unidades_menores?: number;
    porcentaje_mesada?: number;
  };
  evento_auditoria_id: string;
  correlacion_id: string;
  creada_en: string;
}

export interface WalletMovementItem {
  movimiento_id: string;
  billetera_id: string;
  tipo: "mesada" | "ahorro_meta" | "compra" | "transferencia_p2p";
  etiqueta: string;
  unidades_menores: number;
  moneda: string;
  exponente: number;
  ts: string;
}

export interface MonthlyStatementView {
  billetera_id: string;
  familia_id: string;
  periodo_mes: string;
  moneda: string;
  exponente: number;
  disponible_cierre: number;
  ahorrado_en_metas_cierre: number;
  movimientos: WalletMovementItem[];
}

export interface AnnualTaxReportView {
  billetera_id: string;
  familia_id: string;
  anio_fiscal: number;
  titular_responsable_id: string;
  moneda: string;
  exponente: number;
  total_mesadas_unidades_menores: number;
  total_compras_unidades_menores: number;
  total_ahorrado_metas_unidades_menores: number;
  saldo_cierre_unidades_menores: number;
  cantidad_movimientos: number;
}

export interface PomboWalletReadSnapshot {
  billetera_id: string;
  familia_id: string;
  apodo_nino: string;
  plantilla_edad: PlantillaEdad;
  zona_horaria: string;
  moneda: string;
  exponente: number;
  saldo_resumen: {
    total: number;
    disponible: number;
    reservado: number;
    ahorrado_en_metas: number;
    estado_billetera: "activa" | "congelada";
    version: number;
  };
  periodos: PeriodoSaldo[];
  metas_activas: Array<{
    meta_id: string;
    nombre: string;
    objetivo: number;
    acumulado: number;
    porcentaje_mesada: number;
  }>;
  politica_version: number;
  reglas_vigentes: Politica["reglas"];
  agenda_contactos_p2p: string[];
  ultimos_movimientos: WalletMovementItem[];
}

export interface AllowanceSplitResult {
  total_mesada_unidades_menores: number;
  porcentaje_aplicado: number;
  separado_a_meta_unidades_menores: number;
  disponible_agregado_unidades_menores: number;
}

export interface GoalProgressView {
  meta_id: string;
  billetera_id: string;
  nombre: string;
  objetivo_unidades_menores: number;
  acumulado_unidades_menores: number;
  faltante_unidades_menores: number;
  porcentaje_progreso: number;
  porcentaje_mesada: number;
  activa: boolean;
}

export interface AllowanceCreditResult {
  saldo: Saldo;
  separado_a_meta_unidades_menores: number;
  disponible_agregado_unidades_menores: number;
  meta_id: string | null;
  porcentaje_aplicado: number;
  meta_progreso: GoalProgressView | null;
  movimientos_registrados: WalletMovementItem[];
}

/**
 * Topes de importe (BK-12). Mantienen cada operación y cada saldo muy por debajo de
 * Number.MAX_SAFE_INTEGER, de modo que sumas, multiplicaciones y lecturas de SQLite sigan siendo exactas.
 * Con exponente 2: 1.000 millones por operación y 10.000 millones de saldo total.
 */
export const MAX_UNIDADES_MENORES_OPERACION = 100_000_000_000;
export const MAX_UNIDADES_MENORES_SALDO = 1_000_000_000_000;

function assertImporteOperacionValido(unidadesMenores: unknown, mensaje: string): void {
  if (
    typeof unidadesMenores !== "number" ||
    !Number.isSafeInteger(unidadesMenores) ||
    unidadesMenores <= 0 ||
    unidadesMenores > MAX_UNIDADES_MENORES_OPERACION
  ) {
    throw new DomainError({
      codigo: "validacion_esquema",
      httpStatus: 422,
      mensaje: `${mensaje} (entero positivo de hasta ${MAX_UNIDADES_MENORES_OPERACION} unidades menores).`,
    });
  }
}

/** Misma regla que `idempotency_key` en `contracts/v1/propuesta.schema.json`. */
const CLAVE_IDEMPOTENCIA_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function assertClaveIdempotenciaValida(clave: unknown, accion: string): void {
  if (typeof clave !== "string" || !CLAVE_IDEMPOTENCIA_PATTERN.test(clave)) {
    throw new DomainError({
      codigo: "idempotency_key_requerida",
      httpStatus: 400,
      mensaje: `${accion} exige una clave de idempotencia estable de 16 a 64 caracteres [A-Za-z0-9_-].`,
    });
  }
}

/**
 * Criterio de redondeo (BK-12):
 * - Todo cálculo opera en unidades menores enteras.
 * - El ahorro separado a la meta es floor(unidadesMenores * porcentaje / 100), calculado sin
 *   multiplicar el importe completo: floor(u / 100) * p + floor((u % 100) * p / 100).
 * - El disponible agregado recibe exactamente el resto (unidadesMenores - separadoMeta),
 *   garantizando que disponible_agregado + separado_a_meta === total_mesada siempre.
 */
export function calcularDivisionAhorroMesada(
  unidadesMenores: number,
  porcentaje: number
): AllowanceSplitResult {
  assertImporteOperacionValido(unidadesMenores, "El importe de la mesada debe ser válido");
  if (!Number.isSafeInteger(porcentaje) || porcentaje < 0 || porcentaje > 100) {
    throw new DomainError({
      codigo: "validacion_esquema",
      httpStatus: 422,
      mensaje: "El porcentaje de ahorro debe ser un entero entre 0 y 100.",
    });
  }
  const separadoMeta =
    Math.floor(unidadesMenores / 100) * porcentaje +
    Math.floor(((unidadesMenores % 100) * porcentaje) / 100);
  const disponibleAgregado = unidadesMenores - separadoMeta;
  return {
    total_mesada_unidades_menores: unidadesMenores,
    porcentaje_aplicado: porcentaje,
    separado_a_meta_unidades_menores: separadoMeta,
    disponible_agregado_unidades_menores: disponibleAgregado,
  };
}

export const LEDGER_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS saldo_historial (
  billetera_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  as_of TEXT NOT NULL,
  total INTEGER NOT NULL,
  reservado INTEGER NOT NULL,
  ahorrado_en_metas INTEGER NOT NULL,
  disponible INTEGER NOT NULL,
  PRIMARY KEY (billetera_id, version)
);
CREATE INDEX IF NOT EXISTS idx_saldo_historial_as_of ON saldo_historial(billetera_id, as_of);
`;

function sumActiveReservations(saldo: Saldo): number {
  return saldo.reservas_activas.reduce((acc, r) => acc + r.unidades_menores, 0);
}

/** Traduce un conflicto de idempotencia (misma clave, contenido distinto) al error del contrato. */
function withIdempotencyErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof IdempotencyConflictError) {
      throw new DomainError({
        codigo: "idempotency_key_reuse",
        httpStatus: 422,
        mensaje: "La misma clave de idempotencia ya se usó con un contenido distinto.",
      });
    }
    throw error;
  }
}

function assertBalanceInvariants(saldo: Saldo): void {
  const sumaReservas = saldo.reservas_activas.reduce((acc, item) => acc + item.unidades_menores, 0);
  if (
    saldo.total < 0 ||
    saldo.reservado < 0 ||
    saldo.ahorrado_en_metas < 0 ||
    saldo.disponible < 0 ||
    saldo.reservado !== sumaReservas ||
    saldo.disponible !== saldo.total - saldo.reservado - saldo.ahorrado_en_metas
  ) {
    throw new DomainError({
      codigo: "saldo_insuficiente",
      httpStatus: 409,
      mensaje:
        "Invariante contable violado: disponible debe ser igual a total - reservado - ahorrado_en_metas y nunca negativo.",
    });
  }
}

export class LedgerService {
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly families: FamiliesService;
  private readonly audit: AuditChainService;

  constructor(options: {
    db: DatabaseSync;
    contracts: ContractRegistry;
    families: FamiliesService;
  }) {
    this.db = options.db;
    this.contracts = options.contracts;
    this.families = options.families;
    this.audit = new AuditChainService(this.db, this.contracts);
    this.db.exec(LEDGER_SQLITE_DDL);
  }

  private insertSnapshotInTx(saldo: Saldo): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO saldo_historial (
          billetera_id, version, as_of, total, reservado, ahorrado_en_metas, disponible
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        saldo.billetera_id,
        saldo.version,
        saldo.as_of,
        saldo.total,
        saldo.reservado,
        saldo.ahorrado_en_metas,
        saldo.disponible
      );
  }

  /**
   * Una billetera creada fuera del libro mayor (p. ej. por `demo:reset`) no tiene historial. Antes de su
   * primer cambio se guarda su estado actual como instantánea, para que los cierres de períodos
   * anteriores no se pierdan al operar en un período posterior.
   */
  private ensureBaselineSnapshotInTx(billeteraId: string): void {
    const existe = this.db
      .prepare("SELECT 1 AS hay FROM saldo_historial WHERE billetera_id = ? LIMIT 1")
      .get(billeteraId) as { hay: number } | undefined;
    if (existe) {
      return;
    }
    this.insertSnapshotInTx(this.hydrateSaldo(this.getWalletRowOrNotFound(billeteraId)));
  }

  /** Estado contable al cierre (`as_of < hasta`): último registro del historial o el estado actual. */
  private closingBalanceBefore(
    row: ReturnType<LedgerService["getWalletRowOrNotFound"]>,
    hastaIso: string
  ): { disponible: number; ahorrado_en_metas: number } {
    const snapshot = this.db
      .prepare(
        `SELECT as_of, disponible, ahorrado_en_metas FROM saldo_historial
         WHERE billetera_id = ? AND as_of < ?
         ORDER BY as_of DESC, version DESC
         LIMIT 1`
      )
      .get(row.billetera_id, hastaIso) as
      | { as_of: string; disponible: number; ahorrado_en_metas: number }
      | undefined;
    const candidates = [
      ...(snapshot ? [snapshot] : []),
      ...(Date.parse(row.as_of) < Date.parse(hastaIso)
        ? [{ as_of: row.as_of, disponible: row.disponible, ahorrado_en_metas: row.ahorrado_en_metas }]
        : []),
    ].sort((a, b) => Date.parse(b.as_of) - Date.parse(a.as_of));
    const latest = candidates[0];
    return latest
      ? { disponible: latest.disponible, ahorrado_en_metas: latest.ahorrado_en_metas }
      : { disponible: 0, ahorrado_en_metas: 0 };
  }

  private familyTimeZone(familiaId: string): string {
    const row = this.db
      .prepare("SELECT zona_horaria FROM familias WHERE familia_id = ?")
      .get(familiaId) as { zona_horaria: string };
    return row.zona_horaria;
  }

  public crearBilleteraParaHijo(
    actor: ActorSession,
    input: CreateWalletInput
  ): { saldo: Saldo; politica: Politica } {
    assertIsTitular(actor, "crear una billetera para un perfil Kids");

    return withImmediateTransaction(this.db, () => {
      const childRow = this.db
        .prepare(
          `SELECT usuario_id, familia_id, rol, plantilla_edad
           FROM usuarios
           WHERE usuario_id = ?`
        )
        .get(input.hijo_usuario_id) as
        | {
            usuario_id: string;
            familia_id: string;
            rol: string;
            plantilla_edad: PlantillaEdad | null;
          }
        | undefined;

      if (!childRow || childRow.rol !== "hijo") {
        throw new DomainError({
          codigo: "billetera_no_encontrada",
          httpStatus: 404,
          mensaje: "El perfil Kids indicado no existe.",
        });
      }

      assertSameFamilyOrNotFound(actor, childRow.familia_id, input.billetera_id);

      // Guarda obligatoria BK-20 / BK-24 / BK-9: rechazar creación de billetera sin TyC activo de la versión vigente
      this.families.assertActiveTycForChild(actor.familia_id, input.hijo_usuario_id);

      const familyRow = this.db
        .prepare(
          `SELECT zona_horaria, moneda, exponente
           FROM familias
           WHERE familia_id = ?`
        )
        .get(actor.familia_id) as { zona_horaria: string; moneda: string; exponente: number };

      const plantillaEdad = input.plantilla_edad ?? childRow.plantilla_edad ?? "10_13";
      const politica = buildTemplatePolicy({
        billetera_id: input.billetera_id,
        familia_id: actor.familia_id,
        plantilla_edad: plantillaEdad,
        zona_horaria: familyRow.zona_horaria,
        moneda: familyRow.moneda,
        exponente: familyRow.exponente,
        version: 1,
        vigente_desde: input.creada_en,
        editada_por: { tipo: "padre", id: actor.usuario_id },
        meta_ahorro_default_id: input.meta_inicial?.meta_id,
      });
      const porcentajeInicial = input.meta_inicial?.porcentaje_mesada;
      if (porcentajeInicial !== undefined) {
        if (!Number.isSafeInteger(porcentajeInicial) || porcentajeInicial < 0 || porcentajeInicial > 100) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El porcentaje de ahorro de la meta inicial debe ser un entero entre 0 y 100.",
          });
        }
        // Una sola fuente: la regla ahorro_automatico de la plantilla sigue a meta_inicial.porcentaje_mesada.
        // El esquema exige porcentaje 1..100, así que 0 se expresa con la regla inactiva.
        politica.reglas = politica.reglas.map((regla) =>
          regla.tipo !== "ahorro_automatico"
            ? regla
            : porcentajeInicial === 0
              ? { ...regla, activa: false }
              : { ...regla, activa: true, porcentaje: porcentajeInicial }
        );
      }
      this.contracts.assertValid("politica", politica);

      const limiteDe = (tipo: "limite_diario" | "limite_semanal" | "limite_mensual") => {
        const regla = politica.reglas.find((r) => r.activa && r.tipo === tipo);
        return regla && "max" in regla ? regla.max.unidades_menores : null;
      };

      const totalInicial = input.saldo_inicial_unidades_menores ?? 0;
      const ahorradoInicial = input.meta_inicial?.acumulado_inicial_unidades_menores ?? 0;
      const disponibleInicial = totalInicial - ahorradoInicial;

      const saldo: Saldo = {
        schema_version: "1.1.0",
        billetera_id: input.billetera_id,
        familia_id: actor.familia_id,
        estado_billetera: "activa",
        moneda: familyRow.moneda,
        exponente: familyRow.exponente,
        total: totalInicial,
        reservado: 0,
        ahorrado_en_metas: ahorradoInicial,
        disponible: disponibleInicial,
        reservas_activas: [],
        periodos: buildCurrentPeriods(input.creada_en, familyRow.zona_horaria, {
          dia: limiteDe("limite_diario"),
          semana: limiteDe("limite_semanal"),
          mes: limiteDe("limite_mensual"),
        }),
        version: 1,
        as_of: input.creada_en,
        fuente: "ledger",
        conciliado_con_proveedor_en: input.creada_en,
      };

      assertBalanceInvariants(saldo);
      this.contracts.assertValid("saldo", saldo);

      this.db
        .prepare(
          `INSERT INTO billeteras (
            billetera_id, familia_id, hijo_usuario_id, estado_billetera, moneda, exponente,
            total, reservado, ahorrado_en_metas, disponible, reservas_activas_json, periodos_json,
            version, as_of, fuente, conciliado_con_proveedor_en
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          saldo.billetera_id,
          saldo.familia_id,
          input.hijo_usuario_id,
          saldo.estado_billetera,
          saldo.moneda,
          saldo.exponente,
          saldo.total,
          saldo.reservado,
          saldo.ahorrado_en_metas,
          saldo.disponible,
          JSON.stringify(saldo.reservas_activas),
          JSON.stringify(saldo.periodos),
          saldo.version,
          saldo.as_of,
          saldo.fuente,
          saldo.conciliado_con_proveedor_en
        );
      this.insertSnapshotInTx(saldo);

      if (input.meta_inicial) {
        this.db
          .prepare(
            `INSERT INTO metas_ahorro (
              meta_id, billetera_id, familia_id, nombre, objetivo, acumulado, porcentaje_mesada, activa, creada_en
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .run(
            input.meta_inicial.meta_id,
            saldo.billetera_id,
            saldo.familia_id,
            input.meta_inicial.nombre,
            input.meta_inicial.objetivo_unidades_menores,
            ahorradoInicial,
            input.meta_inicial.porcentaje_mesada ?? 20,
            input.creada_en
          );
      }

      this.db
        .prepare(
          `INSERT INTO politicas (
            billetera_id, familia_id, version, plantilla_edad, zona_horaria, moneda, exponente,
            vigente_desde, editada_por_tipo, editada_por_id, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          politica.billetera_id,
          politica.familia_id,
          politica.version,
          politica.plantilla_edad,
          politica.zona_horaria,
          politica.moneda,
          politica.exponente,
          politica.vigente_desde,
          politica.editada_por.tipo,
          politica.editada_por.id,
          JSON.stringify(politica)
        );

      this.audit.appendInTx({
        evento_id: input.evento_auditoria_id,
        ts: input.creada_en,
        familia_id: saldo.familia_id,
        billetera_id: saldo.billetera_id,
        propuesta_id: null,
        correlacion_id: input.correlacion_id,
        actor: { tipo: "padre", id: actor.usuario_id },
        accion: "regla_modificada",
        de_estado: null,
        a_estado: null,
        motivos: ["cumple_reglas"],
        payload: {
          alta_billetera: true,
          plantilla_edad: politica.plantilla_edad,
          version_reglas: politica.version,
          saldo_version: saldo.version,
        },
        explicacion: null,
      });

      return { saldo, politica };
    });
  }

  private getWalletRowOrNotFound(billeteraId: string): {
    billetera_id: string;
    familia_id: string;
    hijo_usuario_id: string;
    estado_billetera: "activa" | "congelada";
    moneda: string;
    exponente: number;
    total: number;
    reservado: number;
    ahorrado_en_metas: number;
    disponible: number;
    reservas_activas_json: string;
    periodos_json: string;
    version: number;
    as_of: string;
    fuente: "ledger" | "proveedor";
    conciliado_con_proveedor_en: string | null;
  } {
    const row = this.db
      .prepare("SELECT * FROM billeteras WHERE billetera_id = ?")
      .get(billeteraId) as
      | {
          billetera_id: string;
          familia_id: string;
          hijo_usuario_id: string;
          estado_billetera: "activa" | "congelada";
          moneda: string;
          exponente: number;
          total: number;
          reservado: number;
          ahorrado_en_metas: number;
          disponible: number;
          reservas_activas_json: string;
          periodos_json: string;
          version: number;
          as_of: string;
          fuente: "ledger" | "proveedor";
          conciliado_con_proveedor_en: string | null;
        }
      | undefined;

    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "La billetera solicitada no existe.",
      });
    }
    return row;
  }

  private hydrateSaldo(row: ReturnType<LedgerService["getWalletRowOrNotFound"]>): Saldo {
    const saldo: Saldo = {
      schema_version: "1.1.0",
      billetera_id: row.billetera_id,
      familia_id: row.familia_id,
      estado_billetera: row.estado_billetera,
      moneda: row.moneda,
      exponente: row.exponente,
      total: row.total,
      reservado: row.reservado,
      ahorrado_en_metas: row.ahorrado_en_metas,
      disponible: row.disponible,
      reservas_activas: JSON.parse(row.reservas_activas_json) as ReservaActiva[],
      periodos: JSON.parse(row.periodos_json) as PeriodoSaldo[],
      version: row.version,
      as_of: row.as_of,
      fuente: row.fuente,
      conciliado_con_proveedor_en: row.conciliado_con_proveedor_en,
    };
    assertBalanceInvariants(saldo);
    this.contracts.assertValid("saldo", saldo);
    return saldo;
  }

  /**
   * Con `nowIso`, los períodos vencidos se devuelven ya rotados (gastado del período actual), para que el
   * motor de reglas no reciba acumulados de un día, semana o mes anterior. No modifica la base.
   */
  public obtenerSaldo(actor: ActorSession, billeteraId: string, nowIso?: string): Saldo {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanReadWalletAndMovements(actor, row.familia_id, row.hijo_usuario_id, billeteraId);
    const saldo = this.hydrateSaldo(row);
    if (!nowIso) {
      return saldo;
    }
    return { ...saldo, periodos: rotatePeriods(saldo.periodos, nowIso, sumActiveReservations(saldo)) };
  }

  public listarMovimientos(actor: ActorSession, billeteraId: string): WalletMovementItem[] {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanReadWalletAndMovements(actor, row.familia_id, row.hijo_usuario_id, billeteraId);

    const movimientos = this.db
      .prepare(
        `SELECT movimiento_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
         FROM movimientos_historial
         WHERE billetera_id = ?
         ORDER BY ts ASC`
      )
      .all(billeteraId) as unknown as WalletMovementItem[];
    return movimientos;
  }

  public descargarExtractoMensual(
    actor: ActorSession,
    billeteraId: string,
    periodoMes: string
  ): MonthlyStatementView {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanDownloadMonthlyStatement(actor, row.familia_id, billeteraId);

    const match = /^(\d{4})-(\d{2})$/.exec(periodoMes);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: "El período del extracto debe tener el formato AAAA-MM.",
      });
    }
    const { desde, hasta } = localCalendarBounds(
      Number(match[1]),
      Number(match[2]),
      this.familyTimeZone(row.familia_id)
    );

    const movimientos = this.db
      .prepare(
        `SELECT movimiento_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
         FROM movimientos_historial
         WHERE billetera_id = ? AND ts >= ? AND ts < ?
         ORDER BY ts ASC`
      )
      .all(billeteraId, desde, hasta) as unknown as WalletMovementItem[];

    const cierre = this.closingBalanceBefore(row, hasta);
    return {
      billetera_id: row.billetera_id,
      familia_id: row.familia_id,
      periodo_mes: periodoMes,
      moneda: row.moneda,
      exponente: row.exponente,
      disponible_cierre: cierre.disponible,
      ahorrado_en_metas_cierre: cierre.ahorrado_en_metas,
      movimientos,
    };
  }

  public descargarReporteAnualFiscal(
    actor: ActorSession,
    billeteraId: string,
    anioFiscal: number
  ): AnnualTaxReportView {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanDownloadAnnualTaxReport(actor, row.familia_id, billeteraId);

    const { desde, hasta } = localCalendarBounds(anioFiscal, null, this.familyTimeZone(row.familia_id));
    const movimientos = this.db
      .prepare(
        `SELECT movimiento_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
         FROM movimientos_historial
         WHERE billetera_id = ? AND ts >= ? AND ts < ?
         ORDER BY ts ASC`
      )
      .all(billeteraId, desde, hasta) as unknown as WalletMovementItem[];

    const totalMesadas = movimientos
      .filter((m) => m.tipo === "mesada")
      .reduce((acc, m) => acc + m.unidades_menores, 0);
    const totalCompras = movimientos
      .filter((m) => m.tipo === "compra" || m.tipo === "transferencia_p2p")
      .reduce((acc, m) => acc + m.unidades_menores, 0);
    const totalAhorrado = movimientos
      .filter((m) => m.tipo === "ahorro_meta")
      .reduce((acc, m) => acc + m.unidades_menores, 0);

    return {
      billetera_id: row.billetera_id,
      familia_id: row.familia_id,
      anio_fiscal: anioFiscal,
      titular_responsable_id: actor.usuario_id,
      moneda: row.moneda,
      exponente: row.exponente,
      total_mesadas_unidades_menores: totalMesadas,
      total_compras_unidades_menores: totalCompras,
      total_ahorrado_metas_unidades_menores: totalAhorrado,
      saldo_cierre_unidades_menores: this.closingBalanceBefore(row, hasta).disponible,
      cantidad_movimientos: movimientos.length,
    };
  }

  private persistSaldoWithCasInTx(
    expectedVersion: number,
    updated: Saldo
  ): Saldo {
    assertBalanceInvariants(updated);
    this.contracts.assertValid("saldo", updated);
    this.ensureBaselineSnapshotInTx(updated.billetera_id);

    const res = this.db
      .prepare(
        `UPDATE billeteras
         SET estado_billetera = ?,
             total = ?,
             reservado = ?,
             ahorrado_en_metas = ?,
             disponible = ?,
             reservas_activas_json = ?,
             periodos_json = ?,
             version = ?,
             as_of = ?,
             conciliado_con_proveedor_en = ?
         WHERE billetera_id = ? AND version = ?`
      )
      .run(
        updated.estado_billetera,
        updated.total,
        updated.reservado,
        updated.ahorrado_en_metas,
        updated.disponible,
        JSON.stringify(updated.reservas_activas),
        JSON.stringify(updated.periodos),
        updated.version,
        updated.as_of,
        updated.conciliado_con_proveedor_en,
        updated.billetera_id,
        expectedVersion
      );

    if (res.changes !== 1) {
      throw new DomainError({
        codigo: "saldo_cambiado",
        httpStatus: 409,
        mensaje: `Concurrencia optimista: saldo.version cambió respecto del valor esperado (${expectedVersion}).`,
        reintentable: true,
      });
    }

    this.insertSnapshotInTx(updated);
    return updated;
  }

  public reservarFondos(params: {
    billetera_id: string;
    propuesta_id: string;
    unidades_menores: number;
    saldo_version_esperada: number;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    // Una sola reserva por propuesta: el reintento devuelve el resultado original aunque la versión
    // esperada ya no sea la actual; otro importe para la misma propuesta es un conflicto.
    return withIdempotencyErrors(() =>
      executeIdempotent(
        this.db,
        {
          scope: "ledger.reserva",
          idempotencyKey: `${params.billetera_id}:${params.propuesta_id}`,
          requestPayload: {
            billetera_id: params.billetera_id,
            propuesta_id: params.propuesta_id,
            unidades_menores: params.unidades_menores,
          },
          nowIso: params.now_iso,
        },
        () => this.reservarFondosInTx(params)
      ).result
    );
  }

  private reservarFondosInTx(params: {
    billetera_id: string;
    propuesta_id: string;
    unidades_menores: number;
    saldo_version_esperada: number;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    if (!Number.isInteger(params.unidades_menores) || params.unidades_menores <= 0) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: "El importe a reservar debe ser un entero positivo.",
      });
    }
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.reservas_activas.some((r) => r.propuesta_id === params.propuesta_id)) {
        throw new DomainError({
          codigo: "idempotency_key_reuse",
          httpStatus: 422,
          mensaje: `Ya existe una reserva activa para propuesta_id='${params.propuesta_id}'.`,
        });
      }

      if (current.version !== params.saldo_version_esperada) {
        throw new DomainError({
          codigo: "saldo_cambiado",
          httpStatus: 409,
          mensaje: `saldo.version actual (${current.version}) difiere de saldo_version_esperada (${params.saldo_version_esperada}).`,
          reintentable: true,
        });
      }

      if (current.estado_billetera === "congelada") {
        throw new DomainError({
          codigo: "billetera_congelada",
          httpStatus: 409,
          mensaje: "No se pueden reservar fondos en una billetera congelada.",
        });
      }

      if (params.unidades_menores > current.disponible) {
        throw new DomainError({
          codigo: "saldo_insuficiente",
          httpStatus: 409,
          mensaje: `Saldo disponible (${current.disponible}) insuficiente para reservar ${params.unidades_menores}.`,
        });
      }

      const nuevasReservas: ReservaActiva[] = [
        ...current.reservas_activas,
        {
          propuesta_id: params.propuesta_id,
          unidades_menores: params.unidades_menores,
          creada_en: params.now_iso,
          estado_ejecucion: "reservada",
        },
      ];

      const nuevoReservado = current.reservado + params.unidades_menores;
      const nuevoDisponible = current.total - nuevoReservado - current.ahorrado_en_metas;
      const nuevosPeriodos = rotatePeriods(
        current.periodos,
        params.now_iso,
        sumActiveReservations(current)
      ).map((p) => ({
        ...p,
        reservado: p.reservado + params.unidades_menores,
      }));

      const updated: Saldo = {
        ...current,
        reservado: nuevoReservado,
        disponible: nuevoDisponible,
        reservas_activas: nuevasReservas,
        periodos: nuevosPeriodos,
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id,
        correlacion_id: params.correlacion_id,
        actor: params.actor_auditoria ?? { tipo: "sistema", id: "orquestador" },
        accion: params.accion_auditoria ?? "reserva_creada",
        de_estado: params.de_estado === undefined ? "aprobada" : params.de_estado,
        a_estado: params.a_estado === undefined ? "reservada" : params.a_estado,
        motivos: params.motivos ?? [],
        payload: {
          ...(params.payload_extra ?? {}),
          unidades_menores: params.unidades_menores,
          saldo_version_antes: current.version,
          saldo_version_despues: updated.version,
        },
        explicacion: null,
      });

      return updated;
    });
  }

  public actualizarEstadoReservaActivaInTx(params: {
    billetera_id: string;
    propuesta_id: string;
    estado_ejecucion: ReservaActiva["estado_ejecucion"];
    now_iso: string;
  }): Saldo {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      const current = this.hydrateSaldo(row);
      const idx = current.reservas_activas.findIndex((r) => r.propuesta_id === params.propuesta_id);
      if (idx < 0) {
        throw new DomainError({
          codigo: "saldo_cambiado",
          httpStatus: 409,
          mensaje: `No existe reserva activa para propuesta_id='${params.propuesta_id}'.`,
        });
      }
      const nuevasReservas = current.reservas_activas.map((r, i) =>
        i === idx ? { ...r, estado_ejecucion: params.estado_ejecucion } : r
      );
      const updated: Saldo = {
        ...current,
        reservas_activas: nuevasReservas,
        version: current.version + 1,
        as_of: params.now_iso,
      };
      this.persistSaldoWithCasInTx(current.version, updated);
      return updated;
    });
  }

  public confirmarReservaComoDebito(params: {
    billetera_id: string;
    propuesta_id: string;
    movimiento_id: string;
    tipo_movimiento: "compra" | "transferencia_p2p";
    etiqueta: string;
    referencia_proveedor: string;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    comision?: Monto | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    return withIdempotencyErrors(() =>
      executeIdempotent(
        this.db,
        {
          scope: "ledger.confirmar_reserva",
          idempotencyKey: `${params.billetera_id}:${params.propuesta_id}`,
          requestPayload: {
            billetera_id: params.billetera_id,
            propuesta_id: params.propuesta_id,
            tipo_movimiento: params.tipo_movimiento,
            referencia_proveedor: params.referencia_proveedor,
          },
          nowIso: params.now_iso,
        },
        () => this.confirmarReservaInTx(params)
      ).result
    );
  }

  private confirmarReservaInTx(params: {
    billetera_id: string;
    propuesta_id: string;
    movimiento_id: string;
    tipo_movimiento: "compra" | "transferencia_p2p";
    etiqueta: string;
    referencia_proveedor: string;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    comision?: Monto | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      const current = this.hydrateSaldo(row);

      const reserva = current.reservas_activas.find((r) => r.propuesta_id === params.propuesta_id);
      if (!reserva) {
        throw new DomainError({
          codigo: "saldo_cambiado",
          httpStatus: 409,
          mensaje: `No existe reserva activa para propuesta_id='${params.propuesta_id}'.`,
        });
      }

      const nuevasReservas = current.reservas_activas.filter(
        (r) => r.propuesta_id !== params.propuesta_id
      );
      const nuevoTotal = current.total - reserva.unidades_menores;
      const nuevoReservado = current.reservado - reserva.unidades_menores;
      const nuevoDisponible = nuevoTotal - nuevoReservado - current.ahorrado_en_metas;

      const nuevosPeriodos = rotatePeriods(
        current.periodos,
        params.now_iso,
        sumActiveReservations(current)
      ).map((p) => ({
        ...p,
        gastado: p.gastado + reserva.unidades_menores,
        reservado: Math.max(0, p.reservado - reserva.unidades_menores),
      }));

      const updated: Saldo = {
        ...current,
        total: nuevoTotal,
        reservado: nuevoReservado,
        disponible: nuevoDisponible,
        reservas_activas: nuevasReservas,
        periodos: nuevosPeriodos,
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.db
        .prepare(
          `INSERT INTO movimientos_historial (
            movimiento_id, familia_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.movimiento_id,
          current.familia_id,
          current.billetera_id,
          params.tipo_movimiento,
          params.etiqueta,
          reserva.unidades_menores,
          current.moneda,
          current.exponente,
          params.now_iso
        );

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id,
        correlacion_id: params.correlacion_id,
        actor: params.actor_auditoria ?? { tipo: "proveedor", id: "belo_simulador" },
        accion: params.accion_auditoria ?? "ejecucion_confirmada",
        de_estado: params.de_estado === undefined ? "ejecutando" : params.de_estado,
        a_estado: params.a_estado === undefined ? "ejecutada" : params.a_estado,
        motivos: params.motivos ?? [],
        comision:
          params.comision === undefined
            ? { unidades_menores: 0, exponente: current.exponente, moneda: current.moneda }
            : params.comision,
        payload: {
          ...(params.payload_extra ?? {}),
          referencia_proveedor: params.referencia_proveedor,
          saldo_version_despues: updated.version,
        },
        explicacion: null,
      });

      return updated;
    });
  }

  public liberarReserva(params: {
    billetera_id: string;
    propuesta_id: string;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    return withIdempotencyErrors(() =>
      executeIdempotent(
        this.db,
        {
          scope: "ledger.liberar_reserva",
          idempotencyKey: `${params.billetera_id}:${params.propuesta_id}`,
          requestPayload: { billetera_id: params.billetera_id, propuesta_id: params.propuesta_id },
          nowIso: params.now_iso,
        },
        () => this.liberarReservaInTx(params)
      ).result
    );
  }

  private liberarReservaInTx(params: {
    billetera_id: string;
    propuesta_id: string;
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
    de_estado?: EstadoPropuesta | null;
    a_estado?: EstadoPropuesta | null;
    accion_auditoria?: AccionAuditoria;
    actor_auditoria?: Actor;
    motivos?: CodigoMotivo[];
    payload_extra?: Record<string, unknown>;
  }): Saldo {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      const current = this.hydrateSaldo(row);

      const reserva = current.reservas_activas.find((r) => r.propuesta_id === params.propuesta_id);
      if (!reserva) {
        // Sin reserva no hay nada que liberar: se rechaza sin guardar la clave, para que una liberación
        // que llega antes que la reserva no quede cacheada como éxito y bloquee la liberación real.
        throw new DomainError({
          codigo: "saldo_cambiado",
          httpStatus: 409,
          mensaje: `No existe reserva activa para propuesta_id='${params.propuesta_id}'.`,
          reintentable: true,
        });
      }

      const nuevasReservas = current.reservas_activas.filter(
        (r) => r.propuesta_id !== params.propuesta_id
      );
      const nuevoReservado = current.reservado - reserva.unidades_menores;
      const nuevoDisponible = current.total - nuevoReservado - current.ahorrado_en_metas;
      const nuevosPeriodos = rotatePeriods(
        current.periodos,
        params.now_iso,
        sumActiveReservations(current)
      ).map((p) => ({
        ...p,
        reservado: Math.max(0, p.reservado - reserva.unidades_menores),
      }));

      const updated: Saldo = {
        ...current,
        reservado: nuevoReservado,
        disponible: nuevoDisponible,
        reservas_activas: nuevasReservas,
        periodos: nuevosPeriodos,
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id,
        correlacion_id: params.correlacion_id,
        actor: params.actor_auditoria ?? { tipo: "sistema", id: "orquestador" },
        accion: params.accion_auditoria ?? "reserva_liberada",
        de_estado: params.de_estado === undefined ? "ejecutando" : params.de_estado,
        a_estado: params.a_estado === undefined ? "fallida" : params.a_estado,
        motivos: params.motivos ?? [],
        payload: {
          ...(params.payload_extra ?? {}),
          unidades_menores: reserva.unidades_menores,
          saldo_version_despues: updated.version,
        },
        explicacion: null,
      });

      return updated;
    });
  }

  public congelarBilletera(
    actor: ActorSession,
    params: {
      billetera_id: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): Saldo {
    assertCanFreezeWallet(actor);
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      assertSameFamilyOrNotFound(actor, row.familia_id, params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.estado_billetera === "congelada") {
        return current;
      }

      const updated: Saldo = {
        ...current,
        estado_billetera: "congelada",
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: null,
        correlacion_id: params.correlacion_id,
        actor: { tipo: actor.rol === "cotutor" ? "cotutor" : "padre", id: actor.usuario_id },
        accion: "billetera_congelada",
        de_estado: null,
        a_estado: null,
        motivos: ["billetera_congelada"],
        payload: { saldo_version_despues: updated.version },
        explicacion: null,
      });

      return updated;
    });
  }

  public congelarBilleteraPorSistema(params: {
    billetera_id: string;
    propuesta_id?: string | null;
    actor: Actor;
    motivos?: CodigoMotivo[];
    evento_auditoria_id: string;
    correlacion_id: string;
    now_iso: string;
  }): Saldo {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.estado_billetera === "congelada") {
        return current;
      }

      const updated: Saldo = {
        ...current,
        estado_billetera: "congelada",
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id ?? null,
        correlacion_id: params.correlacion_id,
        actor: params.actor,
        accion: "billetera_congelada",
        de_estado: null,
        a_estado: null,
        motivos: params.motivos ?? ["riesgo_alto", "billetera_congelada"],
        payload: { saldo_version_despues: updated.version },
        explicacion: null,
      });

      return updated;
    });
  }

  public descongelarBilletera(
    actor: ActorSession,
    params: {
      billetera_id: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): Saldo {
    assertCanUnfreezeWallet(actor);
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      assertSameFamilyOrNotFound(actor, row.familia_id, params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.estado_billetera === "activa") {
        return current;
      }

      const updated: Saldo = {
        ...current,
        estado_billetera: "activa",
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: null,
        correlacion_id: params.correlacion_id,
        actor: { tipo: "padre", id: actor.usuario_id },
        accion: "billetera_descongelada",
        de_estado: null,
        a_estado: null,
        motivos: ["cumple_reglas"],
        payload: { saldo_version_despues: updated.version },
        explicacion: null,
      });

      return updated;
    });
  }

  private buildGoalProgressView(row: {
    meta_id: string;
    billetera_id: string;
    nombre: string;
    objetivo: number;
    acumulado: number;
    porcentaje_mesada: number;
    activa: number;
  }): GoalProgressView {
    const faltante = Math.max(0, row.objetivo - row.acumulado);
    const porcentajeProgreso =
      row.objetivo > 0 ? Math.min(100, Math.floor((row.acumulado * 100) / row.objetivo)) : 100;
    return {
      meta_id: row.meta_id,
      billetera_id: row.billetera_id,
      nombre: row.nombre,
      objetivo_unidades_menores: row.objetivo,
      acumulado_unidades_menores: row.acumulado,
      faltante_unidades_menores: faltante,
      porcentaje_progreso: porcentajeProgreso,
      porcentaje_mesada: row.porcentaje_mesada,
      activa: row.activa === 1,
    };
  }

  public obtenerProgresoMetas(
    actor: ActorSession,
    billeteraId: string
  ): {
    billetera_id: string;
    moneda: string;
    exponente: number;
    total_unidades_menores: number;
    disponible_unidades_menores: number;
    reservado_unidades_menores: number;
    ahorrado_en_metas_unidades_menores: number;
    metas: GoalProgressView[];
  } {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanReadWalletAndMovements(actor, row.familia_id, row.hijo_usuario_id, billeteraId);
    const saldo = this.hydrateSaldo(row);

    const metasRows = this.db
      .prepare(
        `SELECT meta_id, billetera_id, nombre, objetivo, acumulado, porcentaje_mesada, activa
         FROM metas_ahorro
         WHERE billetera_id = ?
         ORDER BY creada_en ASC, meta_id ASC`
      )
      .all(billeteraId) as Array<{
      meta_id: string;
      billetera_id: string;
      nombre: string;
      objetivo: number;
      acumulado: number;
      porcentaje_mesada: number;
      activa: number;
    }>;

    return {
      billetera_id: saldo.billetera_id,
      moneda: saldo.moneda,
      exponente: saldo.exponente,
      total_unidades_menores: saldo.total,
      disponible_unidades_menores: saldo.disponible,
      reservado_unidades_menores: saldo.reservado,
      ahorrado_en_metas_unidades_menores: saldo.ahorrado_en_metas,
      metas: metasRows.map((m) => this.buildGoalProgressView(m)),
    };
  }

  /**
   * Configura el porcentaje de ahorro automático de la mesada vinculado a una meta (BK-12).
   * - Acepta un entero entre 0 y 100.
   * - Cuando es 0, guarda porcentaje_mesada = 0 en metas_ahorro y desactiva (`activa: false`) la regla
   *   `ahorro_automatico` en la política para cumplir `minimum: 1` de `contracts/v1/politica.schema.json`.
   * - Cuando es 1..100, activa o inserta la regla `ahorro_automatico` apuntando a `meta_id`.
   * - Limitación: la política tiene una sola regla `ahorro_automatico` por billetera. Si está activa para
   *   otra meta, responde 422 en lugar de reapuntarla; primero hay que poner 0 % en esa meta.
   */
  public configurarAhorroMeta(
    actor: ActorSession,
    params: {
      billetera_id: string;
      meta_id: string;
      porcentaje_mesada: number;
      evento_auditoria_id: string;
      correlacion_id: string;
      actualizada_en: string;
    }
  ): { meta: GoalProgressView; politica: Politica } {
    assertCanEditPolicy(actor);
    if (
      !Number.isSafeInteger(params.porcentaje_mesada) ||
      params.porcentaje_mesada < 0 ||
      params.porcentaje_mesada > 100
    ) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: "El porcentaje de ahorro para la meta debe ser un entero entre 0 y 100.",
      });
    }

    return withImmediateTransaction(this.db, () => {
      const walletRow = this.getWalletRowOrNotFound(params.billetera_id);
      assertSameFamilyOrNotFound(actor, walletRow.familia_id, params.billetera_id);

      const metaRow = this.db
        .prepare(
          `SELECT meta_id, billetera_id, nombre, objetivo, acumulado, porcentaje_mesada, activa
           FROM metas_ahorro
           WHERE billetera_id = ? AND meta_id = ?`
        )
        .get(params.billetera_id, params.meta_id) as
        | {
            meta_id: string;
            billetera_id: string;
            nombre: string;
            objetivo: number;
            acumulado: number;
            porcentaje_mesada: number;
            activa: number;
          }
        | undefined;

      if (!metaRow || metaRow.activa !== 1) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: `La meta '${params.meta_id}' no existe o no está activa en la billetera.`,
        });
      }

      const politicaActual = this.families.obtenerPoliticaVigente(actor, params.billetera_id);

      // La política admite una sola regla ahorro_automatico por billetera: mientras esté activa para otra
      // meta, no se reapunta ni se desactiva en silencio desde esta meta.
      const reglaActivaOtraMeta = politicaActual.reglas.find(
        (regla) =>
          regla.tipo === "ahorro_automatico" && regla.activa && regla.meta_id !== params.meta_id
      );
      if (reglaActivaOtraMeta && reglaActivaOtraMeta.tipo === "ahorro_automatico") {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: `El ahorro automático de la mesada ya está asignado a la meta '${reglaActivaOtraMeta.meta_id}'. Configurá 0 % en esa meta antes de asignarlo a '${params.meta_id}'.`,
        });
      }

      this.db
        .prepare(
          `UPDATE metas_ahorro
           SET porcentaje_mesada = ?
           WHERE billetera_id = ? AND meta_id = ?`
        )
        .run(params.porcentaje_mesada, params.billetera_id, params.meta_id);

      let foundAhorroRule = false;
      const nuevasReglas: ReglaPolitica[] = politicaActual.reglas.map((regla) => {
        if (regla.tipo !== "ahorro_automatico") {
          return regla;
        }
        foundAhorroRule = true;
        if (params.porcentaje_mesada === 0) {
          return {
            ...regla,
            activa: false,
            meta_id: params.meta_id,
            porcentaje: regla.porcentaje >= 1 ? regla.porcentaje : 1,
          };
        }
        return {
          ...regla,
          activa: true,
          meta_id: params.meta_id,
          porcentaje: params.porcentaje_mesada,
        };
      });

      if (!foundAhorroRule && params.porcentaje_mesada > 0) {
        nuevasReglas.push({
          regla_id: `regla_ahorro_${params.meta_id}`,
          tipo: "ahorro_automatico",
          activa: true,
          porcentaje: params.porcentaje_mesada,
          meta_id: params.meta_id,
        });
      }

      const nuevaPolitica = this.families.actualizarPolitica(actor, {
        billetera_id: params.billetera_id,
        reglas: nuevasReglas,
        evento_auditoria_id: params.evento_auditoria_id,
        correlacion_id: params.correlacion_id,
        actualizada_en: params.actualizada_en,
      });

      return {
        meta: this.buildGoalProgressView({
          ...metaRow,
          porcentaje_mesada: params.porcentaje_mesada,
        }),
        politica: nuevaPolitica,
      };
    });
  }

  /**
   * Transfiere saldo disponible hacia el saldo ahorrado en una meta activa (BK-12: `ahorro_meta`).
   * Mantiene `total` constante (`disponible` baja y `ahorrado_en_metas` sube en la misma cantidad),
   * registra el movimiento en el historial y es idempotente por `clave_idempotencia`.
   */
  public separarAhorroDisponibleAMeta(
    actor: ActorSession,
    params: {
      billetera_id: string;
      meta_id: string;
      clave_idempotencia: string;
      propuesta_id?: string | null;
      unidades_menores: number;
      movimiento_ahorro_id: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): {
    saldo: Saldo;
    meta: GoalProgressView;
    movimiento: WalletMovementItem;
    replayed: boolean;
  } {
    assertImporteOperacionValido(params.unidades_menores, "El importe a separar para la meta debe ser válido");
    assertClaveIdempotenciaValida(params.clave_idempotencia, "Separar ahorro para una meta");

    const walletRow = this.getWalletRowOrNotFound(params.billetera_id);
    assertCanMoveSavings(
      actor,
      walletRow.familia_id,
      walletRow.hijo_usuario_id,
      params.billetera_id
    );

    const outcome = withIdempotencyErrors(() =>
      executeIdempotent(
        this.db,
        {
          scope: "ledger.ahorro_meta",
          idempotencyKey: `${params.billetera_id}:${params.clave_idempotencia}`,
          requestPayload: {
            billetera_id: params.billetera_id,
            meta_id: params.meta_id,
            unidades_menores: params.unidades_menores,
          },
          nowIso: params.now_iso,
        },
        () => this.separarAhorroDisponibleAMetaInTx(actor, params)
      )
    );

    return {
      ...outcome.result,
      replayed: outcome.deduplicated,
    };
  }

  private separarAhorroDisponibleAMetaInTx(
    actor: ActorSession,
    params: {
      billetera_id: string;
      meta_id: string;
      clave_idempotencia: string;
      propuesta_id?: string | null;
      unidades_menores: number;
      movimiento_ahorro_id: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): {
    saldo: Saldo;
    meta: GoalProgressView;
    movimiento: WalletMovementItem;
  } {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      assertCanMoveSavings(actor, row.familia_id, row.hijo_usuario_id, params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.estado_billetera === "congelada") {
        throw new DomainError({
          codigo: "billetera_congelada",
          httpStatus: 409,
          mensaje: "No se puede transferir ahorro a una meta en una billetera congelada.",
        });
      }

      if (params.unidades_menores > current.disponible) {
        throw new DomainError({
          codigo: "saldo_insuficiente",
          httpStatus: 409,
          mensaje: `Saldo disponible (${current.disponible}) insuficiente para separar ${params.unidades_menores} a la meta.`,
        });
      }

      const metaRow = this.db
        .prepare(
          `SELECT meta_id, billetera_id, nombre, objetivo, acumulado, porcentaje_mesada, activa
           FROM metas_ahorro
           WHERE billetera_id = ? AND meta_id = ?`
        )
        .get(params.billetera_id, params.meta_id) as
        | {
            meta_id: string;
            billetera_id: string;
            nombre: string;
            objetivo: number;
            acumulado: number;
            porcentaje_mesada: number;
            activa: number;
          }
        | undefined;

      if (!metaRow || metaRow.activa !== 1) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: `La meta '${params.meta_id}' no existe o no está activa en la billetera.`,
        });
      }

      const nuevoAcumuladoMeta = metaRow.acumulado + params.unidades_menores;
      this.db
        .prepare("UPDATE metas_ahorro SET acumulado = ? WHERE billetera_id = ? AND meta_id = ?")
        .run(nuevoAcumuladoMeta, params.billetera_id, params.meta_id);

      const nuevoAhorradoMetas = current.ahorrado_en_metas + params.unidades_menores;
      const nuevoDisponible = current.total - current.reservado - nuevoAhorradoMetas;

      const updated: Saldo = {
        ...current,
        ahorrado_en_metas: nuevoAhorradoMetas,
        disponible: nuevoDisponible,
        periodos: rotatePeriods(current.periodos, params.now_iso, sumActiveReservations(current)),
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      const movimiento: WalletMovementItem = {
        movimiento_id: params.movimiento_ahorro_id,
        billetera_id: current.billetera_id,
        tipo: "ahorro_meta",
        etiqueta: `Ahorro separado a meta ${metaRow.nombre}`,
        unidades_menores: params.unidades_menores,
        moneda: current.moneda,
        exponente: current.exponente,
        ts: params.now_iso,
      };

      this.db
        .prepare(
          `INSERT INTO movimientos_historial (
            movimiento_id, familia_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          movimiento.movimiento_id,
          current.familia_id,
          movimiento.billetera_id,
          movimiento.tipo,
          movimiento.etiqueta,
          movimiento.unidades_menores,
          movimiento.moneda,
          movimiento.exponente,
          movimiento.ts
        );

      const actorTipo: Actor["tipo"] =
        actor.rol === "hijo" ? "hijo" : actor.rol === "cotutor" ? "cotutor" : "padre";

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id ?? null,
        correlacion_id: params.correlacion_id,
        actor: { tipo: actorTipo, id: actor.usuario_id },
        accion: "ejecucion_confirmada",
        de_estado: "ejecutando",
        a_estado: "ejecutada",
        motivos: ["cumple_reglas"],
        payload: {
          tipo: "ahorro_meta",
          meta_id: params.meta_id,
          unidades_menores: params.unidades_menores,
          saldo_version_despues: updated.version,
        },
        explicacion: null,
      });

      return {
        saldo: updated,
        meta: this.buildGoalProgressView({
          ...metaRow,
          acumulado: nuevoAcumuladoMeta,
        }),
        movimiento,
      };
    });
  }

  /**
   * Evento sintético de mesada (BK-12): construye y valida la propuesta canónica
   * (`origen: "planificador"`, `tipo: "mesada"`), ejecuta la acreditación idempotente
   * y expone `replayed` junto con el progreso de la meta y los movimientos registrados.
   *
   * Recorte de BK-12: la propuesta se valida contra el contrato y viaja en el resultado guardado por
   * la clave de idempotencia, pero todavía no se persiste en `propuestas` ni pasa por el motor de reglas
   * (02-flujos, "Mesada y ahorro a meta"). Ver D20 en docs/arquitectura/05-decisiones-y-preguntas-abiertas.md.
   */
  public procesarEventoMesada(
    actor: ActorSession,
    params: {
      billetera_id: string;
      clave_idempotencia: string;
      propuesta_id: string;
      unidades_menores: number;
      movimiento_mesada_id: string;
      movimiento_ahorro_id?: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): AllowanceCreditResult & { propuesta: Propuesta; replayed: boolean } {
    const outcome = this.acreditarMesadaIdempotente(actor, params);
    return { ...outcome.result, replayed: outcome.deduplicated };
  }

  /**
   * Paso 2 de la demo (belo-kids.md §8 / BK-12): acredita una mesada y aplica automáticamente
   * la regla activa de ahorro_automatico (ej. 20% a la meta "bici"), escribiendo estado,
   * movimientos y auditoría en una sola transacción BEGIN IMMEDIATE.
   * Envoltorio de `procesarEventoMesada` que conserva la forma de respuesta de BK-9
   * (sin `propuesta` ni `replayed`): un reintento devuelve exactamente el resultado original.
   */
  public acreditarMesada(
    actor: ActorSession,
    params: {
      billetera_id: string;
      /** Clave estable de la mesada (p. ej. `mesada-{billetera}-{AAAA-MM-DD}`): el reintento no acredita dos veces. */
      clave_idempotencia: string;
      propuesta_id: string;
      unidades_menores: number;
      movimiento_mesada_id: string;
      movimiento_ahorro_id?: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): AllowanceCreditResult {
    const { propuesta: _propuesta, ...resultado } = this.acreditarMesadaIdempotente(actor, params).result;
    return resultado;
  }

  private acreditarMesadaIdempotente(
    actor: ActorSession,
    params: {
      billetera_id: string;
      clave_idempotencia: string;
      propuesta_id: string;
      unidades_menores: number;
      movimiento_mesada_id: string;
      movimiento_ahorro_id?: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): { result: AllowanceCreditResult & { propuesta: Propuesta }; deduplicated: boolean } {
    assertIsTitular(actor, "acreditar una mesada");
    assertImporteOperacionValido(params.unidades_menores, "El importe de la mesada debe ser válido");
    assertClaveIdempotenciaValida(params.clave_idempotencia, "Acreditar una mesada");
    // La pertenencia a la familia se comprueba antes de la deduplicación: un reintento nunca devuelve
    // el resultado guardado de una billetera ajena.
    const walletRow = this.getWalletRowOrNotFound(params.billetera_id);
    assertSameFamilyOrNotFound(actor, walletRow.familia_id, params.billetera_id);

    return withIdempotencyErrors(() =>
      executeIdempotent(
        this.db,
        {
          scope: "ledger.mesada",
          idempotencyKey: `${params.billetera_id}:${params.clave_idempotencia}`,
          requestPayload: {
            billetera_id: params.billetera_id,
            unidades_menores: params.unidades_menores,
          },
          nowIso: params.now_iso,
        },
        () => {
          // La propuesta se arma dentro del bloque idempotente y queda en el resultado guardado:
          // la repetición devuelve la misma propuesta_id y creada_en que registró la auditoría.
          const propuesta = this.contracts.assertValid("propuesta", {
            schema_version: "1.1.0",
            propuesta_id: params.propuesta_id,
            idempotency_key: params.clave_idempotencia,
            familia_id: walletRow.familia_id,
            billetera_id: params.billetera_id,
            origen: "planificador",
            tipo: "mesada",
            solicitada_por: { tipo: "sistema", id: "planificador" },
            monto: {
              unidades_menores: params.unidades_menores,
              exponente: walletRow.exponente,
              moneda: walletRow.moneda,
            },
            categoria: "otros",
            recurrente: false,
            creada_en: params.now_iso,
          } satisfies Propuesta);
          return { ...this.acreditarMesadaInTx(actor, params), propuesta };
        }
      )
    );
  }

  private acreditarMesadaInTx(
    actor: ActorSession,
    params: {
      billetera_id: string;
      clave_idempotencia: string;
      propuesta_id: string;
      unidades_menores: number;
      movimiento_mesada_id: string;
      movimiento_ahorro_id?: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      now_iso: string;
    }
  ): AllowanceCreditResult {
    return withImmediateTransaction(this.db, () => {
      const row = this.getWalletRowOrNotFound(params.billetera_id);
      assertSameFamilyOrNotFound(actor, row.familia_id, params.billetera_id);
      const current = this.hydrateSaldo(row);

      if (current.estado_billetera === "congelada") {
        throw new DomainError({
          codigo: "billetera_congelada",
          httpStatus: 409,
          mensaje: "No se puede acreditar mesada en una billetera congelada.",
        });
      }

      const politica = this.families.obtenerPoliticaVigente(actor, params.billetera_id);
      const reglaAhorro = politica.reglas.find(
        (r) => r.activa && r.tipo === "ahorro_automatico"
      );

      let separadoMeta = 0;
      let porcentajeAplicado = 0;
      let metaIdAplicada: string | null = null;
      let metaProgreso: GoalProgressView | null = null;

      if (reglaAhorro && reglaAhorro.tipo === "ahorro_automatico") {
        const metaRow = this.db
          .prepare(
            `SELECT meta_id, billetera_id, nombre, objetivo, acumulado, porcentaje_mesada, activa
             FROM metas_ahorro
             WHERE billetera_id = ? AND meta_id = ? AND activa = 1`
          )
          .get(params.billetera_id, reglaAhorro.meta_id) as
          | {
              meta_id: string;
              billetera_id: string;
              nombre: string;
              objetivo: number;
              acumulado: number;
              porcentaje_mesada: number;
              activa: number;
            }
          | undefined;

        if (metaRow) {
          const division = calcularDivisionAhorroMesada(
            params.unidades_menores,
            reglaAhorro.porcentaje
          );
          separadoMeta = division.separado_a_meta_unidades_menores;
          porcentajeAplicado = division.porcentaje_aplicado;
          metaIdAplicada = metaRow.meta_id;
          const nuevoAcumuladoMeta = metaRow.acumulado + separadoMeta;
          this.db
            .prepare("UPDATE metas_ahorro SET acumulado = ? WHERE billetera_id = ? AND meta_id = ?")
            .run(nuevoAcumuladoMeta, params.billetera_id, metaRow.meta_id);
          metaProgreso = this.buildGoalProgressView({
            ...metaRow,
            acumulado: nuevoAcumuladoMeta,
          });
        }
      }

      const disponibleAgregado = params.unidades_menores - separadoMeta;
      const nuevoTotal = current.total + params.unidades_menores;
      if (nuevoTotal > MAX_UNIDADES_MENORES_SALDO) {
        throw new DomainError({
          codigo: "validacion_esquema",
          httpStatus: 422,
          mensaje: `La mesada dejaría el saldo por encima del máximo permitido (${MAX_UNIDADES_MENORES_SALDO} unidades menores).`,
        });
      }
      const nuevoAhorradoMetas = current.ahorrado_en_metas + separadoMeta;
      const nuevoDisponible = nuevoTotal - current.reservado - nuevoAhorradoMetas;

      const updated: Saldo = {
        ...current,
        total: nuevoTotal,
        ahorrado_en_metas: nuevoAhorradoMetas,
        disponible: nuevoDisponible,
        periodos: rotatePeriods(current.periodos, params.now_iso, sumActiveReservations(current)),
        version: current.version + 1,
        as_of: params.now_iso,
      };

      this.persistSaldoWithCasInTx(current.version, updated);

      const insertMov = this.db.prepare(
        `INSERT INTO movimientos_historial (
          movimiento_id, familia_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const movimientosRegistrados: WalletMovementItem[] = [];
      const movMesada: WalletMovementItem = {
        movimiento_id: params.movimiento_mesada_id,
        billetera_id: current.billetera_id,
        tipo: "mesada",
        etiqueta: "Mesada acreditada",
        unidades_menores: params.unidades_menores,
        moneda: current.moneda,
        exponente: current.exponente,
        ts: params.now_iso,
      };
      insertMov.run(
        movMesada.movimiento_id,
        current.familia_id,
        movMesada.billetera_id,
        movMesada.tipo,
        movMesada.etiqueta,
        movMesada.unidades_menores,
        movMesada.moneda,
        movMesada.exponente,
        movMesada.ts
      );
      movimientosRegistrados.push(movMesada);

      if (separadoMeta > 0 && metaIdAplicada) {
        const movAhorro: WalletMovementItem = {
          movimiento_id: params.movimiento_ahorro_id ?? `${params.movimiento_mesada_id}_ahorro`,
          billetera_id: current.billetera_id,
          tipo: "ahorro_meta",
          etiqueta: `Ahorro automático meta ${metaIdAplicada}`,
          unidades_menores: separadoMeta,
          moneda: current.moneda,
          exponente: current.exponente,
          ts: params.now_iso,
        };
        insertMov.run(
          movAhorro.movimiento_id,
          current.familia_id,
          movAhorro.billetera_id,
          movAhorro.tipo,
          movAhorro.etiqueta,
          movAhorro.unidades_menores,
          movAhorro.moneda,
          movAhorro.exponente,
          movAhorro.ts
        );
        movimientosRegistrados.push(movAhorro);
      }

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.now_iso,
        familia_id: current.familia_id,
        billetera_id: current.billetera_id,
        propuesta_id: params.propuesta_id,
        correlacion_id: params.correlacion_id,
        actor: { tipo: "sistema", id: "planificador" },
        accion: "ejecucion_confirmada",
        de_estado: "ejecutando",
        a_estado: "ejecutada",
        motivos: ["cumple_reglas"],
        payload: {
          tipo: "mesada",
          mesada_unidades_menores: params.unidades_menores,
          separado_a_meta_unidades_menores: separadoMeta,
          disponible_agregado_unidades_menores: disponibleAgregado,
          porcentaje_aplicado: porcentajeAplicado,
          meta_id: metaIdAplicada,
          saldo_version_despues: updated.version,
        },
        explicacion: null,
      });

      return {
        saldo: updated,
        separado_a_meta_unidades_menores: separadoMeta,
        disponible_agregado_unidades_menores: disponibleAgregado,
        meta_id: metaIdAplicada,
        porcentaje_aplicado: porcentajeAplicado,
        meta_progreso: metaProgreso,
        movimientos_registrados: movimientosRegistrados,
      };
    });
  }

  /**
   * Pasarela de lectura de solo una billetera para Pombo (01-arquitectura.md §6 / BK-37).
   * Entrega únicamente datos mínimos de la billetera autorizada (apodo, tramo, saldos, metas,
   * reglas vigentes y últimos movimientos), sin exponer KYC, auditoría completa ni otras billeteras.
   */
  public obtenerContextoLecturaPombo(
    actor: ActorSession,
    billeteraId: string,
    limiteMovimientos: number = 10
  ): PomboWalletReadSnapshot {
    const row = this.getWalletRowOrNotFound(billeteraId);
    assertCanReadWalletAndMovements(actor, row.familia_id, row.hijo_usuario_id, billeteraId);
    const saldo = this.hydrateSaldo(row);
    const politica = this.families.obtenerPoliticaVigente(actor, billeteraId);

    const userRow = this.db
      .prepare("SELECT nombre FROM usuarios WHERE usuario_id = ?")
      .get(row.hijo_usuario_id) as { nombre: string } | undefined;
    const detalleRow = this.db
      .prepare("SELECT apodo FROM perfiles_kids_detalle WHERE usuario_id = ?")
      .get(row.hijo_usuario_id) as { apodo: string } | undefined;

    const metasRows = this.db
      .prepare(
        `SELECT meta_id, nombre, objetivo, acumulado, porcentaje_mesada
         FROM metas_ahorro
         WHERE billetera_id = ? AND activa = 1
         ORDER BY creada_en ASC`
      )
      .all(billeteraId) as Array<{
      meta_id: string;
      nombre: string;
      objetivo: number;
      acumulado: number;
      porcentaje_mesada: number;
    }>;

    const ultimosMovimientos = this.db
      .prepare(
        `SELECT movimiento_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
         FROM movimientos_historial
         WHERE billetera_id = ?
         ORDER BY ts DESC
         LIMIT ?`
      )
      .all(billeteraId, Math.max(1, Math.min(50, limiteMovimientos))) as unknown as WalletMovementItem[];

    const reglaP2p = politica.reglas.find(
      (r) => r.activa && r.tipo === "contactos_p2p_aprobados"
    );
    const agendaContactos =
      reglaP2p && reglaP2p.tipo === "contactos_p2p_aprobados" ? [...reglaP2p.valores] : [];

    return {
      billetera_id: saldo.billetera_id,
      familia_id: saldo.familia_id,
      apodo_nino: detalleRow?.apodo ?? userRow?.nombre ?? row.hijo_usuario_id,
      plantilla_edad: politica.plantilla_edad,
      zona_horaria: politica.zona_horaria,
      moneda: saldo.moneda,
      exponente: saldo.exponente,
      saldo_resumen: {
        total: saldo.total,
        disponible: saldo.disponible,
        reservado: saldo.reservado,
        ahorrado_en_metas: saldo.ahorrado_en_metas,
        estado_billetera: saldo.estado_billetera,
        version: saldo.version,
      },
      periodos: saldo.periodos,
      metas_activas: metasRows,
      politica_version: politica.version,
      reglas_vigentes: politica.reglas,
      agenda_contactos_p2p: agendaContactos,
      ultimos_movimientos: ultimosMovimientos,
    };
  }
}
