import type { ContractRegistry } from "../contracts/registry.ts";
import type {
  Actor,
  Categoria,
  Decision,
  Monto,
  Politica,
  PomboOutput,
  Propuesta,
  Saldo,
} from "../contracts/types.ts";
import { evaluateProposalDecision, type EvaluateProposalDecisionInput } from "../rules/engine.ts";

/** Contexto de riesgo que el backend arma y pasa al motor (historial, comercios y contactos conocidos). */
export type RiesgoContextoBackend = NonNullable<EvaluateProposalDecisionInput["riesgo_contexto"]>;

/**
 * Pasarela de propuesta de Pombo hacia el motor de reglas (BK-37, de BK-38).
 *
 * Reglas del ticket que impone esta pasarela:
 *  - PEDIR_DATOS, INFORMATIVA y RECHAZAR_FUERA_DE_ALCANCE (o una propuesta null)
 *    NO crean operación: se devuelve "sin_operacion".
 *  - Solo una propuesta validada se convierte al contrato `propuesta`. El backend
 *    completa identificadores, origen, actor, hora e idempotencia; Pombo no.
 *  - El monto se convierte EXACTAMENTE a unidades menores con la moneda y el
 *    exponente de la billetera. Un monto ambiguo o inválido falla cerrado (no se
 *    crea operación), nunca se redondea a ciegas.
 *  - TODA propuesta pasa por el motor de reglas (BK-10), aunque Pombo sugiera
 *    PERMITIR. `decision_sugerida` solo se audita; el motor decide.
 */

/** La sugerencia de Pombo no crea operación (pide datos, informa o rechaza). */
export interface ResultadoSinOperacion {
  readonly clase: "sin_operacion";
  readonly decision_sugerida: PomboOutput["decision_sugerida"];
  readonly datos_faltantes: ReadonlyArray<string>;
}

/** La propuesta era inválida/ambigua: falla cerrado, sin operación ni decisión. */
export interface ResultadoPropuestaInvalida {
  readonly clase: "propuesta_invalida";
  /** Código estable de la causa (no solo "monto"): orienta al orquestador y a las pruebas. */
  readonly codigo:
    | "salida_fuera_de_esquema"
    | "monto_invalido"
    | "categoria_invalida"
    | "p2p_sin_contraparte"
    | "comercio_vacio"
    | "fuera_de_esquema";
  readonly motivo: string;
}

/** La propuesta se convirtió y pasó por el motor; aquí está la decisión y la propuesta emitida. */
export interface ResultadoEvaluado {
  readonly clase: "evaluado";
  readonly propuesta: Propuesta;
  readonly decision: Decision;
}

/**
 * El motor cayó en su respaldo cerrado (`error_interno`): bloqueó de forma
 * preventiva, pero no es una evaluación real de reglas. Se distingue de
 * `evaluado` para que el orquestador no lo trate como una decisión de política.
 */
export interface ResultadoErrorInterno {
  readonly clase: "error_interno";
  readonly propuesta: Propuesta;
  readonly decision: Decision;
}

export type ResultadoPropuesta =
  | ResultadoSinOperacion
  | ResultadoPropuestaInvalida
  | ResultadoErrorInterno
  | ResultadoEvaluado;

/** Datos que el backend controla y completa (Pombo nunca los provee). */
export interface ContextoBackendPropuesta {
  readonly decision_id: string;
  readonly propuesta_id: string;
  readonly idempotency_key: string;
  readonly familia_id: string;
  readonly billetera_id: string;
  /** Quién originó el turno. Para un pedido del niño vía Pombo es el actor "hijo". */
  readonly solicitada_por: Actor;
  readonly creada_en: string;
  readonly evaluado_en: string;
  readonly edad_menor?: number;
  /**
   * Origen de la propuesta. `nino` cuando responde a un pedido del niño (por
   * defecto); `pombo` cuando es una sugerencia propia del agente (contrato 2.1).
   */
  readonly origen?: Propuesta["origen"];
  /**
   * Contexto de riesgo que arma el backend (historial reciente, comercios y
   * contactos conocidos, etc.). Sin él, el detector degrada a riesgo medio y
   * toda propuesta termina en PEDIR_APROBACION. El backend lo provee; Pombo no.
   */
  readonly riesgo_contexto?: RiesgoContextoBackend;
}

