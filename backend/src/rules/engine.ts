import { computeProposalHash, type ContractRegistry } from "../contracts/registry.ts";
import type {
  AccionDecision,
  Aprobacion,
  Categoria,
  Decision,
  MotivoDecision,
  Politica,
  PomboOutput,
  Propuesta,
  ResultadoDecision,
  Saldo,
} from "../contracts/types.ts";
import {
  evaluateRiskSignals,
  normalizeMerchantKey,
  type RiskDetectionContext,
} from "./risk-detector.ts";
import { getLocalTimeInZone, isTimeWithinBlockedWindow } from "./timezone.ts";

/** Prohibidas a cualquier edad. Divisas y cripto para menores de 16 se bloquean aparte. */
const HARD_PROHIBITED_CATEGORIES = new Set<Categoria>([
  "apuestas",
  "cripto",
  "adultos",
  "prestamos",
]);

/** Fecha fija para el bloqueo en cerrado cuando `evaluado_en` es ilegible: el motor no lee el reloj. */
const FAIL_CLOSED_EPOCH = "1970-01-01T00:00:00.000Z";

const SUPPORTED_PROPOSAL_TYPES = new Set<Propuesta["tipo"]>([
  "compra",
  "suscripcion",
  "transferencia_p2p",
  "ahorro_meta",
  "mesada",
]);

const DEFAULT_APPROVAL_TTL_SECONDS = 1800;

