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
 *
 * La conversión es decimal, no de coma flotante: se parte de la representación
 * decimal más corta del number (la misma que escribió Pombo en el JSON) y se
 * cuentan sus decimales. Así 1234567.89 con exponente 2 da 123456789, cuando
 * `1234567.89 * 100` da 123456788.99999999 y una tolerancia absoluta lo
 * rechazaba por error.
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
  const decimal = aDecimalExacto(montoMayor);
  if (decimal === null) {
    return null;
  }
  // Los ceros finales no cuentan como decimales (45.50 es 45.5).
  const fraccion = decimal.fraccion.replace(/0+$/, "");
  // Más decimales que el exponente (p. ej. 12.000000001 con exp 2): no cae en la
  // rejilla y falla cerrado, como pide el contrato.
  if (fraccion.length > exponente) {
    return null;
  }
  const unidades = BigInt(`${decimal.entero}${fraccion.padEnd(exponente, "0")}`);
  if (unidades <= 0n || unidades > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(unidades);
}

/**
 * Descompone un number positivo en parte entera y fraccionaria como cadenas
 * decimales, a partir de `String(n)` (la representación más corta que vuelve al
 * mismo number), resolviendo también la notación exponencial (1e-7, 1e+21).
 */
function aDecimalExacto(n: number): { entero: string; fraccion: string } | null {
  const coincide = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/i.exec(String(n));
  if (!coincide) {
    return null;
  }
  const digitos = `${coincide[1]}${coincide[2] ?? ""}`;
  const posicionPunto = coincide[1].length + Number(coincide[3] ?? 0);
  if (posicionPunto <= 0) {
    return { entero: "0", fraccion: `${"0".repeat(-posicionPunto)}${digitos}` };
  }
  if (posicionPunto >= digitos.length) {
    return { entero: `${digitos}${"0".repeat(posicionPunto - digitos.length)}`, fraccion: "" };
  }
  return { entero: digitos.slice(0, posicionPunto), fraccion: digitos.slice(posicionPunto) };
}

/** Moneda y exponente de la billetera en la que se expresa la solicitud. */
export interface BilleteraSolicitud {
  readonly billetera_id: string;
  readonly moneda: string;
  readonly exponente: number;
}

/**
 * Modo de pago real de prueba en COP (demo P2P): el único destino admitido es
 * la tienda de prueba y el importe no puede superar el máximo por pago.
 */
export interface DemoRealSolicitud {
  readonly contacto_id: string;
  readonly nombre: string;
  readonly max_payment: number;
}

/**
 * Cuerpo exacto que el frontend envía a POST /solicitudes cuando el niño
 * confirma lo que Pombo entendió. No lleva idempotency_key: la genera el
 * cliente al confirmar. Pombo sugiere; el motor de reglas decide al recibirlo.
 */
export interface SolicitudSugerida {
  readonly billetera_id: string;
  readonly tipo: "compra" | "suscripcion" | "transferencia_p2p";
  readonly monto: Monto;
  readonly categoria: Categoria;
  readonly recurrente: boolean;
  readonly comercio?: { readonly nombre: string };
  readonly contraparte?: { readonly contacto_id: string; readonly nombre?: string };
  readonly contexto?: { readonly solicitud_nino: string };
}

/** Sugerencia armada y, si corresponde, por qué no se puede enviar tal cual. */
export interface ResultadoSolicitudSugerida {
  readonly solicitud: SolicitudSugerida;
  /** `supera_maximo_demo`: el importe excede el máximo por pago de la demo real. */
  readonly aviso: { readonly codigo: "supera_maximo_demo"; readonly max_payment: number } | null;
}

/** Campos de la propuesta de Pombo ya traducidos a la moneda de la billetera. */
interface CamposTraducidos {
  readonly tipo: "compra" | "suscripcion" | "transferencia_p2p";
  readonly recurrente: boolean;
  readonly monto: Monto;
  readonly categoria: Categoria;
  readonly comercio?: { nombre: string };
  readonly contraparte?: { contacto_id: string; nombre?: string };
}

/**
 * Traducción compartida por la propuesta del contrato y la solicitud sugerida:
 * monto exacto en unidades menores, tipo, recurrencia, comercio y contraparte.
 * Falla cerrado con una causa tipada.
 */
