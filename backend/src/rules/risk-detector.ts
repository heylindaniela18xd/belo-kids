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
  historial_reciente?: HistorialIntentoBilletera[];
  comercios_conocidos?: string[];
  contactos_conocidos?: string[];
  suscripciones_aprobadas?: string[];
  promedio_monto_unidades_menores?: number;
  dispositivo_nuevo?: boolean;
  micropagos_config?: MicropagosSignalConfig;
  senales_forzadas?: SenalRiesgo[];
  score_base?: number;
  simular_fallo_interno?: boolean;
}

export interface RiskEvaluationOutput {
  resultado_riesgo: ResultadoDecision;
  riesgo: {
    score: number;
    nivel: "bajo" | "medio" | "alto";
    senales: SenalRiesgo[];
  };
  acciones: AccionDecision[];
  /** Identificador de la propuesta que disparó el escalamiento de micropagos o riesgo alto. */
  evento_escalamiento_id: string | null;
  degrado_por_error: boolean;
}

const DEFAULT_MICROPAGOS_WINDOW_MS = 3 * 60 * 1000;
const DEFAULT_MICROPAGOS_MIN_COUNT = 5;
const DEFAULT_MICROPAGOS_WEIGHT = 45;

function addSignalUnique(signals: SenalRiesgo[], codigo: CodigoSenalRiesgo, peso: number): void {
  const existing = signals.find((item) => item.codigo === codigo);
  if (existing) {
    existing.peso = Math.max(existing.peso, peso);
  } else {
    signals.push({ codigo, peso });
  }
}

export function classifyRiskScore(
  scoreInput: number,
  senales: SenalRiesgo[]
): Omit<RiskEvaluationOutput, "degrado_por_error" | "evento_escalamiento_id"> {
  const score = Math.max(0, Math.min(100, Math.round(scoreInput)));

  if (score >= 70) {
    return {
      resultado_riesgo: "BLOQUEAR",
      riesgo: {
        score,
        nivel: "alto",
        senales,
      },
      acciones: ["congelar_billetera", "alertar_ambos", "revision_padres"],
    };
  }

  if (score >= 40) {
    return {
      resultado_riesgo: "PEDIR_APROBACION",
      riesgo: {
        score,
        nivel: "medio",
        senales,
      },
      acciones: ["alertar_padre"],
    };
  }

  return {
    resultado_riesgo: "PERMITIR",
    riesgo: {
      score,
      nivel: "bajo",
      senales,
    },
    acciones: [],
  };
}