/** Las decisiones sugeridas que, por contrato, no crean operación. */
const SUGERENCIAS_SIN_OPERACION = new Set<PomboOutput["decision_sugerida"]>([
  "PEDIR_DATOS",
  "INFORMATIVA",
  "RECHAZAR_FUERA_DE_ALCANCE",
]);

/**
 * Convierte un monto en unidades mayores (number de Pombo) a unidades menores
 * enteras, de forma exacta para el exponente dado. Devuelve null si el monto no
 * es finito, no es positivo, o no cae exactamente en la rejilla del exponente
 * (p. ej. $12.345 con exponente 2): en esos casos la propuesta falla cerrado.
 */
export function convertirMontoAUnidadesMenores(
  montoMayor: number,
  exponente: number
): number | null {
  if (typeof montoMayor !== "number" || !Number.isFinite(montoMayor) || montoMayor <= 0) {
    return null;
  }
  if (!Number.isInteger(exponente) || exponente < 0 || exponente > 8) {
    return null;
  }
  const factor = 10 ** exponente;
  const escalado = montoMayor * factor;
  const redondeado = Math.round(escalado);
  // Debe caer exactamente en la rejilla del exponente. La tolerancia solo absorbe
  // el ruido de coma flotante (hasta ~1e-12 en los montos del dominio); un valor
  // con más decimales que el exponente (p. ej. 12.000000001 con exp 2, error ~1e-7)
  // NO entra y falla cerrado, como pide el contrato.
  if (Math.abs(escalado - redondeado) > 1e-9) {
    return null;
  }
  if (!Number.isSafeInteger(redondeado) || redondeado <= 0) {
    return null;
  }
  return redondeado;
}

export class PomboProposalGateway {
  private readonly contracts: ContractRegistry;

  constructor(contracts: ContractRegistry) {
    this.contracts = contracts;
  }

  /**
   * Procesa la salida de Pombo. Si sugiere pedir datos, informar o rechazar (o
   * no trae propuesta), no crea operación. Si trae propuesta, la convierte al
   * contrato y SIEMPRE la pasa por el motor de reglas.
   */
  public procesarPropuesta(
    salida: PomboOutput,
    politica: Politica,
    saldo: Saldo,
    ctx: ContextoBackendPropuesta
  ): ResultadoPropuesta {
    // Contrato 04-contratos.md punto 3: la salida de Pombo se valida contra su
    // esquema ANTES de traducirla. Una salida fuera de esquema no crea operación.
    const validacionSalida = this.contracts.validate("pombo-output", salida);
    if (!validacionSalida.valid) {
      return {
        clase: "propuesta_invalida",
        codigo: "salida_fuera_de_esquema",
        motivo: "La salida de Pombo no cumple el esquema pombo-output y se descarta (falla cerrado).",
      };
    }

    if (SUGERENCIAS_SIN_OPERACION.has(salida.decision_sugerida) || salida.propuesta === null) {
      return {
        clase: "sin_operacion",
        decision_sugerida: salida.decision_sugerida,
        datos_faltantes: [...salida.datos_faltantes],
      };
    }

    const conversion = this.convertirPropuesta(salida.propuesta, politica, ctx);
    if ("codigo" in conversion) {
      return conversion;
    }
    const propuesta = conversion.propuesta;

    // TODA propuesta pasa por el motor, aunque Pombo haya sugerido PERMITIR.
    // decision_sugerida_pombo se pasa solo para trazabilidad; el motor no la lee.
    // riesgo_contexto lo arma el backend; sin él, el detector degrada a riesgo medio.
    const decisionMotor = evaluateProposalDecision({
      decision_id: ctx.decision_id,
      propuesta,
      politica,
      saldo,
      momento: "evaluacion_inicial",
      edad_menor: ctx.edad_menor,
      evaluado_en: ctx.evaluado_en,
      decision_sugerida_pombo: salida.decision_sugerida,
      riesgo_contexto: ctx.riesgo_contexto,
      contracts: this.contracts,
    });

    // Contrato 2.1 (D16): `alerta_riesgo.es_sospechoso` solo puede escalar.
    // Si es verdadero, se agrega `revision_padres` SIN cambiar resultado_final.
    const decision = this.aplicarEscalamientoSospecha(
      decisionMotor,
      salida.alerta_riesgo.es_sospechoso
    );

    // Distingue un respaldo cerrado del motor (error_interno) de una evaluación real.
    const esErrorInterno = decision.motivos.some((m) => m.codigo === "error_interno");
    if (esErrorInterno) {
      return { clase: "error_interno", propuesta, decision };
    }

    return { clase: "evaluado", propuesta, decision };
  }

