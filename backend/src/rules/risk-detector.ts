import type {
  AccionDecision,
  CodigoSenalRiesgo,
  Politica,
  Propuesta,
  ResultadoDecision,
  SenalRiesgo,
} from "../contracts/types.ts";
import { getLocalTimeInZone } from "./timezone.ts";

export interface HistorialIntentoBilletera {
  propuesta_id: string;
  ts: string;
  monto_unidades_menores: number;
  moneda: string;
  categoria: string;
  tipo?: Propuesta["tipo"];
  recurrente?: boolean;
  comercio_id?: string;
  comercio_nombre?: string;
  contacto_id?: string;
  resultado_decision?: ResultadoDecision;
}

export interface MicropagosSignalConfig {
  /** Ventana temporal en milisegundos (por defecto 180_000 ms = 3 minutos). */
  ventana_ms?: number;
  /** Cantidad mínima total de cargos en la ventana, incluyendo la propuesta evaluada (por defecto 5). */
  cantidad_minima?: number;
  /** Peso asignado cuando se alcanza cantidad_minima (por defecto 45). */
  peso?: number;
}

export interface RiskDetectionContext {
  propuesta: Propuesta;
  politica: Politica;
  evaluado_en: string;
  /** Intentos recientes de la billetera. Obligatorio: sin historial el detector no puede ver ráfagas. */
  historial_reciente: HistorialIntentoBilletera[];
  /** Comercios ya usados por la billetera (id o nombre). Obligatorio. */
  comercios_conocidos: string[];
  /** Contactos P2P conocidos. Obligatorio. */
  contactos_conocidos: string[];
  suscripciones_aprobadas?: string[];
  promedio_monto_unidades_menores?: number;
  dispositivo_nuevo?: boolean;
  micropagos_config?: MicropagosSignalConfig;
  /**
   * Riesgo de contexto calculado fuera del detector (entero 0..100). Se SUMA a los pesos de las señales;
   * nunca las reemplaza, así que una señal activa no puede quedar tapada.
   */
  score_base?: number;
}

export interface RiskEvaluationOutput {
  resultado_riesgo: ResultadoDecision;
  riesgo: {
    score: number;
    nivel: "bajo" | "medio" | "alto";
    senales: SenalRiesgo[];
  };
  acciones: AccionDecision[];
  /** Identificador de la propuesta que disparó el escalamiento de micropagos o riesgo medio/alto. */
  evento_escalamiento_id: string | null;
  degrado_por_error: boolean;
}

const DEFAULT_MICROPAGOS_WINDOW_MS = 3 * 60 * 1000;
const DEFAULT_MICROPAGOS_MIN_COUNT = 5;
const DEFAULT_MICROPAGOS_WEIGHT = 45;
/** `docs/arquitectura/03-estados-y-politicas.md` §5: mismo monto y comercio o destinatario en 60 s. */
const DUPLICATE_WINDOW_MS = 60 * 1000;
const BLOCK_ATTEMPTS_WINDOW_MS = 10 * 60 * 1000;

/** Normaliza un nombre o id de comercio: sin tildes, sin espacios sobrantes y en minúsculas. */
export function normalizeMerchantKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function invalid(message: string): never {
  throw new Error(`Insumo de riesgo inválido: ${message}`);
}

function assertStringArray(value: unknown, name: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    invalid(`${name} debe ser una lista de textos`);
  }
}

function assertIntegerInRange(value: unknown, name: string, min: number, max: number): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`${name} debe ser un entero entre ${min} y ${max}`);
  }
}