export function evaluateRiskSignals(ctx: RiskDetectionContext): RiskEvaluationOutput {
  try {
    if (ctx.simular_fallo_interno) {
      throw new Error("Fallo simulado en detector de riesgo");
    }

    if (!ctx || !ctx.propuesta || !ctx.politica || typeof ctx.evaluado_en !== "string") {
      throw new Error("Insumos de riesgo incompletos");
    }

    if (ctx.senales_forzadas) {
      const copy = ctx.senales_forzadas.map((s) => ({ codigo: s.codigo, peso: s.peso }));
      const total =
        ctx.score_base !== undefined
          ? ctx.score_base
          : copy.reduce((acc, item) => acc + item.peso, 0);
      const classified = classifyRiskScore(total, copy);
      return {
        ...classified,
        evento_escalamiento_id:
          classified.riesgo.nivel !== "bajo" ? ctx.propuesta.propuesta_id : null,
        degrado_por_error: false,
      };
    }

    const { propuesta, politica, evaluado_en } = ctx;
    const nowMs = Date.parse(evaluado_en);
    if (Number.isNaN(nowMs)) {
      throw new Error("Timestamp evaluado_en inválido en detector de riesgo");
    }

    const historial = ctx.historial_reciente ?? [];
    const senales: SenalRiesgo[] = [];
    let triggeredMicropagos = false;

    // 1. micropagos_repetidos (ventana y cantidad configurables; por defecto 5 cargos en 3 minutos -> peso 45)
    const ventanaMs = ctx.micropagos_config?.ventana_ms ?? DEFAULT_MICROPAGOS_WINDOW_MS;
    const cantidadMinima = Math.max(
      2,
      ctx.micropagos_config?.cantidad_minima ?? DEFAULT_MICROPAGOS_MIN_COUNT
    );
    const pesoMicropagos = ctx.micropagos_config?.peso ?? DEFAULT_MICROPAGOS_WEIGHT;

    const previosEnVentana = historial.filter((item) => {
      const deltaMs = nowMs - Date.parse(item.ts);
      return deltaMs >= 0 && deltaMs <= ventanaMs;
    });

    // Total en la ventana incluye los previos más el evento actual (propuesta.propuesta_id)
    const totalCargosEnVentana = previosEnVentana.length + 1;
    if (totalCargosEnVentana >= cantidadMinima) {
      addSignalUnique(senales, "micropagos_repetidos", pesoMicropagos);
      triggeredMicropagos = true;
    }

    // 2. comercio_nuevo
    if (propuesta.comercio && ctx.comercios_conocidos) {
      const keyId = propuesta.comercio.id?.toLowerCase();
      const keyName = propuesta.comercio.nombre.toLowerCase();
      const knownSet = new Set(ctx.comercios_conocidos.map((c) => c.toLowerCase()));
      const isKnown = (keyId && knownSet.has(keyId)) || knownSet.has(keyName);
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

    // 4. monto_atipico
    if (
      ctx.promedio_monto_unidades_menores &&
      ctx.promedio_monto_unidades_menores > 0 &&
      propuesta.monto.unidades_menores >= ctx.promedio_monto_unidades_menores * 3
    ) {
      addSignalUnique(senales, "monto_atipico", 25);
    }

    // 5. transferencia_a_desconocido
    if (propuesta.tipo === "transferencia_p2p" && propuesta.contraparte && ctx.contactos_conocidos) {
      const knownContacts = new Set(ctx.contactos_conocidos);
      if (!knownContacts.has(propuesta.contraparte.contacto_id)) {
        addSignalUnique(senales, "transferencia_a_desconocido", 35);
      }
    }

    // 6. intentos_repetidos_de_bloqueo y patron_estafa
    const recent10Min = historial.filter((item) => {
      const deltaMs = nowMs - Date.parse(item.ts);
      return deltaMs >= 0 && deltaMs <= 10 * 60 * 1000;
    });
    const recentBlocked = recent10Min.filter((item) => item.resultado_decision === "BLOQUEAR");
    if (recentBlocked.length >= 2) {
      addSignalUnique(senales, "intentos_repetidos_de_bloqueo", 45);
    }
    const categoryEvasion = recentBlocked.some(
      (item) =>
        item.monto_unidades_menores === propuesta.monto.unidades_menores &&
        item.categoria !== propuesta.categoria
    );
    if (categoryEvasion) {
      addSignalUnique(senales, "patron_estafa", 50);
    }

    // 7. horario_o_dispositivo_nuevo
    const localTime = getLocalTimeInZone(evaluado_en, politica.zona_horaria);
    if (ctx.dispositivo_nuevo || (localTime.hour >= 0 && localTime.hour < 5)) {
      addSignalUnique(senales, "horario_o_dispositivo_nuevo", 20);
    }

    // 8. posible_duplicado (60s-120s con mismo monto y comercio/destinatario, si no fue ráfaga de micropagos)
    const duplicateIn2Min = historial.some((item) => {
      const deltaMs = nowMs - Date.parse(item.ts);
      if (deltaMs < 0 || deltaMs > 2 * 60 * 1000) return false;
      const sameAmount =
        item.monto_unidades_menores === propuesta.monto.unidades_menores &&
        item.moneda === propuesta.monto.moneda;
      const sameMerchant =
        propuesta.comercio &&
        ((propuesta.comercio.id && item.comercio_id === propuesta.comercio.id) ||
          item.comercio_nombre === propuesta.comercio.nombre);
      const sameContact =
        propuesta.contraparte && item.contacto_id === propuesta.contraparte.contacto_id;
      return Boolean(sameAmount && (sameMerchant || sameContact));
    });
    if (duplicateIn2Min && !triggeredMicropagos) {
      addSignalUnique(senales, "posible_duplicado", 40);
    }

    const computedScore =
      ctx.score_base !== undefined
        ? ctx.score_base
        : senales.reduce((acc, item) => acc + item.peso, 0);

    const classified = classifyRiskScore(computedScore, senales);
    const eventoEscalamientoId =
      triggeredMicropagos || classified.riesgo.nivel !== "bajo"
        ? propuesta.propuesta_id
        : null;

    return {
      ...classified,
      evento_escalamiento_id: eventoEscalamientoId,
      degrado_por_error: false,
    };
  } catch {
    // Fail-closed para detector de riesgo: degrada a riesgo medio -> PEDIR_APROBACION
    return {
      resultado_riesgo: "PEDIR_APROBACION",
      riesgo: {
        score: 50,
        nivel: "medio",
        senales: [],
      },
      acciones: ["alertar_padre"],
      evento_escalamiento_id: ctx?.propuesta?.propuesta_id ?? null,
      degrado_por_error: true,
    };
  }
}