const SIGNAL_COUNT_WORDS = ["ninguna", "una", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"];

/** Cantidad de señales en palabras, como en los vectores de contrato ("tres senales"). */
function describeSignalCount(cantidad: number): string {
  const palabra = SIGNAL_COUNT_WORDS[cantidad] ?? String(cantidad);
  return cantidad === 1 ? `${palabra} senal` : `${palabra} senales`;
}

export interface EvaluateProposalDecisionInput {
  decision_id: string;
  propuesta: Propuesta;
  politica: Politica;
  saldo: Saldo;
  momento: "evaluacion_inicial" | "reevaluacion_post_aprobacion";
  /** Obligatoria en `reevaluacion_post_aprobacion`: sin el objeto no se puede comprobar la aprobación. */
  aprobacion?: Aprobacion | null;
  edad_menor?: number;
  ttl_aprobacion_segundos?: number;
  evaluado_en: string;
  riesgo_contexto?: Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">;
  /**
   * Sugerencia de decisión emitida por Pombo (D17).
   * Se acepta en la firma para trazabilidad de orquestación, pero el motor de reglas NUNCA la lee ni la usa para decidir.
   */
  decision_sugerida_pombo?: PomboOutput["decision_sugerida"] | null;
  /**
   * Revisión de cobro con tarjeta por Pombo (D16).
   * Solo puede agregar la acción 'revision_padres' cuando es_sospechoso=true; nunca altera resultado_motor ni resultado_final.
   */
  revision_cobro_pombo?: Pick<PomboOutput["alerta_riesgo"], "es_sospechoso"> | null;
  contracts?: ContractRegistry;
}

function assertSafeNonNegativeInteger(value: unknown, name: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} debe ser un entero seguro no negativo`);
  }
}

/** Rechaza montos, saldos y acumulados que no sean enteros seguros no negativos. */
function validateNumericInputs(propuesta: Propuesta, saldo: Saldo, edadMenor: number | undefined): void {
  assertSafeNonNegativeInteger(propuesta.monto?.unidades_menores, "propuesta.monto.unidades_menores");
  for (const campo of ["total", "reservado", "ahorrado_en_metas", "disponible"] as const) {
    assertSafeNonNegativeInteger(saldo[campo], `saldo.${campo}`);
  }
  for (const periodo of saldo.periodos ?? []) {
    assertSafeNonNegativeInteger(periodo.gastado, `saldo.periodos.${periodo.tipo}.gastado`);
    assertSafeNonNegativeInteger(periodo.reservado, `saldo.periodos.${periodo.tipo}.reservado`);
  }
  if (edadMenor !== undefined && (!Number.isInteger(edadMenor) || edadMenor < 6 || edadMenor > 17)) {
    throw new Error("edad_menor debe ser un entero entre 6 y 17");
  }
}

function assertRuleAmountMatchesPolicy(
  max: { unidades_menores: number; exponente: number; moneda: string },
  politica: Politica,
  reglaId: string
): void {
  assertSafeNonNegativeInteger(max.unidades_menores, `regla ${reglaId}: max.unidades_menores`);
  if (max.moneda !== politica.moneda || max.exponente !== politica.exponente) {
    throw new Error(`La regla ${reglaId} usa una moneda o exponente distinto de la política`);
  }
}

function maxSeverity(a: ResultadoDecision, b: ResultadoDecision): ResultadoDecision {
  const rank: Record<ResultadoDecision, number> = {
    PERMITIR: 0,
    PEDIR_APROBACION: 1,
    BLOQUEAR: 2,
  };
  return rank[a] >= rank[b] ? a : b;
}

/** Operaciones que descuentan de saldo.disponible (incluye separar dinero a una meta de ahorro). */
function isBalanceDebitOperation(tipo: Propuesta["tipo"]): boolean {
  return (
    tipo === "compra" ||
    tipo === "suscripcion" ||
    tipo === "transferencia_p2p" ||
    tipo === "ahorro_meta"
  );
}

/**
 * Operaciones de gasto sujetas a límites por transacción, límites de período (OQ-3: no cuentan ahorros ni mesadas),
 * categorías permitidas, horario bloqueado y aprobación por edad.
 */
function isSpendingOperation(tipo: Propuesta["tipo"]): boolean {
  return (
    tipo === "compra" ||
    tipo === "suscripcion" ||
    tipo === "transferencia_p2p"
  );
}

/** Sin edad conocida se asume menor de 16 (también en 14_17): ante la duda, el bloqueo. */
function isUnder16(edadMenor?: number): boolean {
  return typeof edadMenor === "number" ? edadMenor < 16 : true;
}

function buildFailClosedDecision(input: Partial<EvaluateProposalDecisionInput>): Decision {
  const nowIso =
    typeof input?.evaluado_en === "string" && !Number.isNaN(Date.parse(input.evaluado_en))
      ? input.evaluado_en
      : FAIL_CLOSED_EPOCH;
  const momento =
    input?.momento === "reevaluacion_post_aprobacion"
      ? "reevaluacion_post_aprobacion"
      : "evaluacion_inicial";

  let hashPropuesta = "0000000000000000000000000000000000000000000000000000000000000000";
  try {
    if (input?.propuesta) {
      hashPropuesta = computeProposalHash(input.propuesta);
    }
  } catch {
    // keep zero hash fallback
  }

  const aprobacionId =
    momento === "reevaluacion_post_aprobacion"
      ? input?.aprobacion?.aprobacion_id ?? "apr_error_interno"
      : null;

  return {
    schema_version: "1.1.0",
    decision_id: input?.decision_id && /^[A-Za-z0-9_]{3,64}$/.test(input.decision_id)
      ? input.decision_id
      : "dec_error_interno",
    propuesta_id:
      input?.propuesta?.propuesta_id && /^[A-Za-z0-9_]{3,64}$/.test(input.propuesta.propuesta_id)
        ? input.propuesta.propuesta_id
        : "prop_error_interno",
    hash_propuesta: hashPropuesta,
    momento,
    resultado_motor: "BLOQUEAR",
    resultado_riesgo: "PERMITIR",
    resultado_final: "BLOQUEAR",
    motivos: [
      {
        codigo: "error_interno",
        clase: "bloqueo_duro",
        detalle: "Fallo interno en el motor de reglas; bloqueo preventivo en cerrado.",
      },
    ],
    riesgo: {
      score: 0,
      nivel: "bajo",
      senales: [],
    },
    acciones: ["alertar_padre"],
    version_reglas:
      typeof input?.politica?.version === "number" && input.politica.version >= 1
        ? input.politica.version
        : 1,
    saldo_version:
      typeof input?.saldo?.version === "number" && input.saldo.version >= 0
        ? input.saldo.version
        : 0,
    ttl_aprobacion_segundos: null,
    aprobacion_id: aprobacionId,
    evaluado_en: nowIso,
  };
}

export function evaluateProposalDecision(input: EvaluateProposalDecisionInput): Decision {
  try {
    const { propuesta, politica, saldo, momento, evaluado_en } = input;
    if (!propuesta || !politica || !saldo || !evaluado_en || Number.isNaN(Date.parse(evaluado_en))) {
      throw new Error("Insumos obligatorios faltantes en evaluateProposalDecision");
    }
    validateNumericInputs(propuesta, saldo, input.edad_menor);
    const evaluadoMs = Date.parse(evaluado_en);

    if (
      propuesta.billetera_id !== saldo.billetera_id ||
      propuesta.billetera_id !== politica.billetera_id ||
      propuesta.familia_id !== saldo.familia_id ||
      propuesta.familia_id !== politica.familia_id
    ) {
      throw new Error("Inconsistencia de familia_id o billetera_id entre propuesta, política y saldo");
    }

    if (
      propuesta.monto.moneda !== saldo.moneda ||
      propuesta.monto.exponente !== saldo.exponente ||
      politica.moneda !== saldo.moneda ||
      politica.exponente !== saldo.exponente
    ) {
      throw new Error("Inconsistencia de moneda o exponente entre propuesta, política y saldo");
    }

    const hashPropuesta = computeProposalHash(propuesta);
    const motivos: MotivoDecision[] = [];
    let resultadoMotor = "PERMITIR" as ResultadoDecision;

    const isPostApproval = momento === "reevaluacion_post_aprobacion";
    // La reevaluación exige el objeto de aprobación: con solo un id no se puede comprobar estado,
    // propuesta, hash ni vencimiento, y el motor no debe darla por válida.
    if (isPostApproval && !input.aprobacion) {
      throw new Error("reevaluacion_post_aprobacion requiere el objeto aprobacion");
    }
    const resolvedAprobacionId = isPostApproval ? input.aprobacion!.aprobacion_id : null;

    let approvalValid = false;
    if (isPostApproval && input.aprobacion) {
      const apr = input.aprobacion;
      const notExpired = Date.parse(apr.expira_en) > Date.parse(evaluado_en);
      approvalValid =
        apr.estado === "aprobada" &&
        apr.decision?.resultado === "aprobar" &&
        apr.propuesta_id === propuesta.propuesta_id &&
        apr.hash_propuesta === hashPropuesta &&
        notExpired;
    }

    const recordMotivo = (motivo: MotivoDecision, effect: ResultadoDecision): void => {
      if (isPostApproval && approvalValid && motivo.clase === "requiere_aprobacion") {
        motivos.push({
          ...motivo,
          cubierto_por_aprobacion: true,
        });
      } else {
        motivos.push(motivo);
      }
      resultadoMotor = maxSeverity(resultadoMotor, effect);
    };

    // 1. Tipo de operación soportado
    if (!SUPPORTED_PROPOSAL_TYPES.has(propuesta.tipo)) {
      recordMotivo(
        {
          codigo: "tipo_no_soportado",
          clase: "bloqueo_duro",
          detalle: `Tipo de operacion '${String(propuesta.tipo)}' no soportado.`,
        },
        "BLOQUEAR"
      );
    }

    // 2. Estado de billetera (bloqueo duro)
    if (saldo.estado_billetera === "congelada") {
      recordMotivo(
        {
          codigo: "billetera_congelada",
          clase: "bloqueo_duro",
          detalle: "La billetera se encuentra congelada y no admite operaciones.",
        },
        "BLOQUEAR"
      );
    }

    // 3. Saldo disponible (bloqueo duro: sin crédito)
    const unidadesPropuesta = propuesta.monto.unidades_menores;
    if (isBalanceDebitOperation(propuesta.tipo) && unidadesPropuesta > saldo.disponible) {
      recordMotivo(
        {
          codigo: "saldo_insuficiente",
          clase: "bloqueo_duro",
          detalle: `Disponible ${saldo.disponible} menor que el monto ${unidadesPropuesta} (unidades menores ${propuesta.monto.moneda}).`,
        },
        "BLOQUEAR"
      );
    }

    // 4. Categorías prohibidas innegociables y divisas/cripto para menores de 16 (bloqueos duros)
    const blockedCategoryRule = politica.reglas.find(
      (r) =>
        r.activa &&
        r.tipo === "categorias_bloqueadas" &&
        r.valores.includes(propuesta.categoria)
    );

    if (HARD_PROHIBITED_CATEGORIES.has(propuesta.categoria) || blockedCategoryRule) {
      recordMotivo(
        {
          codigo: "categoria_prohibida",
          clase: HARD_PROHIBITED_CATEGORIES.has(propuesta.categoria)
            ? "bloqueo_duro"
            : "bloqueo_regla",
          ...(blockedCategoryRule ? { regla_id: blockedCategoryRule.regla_id } : {}),
          detalle: `La categoria '${propuesta.categoria}' esta bloqueada para la billetera.`,
        },
        "BLOQUEAR"
      );
    }

    if (
      (propuesta.categoria === "divisas" || propuesta.categoria === "cripto") &&
      isUnder16(input.edad_menor)
    ) {
      recordMotivo(
        {
          codigo: "divisas_cripto_menor_16",
          clase: "bloqueo_duro",
          detalle: "Operaciones con divisas o cripto estan prohibidas para menores de 16 anos.",
        },
        "BLOQUEAR"
      );
    }

    // 5. Evaluación de todas las reglas activas de la política sin cortocircuito
    const localTime = getLocalTimeInZone(evaluado_en, politica.zona_horaria);

    for (const regla of politica.reglas) {
      if (!regla.activa) continue;

      switch (regla.tipo) {
        case "limite_transaccion": {
          assertRuleAmountMatchesPolicy(regla.max, politica, regla.regla_id);
          // Estricto '>' para que una compra exactamente en el umbral sea PERMITIR y justo por encima dispare la regla
          if (isSpendingOperation(propuesta.tipo) && unidadesPropuesta > regla.max.unidades_menores) {
            if (regla.accion === "bloquear") {
              recordMotivo(
                {
                  codigo: "limite_transaccion_excedido",
                  clase: "bloqueo_regla",
                  regla_id: regla.regla_id,
                  detalle: `Monto ${unidadesPropuesta} excede el limite por transaccion ${regla.max.unidades_menores} (unidades menores ${regla.max.moneda}).`,
                },
                "BLOQUEAR"
              );
            } else {
              recordMotivo(
                {
                  codigo: "umbral_aprobacion_superado",
                  clase: "requiere_aprobacion",
                  regla_id: regla.regla_id,
                  detalle: isPostApproval
                    ? resultadoMotor === "BLOQUEAR"
                      ? "Cubierto por la aprobacion, pero no basta frente al bloqueo."
                      : "Sigue sobre el umbral."
                    : `Monto ${unidadesPropuesta} supera el umbral ${regla.max.unidades_menores} (unidades menores ${regla.max.moneda}).`,
                },
                "PEDIR_APROBACION"
              );
            }
          }
          break;
        }

        case "limite_diario":
        case "limite_semanal":
        case "limite_mensual": {
          // OQ-3: Un límite por período cuenta gastado confirmado + reservado; no cuentan ahorros ni mesadas
          assertRuleAmountMatchesPolicy(regla.max, politica, regla.regla_id);
          const periodoTipo =
            regla.tipo === "limite_diario"
              ? "dia"
              : regla.tipo === "limite_semanal"
                ? "semana"
                : "mes";
          // Cada límite activo exige su período vigente en el saldo: sin él, el acumulado sería 0.
          const periodo = saldo.periodos.find((p) => p.tipo === periodoTipo);
          if (
            !periodo ||
            !(Date.parse(periodo.desde) <= evaluadoMs && evaluadoMs < Date.parse(periodo.hasta))
          ) {
            throw new Error(`El saldo no trae el período ${periodoTipo} vigente para la regla ${regla.regla_id}`);
          }
          if (!isSpendingOperation(propuesta.tipo)) break;
          const acumuladoActual = periodo.gastado + periodo.reservado;
          const tope = regla.max.unidades_menores;

          if (acumuladoActual + unidadesPropuesta > tope) {
            if (regla.accion === "bloquear") {
              recordMotivo(
                {
                  codigo: "limite_periodo_excedido",
                  clase: "bloqueo_regla",
                  regla_id: regla.regla_id,
                  detalle: `Acumulado ${acumuladoActual} + monto ${unidadesPropuesta} supera el limite ${periodoTipo} ${tope}.`,
                },
                "BLOQUEAR"
              );
            } else {
              recordMotivo(
                {
                  codigo: "limite_periodo_excedido",
                  clase: "requiere_aprobacion",
                  regla_id: regla.regla_id,
                  detalle: `Acumulado ${acumuladoActual} + monto ${unidadesPropuesta} requiere aprobacion por limite ${periodoTipo} ${tope}.`,
                },
                "PEDIR_APROBACION"
              );
            }
          }
          break;
        }

        case "categorias_permitidas": {
          if (isSpendingOperation(propuesta.tipo) && !regla.valores.includes(propuesta.categoria)) {
            recordMotivo(
              {
                codigo: "categoria_no_permitida",
                clase: "requiere_aprobacion",
                regla_id: regla.regla_id,
                detalle: `La categoria '${propuesta.categoria}' no figura en la lista de categorias permitidas sin aprobacion.`,
              },
              "PEDIR_APROBACION"
            );
          }
          break;
        }

        case "comercios_bloqueados": {
          if (propuesta.comercio) {
            const blockedSet = new Set(regla.valores.map(normalizeMerchantKey));
            const mchId = propuesta.comercio.id ? normalizeMerchantKey(propuesta.comercio.id) : null;
            const mchName = normalizeMerchantKey(propuesta.comercio.nombre);
            if ((mchId && blockedSet.has(mchId)) || blockedSet.has(mchName)) {
              recordMotivo(
                {
                  codigo: "comercio_bloqueado",
                  clase: "bloqueo_regla",
                  regla_id: regla.regla_id,
                  detalle: `El comercio '${propuesta.comercio.id ?? propuesta.comercio.nombre}' se encuentra bloqueado por la politica parental.`,
                },
                "BLOQUEAR"
              );
            }
          }
          break;
        }

        case "contactos_p2p_aprobados": {
          if (propuesta.tipo === "transferencia_p2p") {
            const contactoId = propuesta.contraparte?.contacto_id;
            if (!contactoId || !regla.valores.includes(contactoId)) {
              recordMotivo(
                {
                  codigo: "p2p_contacto_no_aprobado",
                  clase: "bloqueo_regla",
                  regla_id: regla.regla_id,
                  detalle: `El destinatario '${contactoId ?? "desconocido"}' no pertenece a la agenda P2P aprobada.`,
                },
                "BLOQUEAR"
              );
            }
          }
          break;
        }

        case "horario_bloqueado": {
          if (
            isSpendingOperation(propuesta.tipo) &&
            isTimeWithinBlockedWindow(localTime.minutesOfDay, regla.desde, regla.hasta)
          ) {
            recordMotivo(
              {
                codigo: "horario_bloqueado",
                clase: "bloqueo_regla",
                regla_id: regla.regla_id,
                detalle: `Hora local ${localTime.hhmm} (${politica.zona_horaria}) dentro de la franja bloqueada ${regla.desde}-${regla.hasta}.`,
              },
              "BLOQUEAR"
            );
          }
          break;
        }

        case "categorias_bloqueadas":
        case "ahorro_automatico":
          break;

        default: {
          // Un tipo de regla desconocido nunca se ignora: el motor falla en cerrado.
          const desconocida: never = regla;
          throw new Error(`Tipo de regla no soportado: ${String((desconocida as { tipo?: unknown }).tipo)}`);
        }
      }
    }

    // 6. Reglas estructurales por tipo y tramo de edad
    if (propuesta.tipo === "suscripcion") {
      recordMotivo(
        {
          codigo: "suscripcion_nueva",
          clase: "requiere_aprobacion",
          detalle: "Toda suscripcion recurrente nueva requiere aprobacion parental.",
        },
        "PEDIR_APROBACION"
      );
    }

    if (politica.plantilla_edad === "6_9" && isSpendingOperation(propuesta.tipo)) {
      recordMotivo(
        {
          codigo: "aprobacion_obligatoria_por_edad",
          clase: "requiere_aprobacion",
          detalle: "El tramo de edad 6_9 requiere aprobacion parental obligatoria para gastos.",
        },
        "PEDIR_APROBACION"
      );
    }

    if (motivos.length === 0) {
      motivos.push({
        codigo: "cumple_reglas",
        clase: "informativo",
        detalle:
          propuesta.origen === "cobro"
            ? "El motor de reglas no encontro incumplimientos."
            : "Monto bajo el umbral, categoria permitida, horario habilitado, saldo suficiente.",
      });
    }

    // 7. Evaluación determinista de riesgo
    // El contexto va primero: no puede pisar la propuesta, la política ni la hora de evaluación.
    // Si falta, el detector lo trata como dato inválido y degrada a riesgo medio.
    const riskEval = evaluateRiskSignals({
      ...((input.riesgo_contexto ?? {}) as Omit<RiskDetectionContext, "propuesta" | "politica" | "evaluado_en">),
      propuesta,
      politica,
      evaluado_en,
    });

    const resultadoRiesgo = riskEval.resultado_riesgo;
    if (resultadoRiesgo === "BLOQUEAR") {
      motivos.push({
        codigo: "riesgo_alto",
        clase: "riesgo",
        detalle: `Score ${riskEval.riesgo.score} con ${describeSignalCount(riskEval.riesgo.senales.length)}.`,
      });
    } else if (resultadoRiesgo === "PEDIR_APROBACION") {
      const motivoRiesgoMedio: MotivoDecision = {
        codigo: "riesgo_medio",
        clase: "riesgo",
        detalle: riskEval.degrado_por_error
          ? "Degradacion preventiva a riesgo medio por fallo del detector."
          : `Score ${riskEval.riesgo.score} de nivel medio requiere aprobacion parental.`,
      };
      if (isPostApproval && approvalValid && !riskEval.degrado_por_error) {
        motivoRiesgoMedio.cubierto_por_aprobacion = true;
      }
      motivos.push(motivoRiesgoMedio);
    }

    // 8. Combinación de resultado_motor y resultado_riesgo según momento (D17: decision_sugerida_pombo se ignora)
    let resultadoFinal: ResultadoDecision;
    const accionesSet = new Set<AccionDecision>(riskEval.acciones);

    // D16: La revisión de un cobro por Pombo solo puede agregar revision_padres, nunca cambia resultado_final
    if (propuesta.origen === "cobro" && input.revision_cobro_pombo?.es_sospechoso === true) {
      accionesSet.add("revision_padres");
    }

    if (!isPostApproval) {
      resultadoFinal = maxSeverity(resultadoMotor, resultadoRiesgo);
    } else {
      const hasHardOrRuleBlock =
        resultadoMotor === "BLOQUEAR" ||
        resultadoRiesgo === "BLOQUEAR" ||
        !approvalValid ||
        riskEval.degrado_por_error;

      if (hasHardOrRuleBlock) {
        resultadoFinal = "BLOQUEAR";
        if (resultadoMotor !== "BLOQUEAR" && resultadoRiesgo !== "BLOQUEAR") {
          resultadoMotor = "BLOQUEAR";
        }
        accionesSet.add("alertar_ambos");
      } else {
        resultadoFinal = "PERMITIR";
      }
    }

    const ttlAprobacionSegundos =
      resultadoFinal === "PEDIR_APROBACION"
        ? input.ttl_aprobacion_segundos ?? DEFAULT_APPROVAL_TTL_SECONDS
        : null;

    const decision: Decision = {
      schema_version: "1.1.0",
      decision_id: input.decision_id,
      propuesta_id: propuesta.propuesta_id,
      hash_propuesta: hashPropuesta,
      momento,
      resultado_motor: resultadoMotor,
      resultado_riesgo: resultadoRiesgo,
      resultado_final: resultadoFinal,
      motivos,
      riesgo: riskEval.riesgo,
      acciones: [...accionesSet],
      version_reglas: politica.version,
      saldo_version: saldo.version,
      ttl_aprobacion_segundos: ttlAprobacionSegundos,
      aprobacion_id: resolvedAprobacionId,
      evaluado_en,
    };

    if (input.contracts) {
      input.contracts.assertValid("decision", decision);
    }

    return decision;
  } catch {
    const fallback = buildFailClosedDecision(input);
    if (input?.contracts) {
      input.contracts.assertValid("decision", fallback);
    }
    return fallback;
  }
}