  /**
   * Agrega la acción `revision_padres` cuando Pombo marca la propuesta como
   * sospechosa (contrato 2.1 / D16). Solo escala: no cambia `resultado_final`,
   * `resultado_motor` ni el riesgo. Revalida la decisión contra el esquema.
   */
  private aplicarEscalamientoSospecha(decision: Decision, esSospechoso: boolean): Decision {
    if (!esSospechoso || decision.acciones.includes("revision_padres")) {
      return decision;
    }
    const escalada: Decision = {
      ...decision,
      acciones: [...decision.acciones, "revision_padres"],
    };
    this.contracts.assertValid("decision", escalada);
    return escalada;
  }

  /**
   * Arma la Propuesta del contrato a partir de la propuesta de Pombo y el
   * contexto del backend. Devuelve la propuesta o una causa tipada de invalidez
   * (falla cerrado). Valida el resultado contra el esquema `propuesta`.
   */
  private convertirPropuesta(
    propuestaPombo: NonNullable<PomboOutput["propuesta"]>,
    politica: Politica,
    ctx: ContextoBackendPropuesta
  ): { propuesta: Propuesta } | ResultadoPropuestaInvalida {
    const unidadesMenores = convertirMontoAUnidadesMenores(
      propuestaPombo.monto,
      politica.exponente
    );
    if (unidadesMenores === null) {
      return {
        clase: "propuesta_invalida",
        codigo: "monto_invalido",
        motivo:
          "El monto es ambiguo o inválido para la moneda y el exponente de la billetera (falla cerrado).",
      };
    }

    const tipo = propuestaPombo.tipo ?? "compra";
    const recurrente = propuestaPombo.recurrente ?? tipo === "suscripcion";
    const monto: Monto = {
      unidades_menores: unidadesMenores,
      exponente: politica.exponente,
      moneda: politica.moneda,
    };

    const propuesta: Propuesta = {
      schema_version: "1.1.0",
      propuesta_id: ctx.propuesta_id,
      idempotency_key: ctx.idempotency_key,
      familia_id: ctx.familia_id,
      billetera_id: ctx.billetera_id,
      origen: ctx.origen ?? "nino",
      tipo,
      solicitada_por: ctx.solicitada_por,
      monto,
      categoria: propuestaPombo.categoria as Categoria,
      recurrente,
      creada_en: ctx.creada_en,
      contexto: { solicitud_nino: propuestaPombo.concepto },
    };

    // comercio y contraparte: p2p lleva contraparte y no lleva comercio.
    if (tipo === "transferencia_p2p") {
      if (!propuestaPombo.contraparte) {
        return {
          clase: "propuesta_invalida",
          codigo: "p2p_sin_contraparte",
          motivo: "Una transferencia P2P sin contraparte es inválida (falla cerrado).",
        };
      }
      propuesta.contraparte = {
        contacto_id: propuestaPombo.contraparte.contacto_id,
        ...(propuestaPombo.contraparte.nombre ? { nombre: propuestaPombo.contraparte.nombre } : {}),
      };
    } else if (propuestaPombo.comercio !== null && propuestaPombo.comercio !== undefined) {
      const nombreComercio = propuestaPombo.comercio.trim();
      if (nombreComercio.length === 0) {
        return {
          clase: "propuesta_invalida",
          codigo: "comercio_vacio",
          motivo: "El comercio informado está vacío (falla cerrado).",
        };
      }
      propuesta.comercio = { nombre: nombreComercio };
    }

    // Validación estricta contra el contrato: un resultado fuera de esquema no sale.
    const validacion = this.contracts.validate("propuesta", propuesta);
    if (!validacion.valid) {
      return {
        clase: "propuesta_invalida",
        codigo: "fuera_de_esquema",
        motivo: "La propuesta traducida no cumple el esquema propuesta (falla cerrado).",
      };
    }
    return { propuesta };
  }
}