function traducirCamposPombo(
  propuestaPombo: NonNullable<PomboOutput["propuesta"]>,
  moneda: string,
  exponente: number
): CamposTraducidos | ResultadoPropuestaInvalida {
  const unidadesMenores = convertirMontoAUnidadesMenores(propuestaPombo.monto, exponente);
  if (unidadesMenores === null) {
    return {
      clase: "propuesta_invalida",
      codigo: "monto_invalido",
      motivo:
        "El monto es ambiguo o inválido para la moneda y el exponente de la billetera (falla cerrado).",
    };
  }
  const tipo = propuestaPombo.tipo ?? "compra";
  const base = {
    tipo,
    recurrente: propuestaPombo.recurrente ?? tipo === "suscripcion",
    monto: { unidades_menores: unidadesMenores, exponente, moneda },
    categoria: propuestaPombo.categoria as Categoria,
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
    return {
      ...base,
      contraparte: {
        contacto_id: propuestaPombo.contraparte.contacto_id,
        ...(propuestaPombo.contraparte.nombre ? { nombre: propuestaPombo.contraparte.nombre } : {}),
      },
    };
  }
  if (propuestaPombo.comercio !== null && propuestaPombo.comercio !== undefined) {
    const nombreComercio = propuestaPombo.comercio.trim();
    if (nombreComercio.length === 0) {
      return {
        clase: "propuesta_invalida",
        codigo: "comercio_vacio",
        motivo: "El comercio informado está vacío (falla cerrado).",
      };
    }
    return { ...base, comercio: { nombre: nombreComercio } };
  }
  return base;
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
   * Arma el cuerpo de POST /solicitudes a partir de lo que Pombo entendió, para
   * que el niño lo confirme antes de enviarlo. No evalúa reglas ni crea nada: al
   * enviarse, la solicitud pasa por el orquestador y el motor decide.
   *
   * Devuelve null (sin sugerencia) con las mismas reglas que `procesarPropuesta`:
   * salida fuera de esquema, sugerencia que pide datos/informa/rechaza, propuesta
   * null, o una propuesta que no se puede traducir (monto ambiguo, p2p sin
   * contraparte, comercio vacío).
   *
   * En la demo de pago real (COP), el único destino posible es la tienda de
   * prueba: la sugerencia se vuelve una transferencia P2P a ese contacto, con la
   * misma forma que arma el formulario de pago real de Kids. Si el importe supera
   * el máximo por pago, se devuelve igual pero con `aviso`, para mostrarlo y no
   * permitir el envío.
   */
  public sugerirSolicitud(
    salida: PomboOutput,
    billetera: BilleteraSolicitud,
    demoReal: DemoRealSolicitud | null = null
  ): ResultadoSolicitudSugerida | null {
    if (!this.contracts.validate("pombo-output", salida).valid) {
      return null;
    }
    if (SUGERENCIAS_SIN_OPERACION.has(salida.decision_sugerida) || salida.propuesta === null) {
      return null;
    }
    // Si Pombo lo marcó como sospechoso o sugiere bloquear, no se ofrece un atajo para enviarlo:
    // POST /solicitudes no conoce esa señal y se perdería el escalamiento a revisión de los padres (D16).
    if (salida.decision_sugerida === "BLOQUEAR" || salida.alerta_riesgo.es_sospechoso) {
      return null;
    }
    // El concepto lo redactó Pombo; es texto no confiable que solo se muestra escapado.
    const concepto = salida.propuesta.concepto.trim();
    const contexto = concepto ? { contexto: { solicitud_nino: concepto } } : {};

    if (demoReal) {
      // La tienda de prueba es el único destino que acepta la demo P2P; el tipo
      // y el comercio que haya imaginado Pombo no aplican.
      const campos = traducirCamposPombo(
        { ...salida.propuesta, tipo: "compra", comercio: null, contraparte: undefined },
        billetera.moneda,
        billetera.exponente
      );
      if ("codigo" in campos) {
        return null;
      }
      const solicitud: SolicitudSugerida = {
        billetera_id: billetera.billetera_id,
        tipo: "transferencia_p2p",
        monto: campos.monto,
        categoria: "otros",
        recurrente: false,
        contraparte: { contacto_id: demoReal.contacto_id, nombre: demoReal.nombre },
        ...contexto,
      };
      const supera = campos.monto.unidades_menores > demoReal.max_payment;
      return {
        solicitud,
        aviso: supera ? { codigo: "supera_maximo_demo", max_payment: demoReal.max_payment } : null,
      };
    }

    const campos = traducirCamposPombo(salida.propuesta, billetera.moneda, billetera.exponente);
    if ("codigo" in campos) {
      return null;
    }
    return {
      solicitud: {
        billetera_id: billetera.billetera_id,
        tipo: campos.tipo,
        monto: campos.monto,
        categoria: campos.categoria,
        recurrente: campos.recurrente,
        ...(campos.comercio ? { comercio: campos.comercio } : {}),
        ...(campos.contraparte ? { contraparte: campos.contraparte } : {}),
        ...contexto,
      },
      aviso: null,
    };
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
    const campos = traducirCamposPombo(propuestaPombo, politica.moneda, politica.exponente);
    if ("codigo" in campos) {
      return campos;
    }

    const propuesta: Propuesta = {
      schema_version: "1.1.0",
      propuesta_id: ctx.propuesta_id,
      idempotency_key: ctx.idempotency_key,
      familia_id: ctx.familia_id,
      billetera_id: ctx.billetera_id,
      origen: ctx.origen ?? "nino",
      tipo: campos.tipo,
      solicitada_por: ctx.solicitada_por,
      monto: campos.monto,
      categoria: campos.categoria,
      recurrente: campos.recurrente,
      creada_en: ctx.creada_en,
      contexto: { solicitud_nino: propuestaPombo.concepto },
      // comercio y contraparte: p2p lleva contraparte y no lleva comercio.
      ...(campos.contraparte ? { contraparte: campos.contraparte } : {}),
      ...(campos.comercio ? { comercio: campos.comercio } : {}),
    };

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