function validateContext(ctx: RiskDetectionContext): { nowMs: number; historial: HistorialIntentoBilletera[] } {
  if (!ctx || !ctx.propuesta || !ctx.politica || typeof ctx.evaluado_en !== "string") {
    invalid("faltan propuesta, política o evaluado_en");
  }
  const nowMs = Date.parse(ctx.evaluado_en);
  if (Number.isNaN(nowMs)) {
    invalid("evaluado_en no es una fecha");
  }
  assertIntegerInRange(ctx.propuesta.monto?.unidades_menores, "propuesta.monto.unidades_menores", 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(ctx.historial_reciente)) {
    invalid("historial_reciente es obligatorio");
  }
  assertStringArray(ctx.comercios_conocidos, "comercios_conocidos");
  assertStringArray(ctx.contactos_conocidos, "contactos_conocidos");
  if (ctx.suscripciones_aprobadas !== undefined) {
    assertStringArray(ctx.suscripciones_aprobadas, "suscripciones_aprobadas");
  }
  if (ctx.promedio_monto_unidades_menores !== undefined) {
    assertIntegerInRange(ctx.promedio_monto_unidades_menores, "promedio_monto_unidades_menores", 0, Number.MAX_SAFE_INTEGER);
  }
  if (ctx.dispositivo_nuevo !== undefined && typeof ctx.dispositivo_nuevo !== "boolean") {
    invalid("dispositivo_nuevo debe ser booleano");
  }
  if (ctx.score_base !== undefined) {
    assertIntegerInRange(ctx.score_base, "score_base", 0, 100);
  }
  const config = ctx.micropagos_config;
  if (config?.ventana_ms !== undefined) {
    assertIntegerInRange(config.ventana_ms, "micropagos_config.ventana_ms", 1, 24 * 60 * 60 * 1000);
  }
  if (config?.cantidad_minima !== undefined) {
    assertIntegerInRange(config.cantidad_minima, "micropagos_config.cantidad_minima", 2, 1000);
  }
  if (config?.peso !== undefined) {
    assertIntegerInRange(config.peso, "micropagos_config.peso", 0, 100);
  }
  for (const item of ctx.historial_reciente) {
    if (!item || typeof item.propuesta_id !== "string" || Number.isNaN(Date.parse(item.ts))) {
      invalid("cada intento del historial necesita propuesta_id y un ts legible");
    }
    assertIntegerInRange(item.monto_unidades_menores, "historial.monto_unidades_menores", 0, Number.MAX_SAFE_INTEGER);
  }
  // La propia propuesta (p. ej. un intento previo de la misma) no cuenta como historial.
  const historial = ctx.historial_reciente.filter(
    (item) => item.propuesta_id !== ctx.propuesta.propuesta_id
  );
  return { nowMs, historial };
}

function addSignalUnique(signals: SenalRiesgo[], codigo: CodigoSenalRiesgo, peso: number): void {
  const existing = signals.find((item) => item.codigo === codigo);
  if (existing) {
    existing.peso = Math.max(existing.peso, peso);
  } else {
    signals.push({ codigo, peso });
  }
}

/** Clasifica un score entero: 0..39 bajo, 40..69 medio, 70..100 alto (con congelación). */
export function classifyRiskScore(
  scoreInput: number,
  senales: SenalRiesgo[]
): Omit<RiskEvaluationOutput, "degrado_por_error" | "evento_escalamiento_id"> {
  if (!Number.isSafeInteger(scoreInput) || scoreInput < 0) {
    invalid("el score de riesgo debe ser un entero no negativo");
  }
  const score = Math.min(100, scoreInput);

  if (score >= 70) {
    return {
      resultado_riesgo: "BLOQUEAR",
      riesgo: { score, nivel: "alto", senales },
      acciones: ["congelar_billetera", "alertar_ambos", "revision_padres"],
    };
  }

  if (score >= 40) {
    return {
      resultado_riesgo: "PEDIR_APROBACION",
      riesgo: { score, nivel: "medio", senales },
      acciones: ["alertar_padre"],
    };
  }

  return {
    resultado_riesgo: "PERMITIR",
    riesgo: { score, nivel: "bajo", senales },
    acciones: [],
  };
}

