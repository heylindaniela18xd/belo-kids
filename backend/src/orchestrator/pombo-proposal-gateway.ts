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
import { evaluateProposalDecision } from "../rules/engine.ts";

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
  readonly motivo: string;
}

/** La propuesta se convirtió y pasó por el motor; aquí está la decisión y la propuesta emitida. */
export interface ResultadoEvaluado {
  readonly clase: "evaluado";
  readonly propuesta: Propuesta;
  readonly decision: Decision;
}

export type ResultadoPropuesta =
  | ResultadoSinOperacion
  | ResultadoPropuestaInvalida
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
  // Debe caer exactamente en la rejilla (tolerancia mínima por coma flotante).
  if (Math.abs(escalado - redondeado) > 1e-6) {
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
    if (SUGERENCIAS_SIN_OPERACION.has(salida.decision_sugerida) || salida.propuesta === null) {
      return {
        clase: "sin_operacion",
        decision_sugerida: salida.decision_sugerida,
        datos_faltantes: [...salida.datos_faltantes],
      };
    }

    const propuesta = this.convertirPropuesta(salida.propuesta, politica, ctx);
    if (!propuesta) {
      return {
        clase: "propuesta_invalida",
        motivo:
          "El monto de la propuesta es ambiguo o inválido para la moneda y el exponente de la billetera.",
      };
    }

    // TODA propuesta pasa por el motor, aunque Pombo haya sugerido PERMITIR.
    // decision_sugerida_pombo se pasa solo para trazabilidad; el motor no la lee.
    const decision = evaluateProposalDecision({
      decision_id: ctx.decision_id,
      propuesta,
      politica,
      saldo,
      momento: "evaluacion_inicial",
      edad_menor: ctx.edad_menor,
      evaluado_en: ctx.evaluado_en,
      decision_sugerida_pombo: salida.decision_sugerida,
      contracts: this.contracts,
    });

    return { clase: "evaluado", propuesta, decision };
  }

  /**
   * Arma la Propuesta del contrato a partir de la propuesta de Pombo y el
   * contexto del backend. Devuelve null si el monto no se puede convertir de
   * forma exacta. Valida el resultado contra el esquema `propuesta`.
   */
  private convertirPropuesta(
    propuestaPombo: NonNullable<PomboOutput["propuesta"]>,
    politica: Politica,
    ctx: ContextoBackendPropuesta
  ): Propuesta | null {
    const unidadesMenores = convertirMontoAUnidadesMenores(
      propuestaPombo.monto,
      politica.exponente
    );
    if (unidadesMenores === null) {
      return null;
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
      origen: "nino",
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
        return null; // p2p sin contraparte es inválida; falla cerrado.
      }
      propuesta.contraparte = {
        contacto_id: propuestaPombo.contraparte.contacto_id,
        ...(propuestaPombo.contraparte.nombre ? { nombre: propuestaPombo.contraparte.nombre } : {}),
      };
    } else if (propuestaPombo.comercio) {
      propuesta.comercio = { nombre: propuestaPombo.comercio };
    }

    // Validación estricta contra el contrato: un resultado fuera de esquema no sale.
    const validacion = this.contracts.validate("propuesta", propuesta);
    if (!validacion.valid) {
      return null;
    }
    return propuesta;
  }
}
