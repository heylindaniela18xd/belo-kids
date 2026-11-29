import type { ActorSession } from "../families/authorization.ts";
import type { LedgerService, PomboWalletReadSnapshot } from "../ledger/service.ts";

/**
 * Puerto de lectura de Pombo (BK-37).
 *
 * Da al agente un punto de acceso tipado, limitado y reemplazable para leer
 * contexto. En esta fase es local y simulado; no habla MCP. Un adaptador MCP
 * futuro implementa esta misma interfaz sin que cambie el resto del backend.
 *
 * Principios del ticket que impone este puerto:
 *  - Solo lecturas de una lista permitida (saldo, metas, reglas resumidas,
 *    últimos movimientos acotados, estado/motivo). No hay ninguna operación de
 *    escritura: aprobar, ejecutar o congelar no existen aquí.
 *  - El backend fija la identidad (ActorSession) y la billetera; el modelo nunca
 *    las elige. Cada lectura queda acotada a una billetera autorizada.
 *  - No expone KYC, secretos, chats, otras familias, auditoría completa ni
 *    señales privadas de riesgo: solo devuelve el snapshot acotado del ledger.
 */

/** Resumen de saldo que Pombo puede leer. Subconjunto seguro del saldo real. */
export interface PomboSaldoResumen {
  readonly total: number;
  readonly disponible: number;
  readonly reservado: number;
  readonly ahorrado_en_metas: number;
  readonly estado_billetera: "activa" | "congelada";
  readonly moneda: string;
  readonly exponente: number;
}

/** Un movimiento reciente, ya acotado (sin identificadores sensibles de terceros). */
export interface PomboMovimiento {
  readonly tipo: "mesada" | "ahorro_meta" | "compra" | "transferencia_p2p";
  readonly etiqueta: string;
  readonly unidades_menores: number;
  readonly moneda: string;
  readonly exponente: number;
  readonly ts: string;
}

export interface PomboMetaActiva {
  readonly meta_id: string;
  readonly nombre: string;
  readonly objetivo: number;
  readonly acumulado: number;
  readonly porcentaje_mesada: number;
}

/**
 * Puerto de solo lectura para el agente. Todos los métodos reciben la sesión que
 * fija el backend y la billetera autorizada; nunca aceptan credenciales ni dejan
 * que el llamador amplíe el alcance. No hay método de escritura por diseño.
 */
export interface PomboReadPort {
  /** Saldo disponible, ahorrado y reservado de la billetera autorizada. */
  leerSaldo(actor: ActorSession, billeteraId: string): PomboSaldoResumen;
  /** Últimos movimientos acotados (tope duro aplicado por la implementación). */
  leerUltimosMovimientos(
    actor: ActorSession,
    billeteraId: string,
    limite?: number
  ): ReadonlyArray<PomboMovimiento>;
  /** Reglas vigentes resumidas (las de la política, sin datos internos). */
  leerReglasVigentes(actor: ActorSession, billeteraId: string): PomboReglasResumen;
  /** Metas de ahorro activas. */
  leerMetas(actor: ActorSession, billeteraId: string): ReadonlyArray<PomboMetaActiva>;
}

export interface PomboReglasResumen {
  readonly politica_version: number;
  readonly plantilla_edad: PomboWalletReadSnapshot["plantilla_edad"];
  readonly zona_horaria: string;
  readonly reglas: PomboWalletReadSnapshot["reglas_vigentes"];
  /** Solo los contactos aprobados (ids), única fuente válida de destinatarios p2p. */
  readonly contactos_p2p_aprobados: ReadonlyArray<string>;
}

/** Tope duro de movimientos que el puerto entrega, independiente de lo que pida el llamador. */
const MAX_MOVIMIENTOS = 10;

/**
 * Implementación local del puerto, respaldada por el LedgerService y sus datos
 * sintéticos. Reutiliza `obtenerContextoLecturaPombo`, que ya aplica el control
 * de acceso por sesión y billetera (assertCanReadWalletAndMovements) y entrega
 * solo el snapshot acotado. Esta clase no añade ninguna lectura nueva: proyecta
 * el snapshot a las vistas del puerto.
 */
export class LocalPomboReadPort implements PomboReadPort {
  private readonly ledger: LedgerService;

  constructor(ledger: LedgerService) {
    this.ledger = ledger;
  }

  public leerSaldo(actor: ActorSession, billeteraId: string): PomboSaldoResumen {
    const snap = this.ledger.obtenerContextoLecturaPombo(actor, billeteraId, MAX_MOVIMIENTOS);
    return {
      total: snap.saldo_resumen.total,
      disponible: snap.saldo_resumen.disponible,
      reservado: snap.saldo_resumen.reservado,
      ahorrado_en_metas: snap.saldo_resumen.ahorrado_en_metas,
      estado_billetera: snap.saldo_resumen.estado_billetera,
      moneda: snap.moneda,
      exponente: snap.exponente,
    };
  }

  public leerUltimosMovimientos(
    actor: ActorSession,
    billeteraId: string,
    limite: number = MAX_MOVIMIENTOS
  ): ReadonlyArray<PomboMovimiento> {
    const tope = Math.max(1, Math.min(MAX_MOVIMIENTOS, Math.trunc(limite)));
    const snap = this.ledger.obtenerContextoLecturaPombo(actor, billeteraId, tope);
    return snap.ultimos_movimientos.slice(0, tope).map((m) => ({
      tipo: m.tipo,
      etiqueta: m.etiqueta,
      unidades_menores: m.unidades_menores,
      moneda: m.moneda,
      exponente: m.exponente,
      ts: m.ts,
    }));
  }

  public leerReglasVigentes(actor: ActorSession, billeteraId: string): PomboReglasResumen {
    const snap = this.ledger.obtenerContextoLecturaPombo(actor, billeteraId, MAX_MOVIMIENTOS);
    return {
      politica_version: snap.politica_version,
      plantilla_edad: snap.plantilla_edad,
      zona_horaria: snap.zona_horaria,
      reglas: snap.reglas_vigentes,
      contactos_p2p_aprobados: snap.agenda_contactos_p2p,
    };
  }

  public leerMetas(actor: ActorSession, billeteraId: string): ReadonlyArray<PomboMetaActiva> {
    const snap = this.ledger.obtenerContextoLecturaPombo(actor, billeteraId, MAX_MOVIMIENTOS);
    return snap.metas_activas.map((meta) => ({
      meta_id: meta.meta_id,
      nombre: meta.nombre,
      objetivo: meta.objetivo,
      acumulado: meta.acumulado,
      porcentaje_mesada: meta.porcentaje_mesada,
    }));
  }
}