export function evaluateRiskSignals(ctx: RiskDetectionContext): RiskEvaluationOutput {
  try {
    const { nowMs, historial } = validateContext(ctx);
    const { propuesta, politica, evaluado_en } = ctx;
    const senales: SenalRiesgo[] = [];
    const ageMs = (item: HistorialIntentoBilletera) => nowMs - Date.parse(item.ts);

    // 1. micropagos_repetidos (ventana y cantidad configurables; por defecto 5 cargos en 3 minutos -> peso 45)
    const ventanaMs = ctx.micropagos_config?.ventana_ms ?? DEFAULT_MICROPAGOS_WINDOW_MS;
    const cantidadMinima = ctx.micropagos_config?.cantidad_minima ?? DEFAULT_MICROPAGOS_MIN_COUNT;
    const pesoMicropagos = ctx.micropagos_config?.peso ?? DEFAULT_MICROPAGOS_WEIGHT;
    const previosEnVentana = historial.filter((item) => ageMs(item) >= 0 && ageMs(item) <= ventanaMs);
    // El total en la ventana incluye los previos más la propuesta evaluada
    const triggeredMicropagos = previosEnVentana.length + 1 >= cantidadMinima;
    if (triggeredMicropagos) {
      addSignalUnique(senales, "micropagos_repetidos", pesoMicropagos);
    }

    // 2. comercio_nuevo
    if (propuesta.comercio) {
      const known = new Set(ctx.comercios_conocidos.map(normalizeMerchantKey));
      const isKnown =
        (propuesta.comercio.id && known.has(normalizeMerchantKey(propuesta.comercio.id))) ||
        known.has(normalizeMerchantKey(propuesta.comercio.nombre));
      if (!isKnown) {
        addSignalUnique(senales, "comercio_nuevo", 30);
      }
    }

    // 3. cargo_recurrente_no_aprobado
    if (propuesta.origen === "cobro" || propuesta.recurrente || propuesta.tipo === "suscripcion") {
      const mchId = propuesta.comercio?.id ?? propuesta.comercio?.nombre ?? "";
      const approvedSubs = new Set(ctx.suscripciones_aprobadas ?? []);
      if (
        (propuesta.recurrente || propuesta.tipo === "suscripcion" || triggeredMicropagos) &&
        !approvedSubs.has(mchId)
      ) {
        addSignalUnique(senales, "cargo_recurrente_no_aprobado", 10);
      }
    }

    // 4. monto_atipico (tres veces el promedio o más)
    if (
      ctx.promedio_monto_unidades_menores !== undefined &&
      ctx.promedio_monto_unidades_menores > 0 &&
      propuesta.monto.unidades_menores >= ctx.promedio_monto_unidades_menores * 3
    ) {
      addSignalUnique(senales, "monto_atipico", 25);
    }

    // 5. transferencia_a_desconocido
    if (propuesta.tipo === "transferencia_p2p") {
      const contactoId = propuesta.contraparte?.contacto_id;
      if (!contactoId || !ctx.contactos_conocidos.includes(contactoId)) {
        addSignalUnique(senales, "transferencia_a_desconocido", 35);
      }
    }

    // 6. intentos_repetidos_de_bloqueo y patron_estafa (últimos 10 minutos)
    const recentBlocked = historial.filter(
      (item) =>
        ageMs(item) >= 0 &&
        ageMs(item) <= BLOCK_ATTEMPTS_WINDOW_MS &&
        item.resultado_decision === "BLOQUEAR"
    );
    if (recentBlocked.length >= 2) {
      addSignalUnique(senales, "intentos_repetidos_de_bloqueo", 45);
    }
    if (
      recentBlocked.some(
        (item) =>
          item.monto_unidades_menores === propuesta.monto.unidades_menores &&
          item.categoria !== propuesta.categoria
      )
    ) {
      addSignalUnique(senales, "patron_estafa", 50);
    }

    // 7. horario_o_dispositivo_nuevo (dispositivo nuevo o entre 00:00 y 04:59 local)
    const localTime = getLocalTimeInZone(evaluado_en, politica.zona_horaria);
    if (ctx.dispositivo_nuevo === true || localTime.hour < 5) {
      addSignalUnique(senales, "horario_o_dispositivo_nuevo", 20);
    }

    // 8. posible_duplicado (mismo monto y comercio o destinatario en 60 s, si no fue ráfaga de micropagos)
    const comercioKey = propuesta.comercio ? normalizeMerchantKey(propuesta.comercio.nombre) : null;
    const duplicate = historial.some((item) => {
      if (ageMs(item) < 0 || ageMs(item) > DUPLICATE_WINDOW_MS) return false;
      const sameAmount =
        item.monto_unidades_menores === propuesta.monto.unidades_menores &&
        item.moneda === propuesta.monto.moneda;
      const sameMerchant =
        propuesta.comercio &&
        ((propuesta.comercio.id && item.comercio_id === propuesta.comercio.id) ||
          (item.comercio_nombre !== undefined && normalizeMerchantKey(item.comercio_nombre) === comercioKey));
      const sameContact =
        propuesta.contraparte && item.contacto_id === propuesta.contraparte.contacto_id;
      return Boolean(sameAmount && (sameMerchant || sameContact));
    });
    if (duplicate && !triggeredMicropagos) {
      addSignalUnique(senales, "posible_duplicado", 40);
    }

    const score = (ctx.score_base ?? 0) + senales.reduce((acc, item) => acc + item.peso, 0);
    const classified = classifyRiskScore(score, senales);
    return {
      ...classified,
      evento_escalamiento_id:
        triggeredMicropagos || classified.riesgo.nivel !== "bajo" ? propuesta.propuesta_id : null,
      degrado_por_error: false,
    };
  } catch {
    // Fail-closed del detector: ante datos inválidos o un fallo interno degrada a riesgo medio
    return {
      resultado_riesgo: "PEDIR_APROBACION",
      riesgo: { score: 50, nivel: "medio", senales: [] },
      acciones: ["alertar_padre"],
      evento_escalamiento_id: ctx?.propuesta?.propuesta_id ?? null,
      degrado_por_error: true,
    };
  }
}
