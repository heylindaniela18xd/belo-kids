import type { Decision, EstadoPropuesta, Propuesta } from "../contracts/types.ts";
import type { EtapaPombo, ExplicacionContexto } from "../pombo/ports.ts";
import type { PomboRuntime, PomboTurnResult } from "../pombo/runtime.ts";

/**
 * Pasarela de explicación de resultados de Pombo (BK-37, de BK-39).
 *
 * Toma una decisión que el motor YA tomó y arma la explicación que Pombo redacta
 * para el niño y, si corresponde, para el tutor. Reglas del ticket:
 *  - Pombo copia solo hechos y cifras entregados por el backend (en `textos`);
 *    no inventa saldos, motivos ni resultados futuros.
 *  - La explicación NUNCA invoca el motor, la aprobación, la ejecución ni la
 *    gestión de tarjetas: esta pasarela solo llama a runtime.procesarTurno con
 *    una tarea de explicación. No tiene ninguna dependencia de escritura.
 *  - Una falla, un tiempo de espera o una salida inválida usa el respaldo local
 *    (lo garantiza el runtime) y no bloquea la transición de negocio: la
 *    decisión del motor ya está tomada antes de llamar aquí.
 */

/** Hormiguita = $1.000 (plan de evaluación OQ-18-5, resuelta). Solo para la voz cachorro. */
const VALOR_HORMIGUITA = 1000;

export interface ExplicacionSessionContext {
  readonly etapa_pombo: EtapaPombo;
  readonly nino: { readonly nombre: string; readonly edad: number };
  readonly tutor?: { readonly tratamiento: string };
  readonly estado_propuesta: EstadoPropuesta;
  /** Saldo disponible en unidades menores, si se quiere exponer al niño/tutor. */
  readonly saldo?: { readonly estado_billetera: "activa" | "congelada"; readonly disponible_unidades_menores: number };
}

/**
 * Formatea un monto en unidades menores a pesos con separador de miles, p. ej.
 * 1200000 (exp 2) -> "$12.000". TRUNCA los decimales a la unidad mayor (no
 * redondea): $12,50 -> "$12". El contrato de demo no usa centavos en los textos.
 */
export function formatearPesos(unidadesMenores: number, exponente: number): string {
  const factor = 10 ** exponente;
  const mayor = Math.trunc(unidadesMenores / factor);
  const conMiles = mayor.toLocaleString("es-AR", { useGrouping: true }).replace(/,/g, ".");
  return `$${conMiles}`;
}

/**
 * Formatea el monto para el niño según su etapa: cachorro en hormiguitas,
 * junior y urbano en pesos. Es la cifra que irá en `textos.monto`.
 * En cachorro, un monto positivo que no llega a una hormiguita no se muestra
 * como "0 hormiguitas"; se redondea hacia arriba a 1 para no esconder el gasto.
 */
export function formatearMontoNino(
  unidadesMenores: number,
  exponente: number,
  etapa: EtapaPombo
): string {
  if (etapa === "cachorro") {
    const pesos = unidadesMenores / 10 ** exponente;
    let hormiguitas = Math.round(pesos / VALOR_HORMIGUITA);
    if (hormiguitas === 0 && pesos > 0) {
      hormiguitas = 1; // nunca "0 hormiguitas" para un gasto real
    }
    return hormiguitas === 1 ? "1 hormiguita" : `${hormiguitas} hormiguitas`;
  }
  return formatearPesos(unidadesMenores, exponente);
}

/** Traduce el resultado del motor al estado de propuesta por defecto, si no se dio uno explícito. */
export function estadoDesdeDecision(decision: Decision): EstadoPropuesta {
  switch (decision.resultado_final) {
    case "PERMITIR":
      return "aprobada";
    case "PEDIR_APROBACION":
      return "pendiente_aprobacion";
    case "BLOQUEAR":
      return "bloqueada";
    default:
      return "en_evaluacion";
  }
}

/**
 * Estados de propuesta compatibles con cada resultado del motor. Evita explicar
 * como `ejecutada`/`aprobada` algo que el motor dejó en `PEDIR_APROBACION` o
 * `BLOQUEAR`. Una combinación fuera de esta tabla es un error de programación.
 */
const ESTADOS_COMPATIBLES: Record<Decision["resultado_final"], ReadonlySet<EstadoPropuesta>> = {
  PERMITIR: new Set<EstadoPropuesta>([
    "aprobada",
    "reservada",
    "ejecutando",
    "ejecutada",
    "fallida",
    "incierta",
  ]),
  PEDIR_APROBACION: new Set<EstadoPropuesta>([
    "en_evaluacion",
    "pendiente_aprobacion",
    "rechazada",
    "expirada",
    "cancelada",
  ]),
  BLOQUEAR: new Set<EstadoPropuesta>(["bloqueada", "rechazada", "cancelada"]),
};

/** Lanza si el estado a explicar no es coherente con la decisión del motor. */
export function assertEstadoCoherente(decision: Decision, estado: EstadoPropuesta): void {
  const permitidos = ESTADOS_COMPATIBLES[decision.resultado_final];
  if (!permitidos || !permitidos.has(estado)) {
    throw new Error(
      `estado_propuesta '${estado}' es incoherente con resultado_final '${decision.resultado_final}' del motor`
    );
  }
}

export class PomboExplanationGateway {
  private readonly runtime: PomboRuntime;

  constructor(runtime: PomboRuntime) {
    this.runtime = runtime;
  }

  /**
   * Construye el contexto de explicación a partir de la decisión del motor y la
   * propuesta emitida, formatea las cifras y pide a Pombo el texto. No evalúa,
   * no aprueba, no ejecuta: solo redacta.
   */
  public async explicarResultado(
    decision: Decision,
    propuesta: Propuesta,
    session: ExplicacionSessionContext
  ): Promise<PomboTurnResult> {
    const contexto = this.construirContexto(decision, propuesta, session);
    return this.runtime.procesarTurno(contexto);
  }

  /** Expuesto para pruebas: arma el ExplicacionContexto sin llamar a Pombo. */
  public construirContexto(
    decision: Decision,
    propuesta: Propuesta,
    session: ExplicacionSessionContext
  ): ExplicacionContexto {
    // El estado a explicar debe ser coherente con la decisión del motor:
    // no se explica como ejecutada/aprobada algo PEDIR_APROBACION o BLOQUEAR.
    assertEstadoCoherente(decision, session.estado_propuesta);

    const { exponente } = propuesta.monto;
    const montoNino = formatearMontoNino(propuesta.monto.unidades_menores, exponente, session.etapa_pombo);
    const montoPadre = formatearPesos(propuesta.monto.unidades_menores, exponente);

    const textos: { monto: string; monto_padre: string; [clave: string]: string } = {
      monto: montoNino,
      monto_padre: montoPadre,
    };
    if (decision.ttl_aprobacion_segundos && decision.ttl_aprobacion_segundos > 0) {
      const minutos = Math.round(decision.ttl_aprobacion_segundos / 60);
      textos.ttl = `${minutos} min`;
    }
    if (session.saldo) {
      textos.saldo_disponible = formatearMontoNino(
        session.saldo.disponible_unidades_menores,
        exponente,
        session.etapa_pombo
      );
      textos.saldo_disponible_padre = formatearPesos(session.saldo.disponible_unidades_menores, exponente);
    }

    const contexto: ExplicacionContexto = {
      tarea: "explicacion",
      etapa_pombo: session.etapa_pombo,
      nino: { nombre: session.nino.nombre, edad: session.nino.edad },
      ...(session.tutor ? { tutor: { tratamiento: session.tutor.tratamiento } } : {}),
      propuesta: {
        tipo: propuesta.tipo,
        categoria: propuesta.categoria,
        recurrente: propuesta.recurrente,
        monto: {
          unidades_menores: propuesta.monto.unidades_menores,
          exponente: propuesta.monto.exponente,
          moneda: propuesta.monto.moneda,
        },
        ...(propuesta.comercio ? { comercio: { nombre: propuesta.comercio.nombre } } : {}),
        ...(propuesta.contraparte?.nombre
          ? { contraparte: { nombre: propuesta.contraparte.nombre } }
          : {}),
      },
      estado_propuesta: session.estado_propuesta,
      decision: {
        resultado_final: decision.resultado_final,
        momento: decision.momento,
        // Solo codigo y clase: nunca el detalle interno del motivo.
        motivos: decision.motivos.map((m) => ({ codigo: m.codigo, clase: m.clase })),
        acciones: [...decision.acciones],
        ttl_aprobacion_segundos: decision.ttl_aprobacion_segundos,
      },
      ...(session.saldo
        ? {
            saldo: {
              estado_billetera: session.saldo.estado_billetera,
              disponible: session.saldo.disponible_unidades_menores,
            },
          }
        : {}),
      textos,
    };

    return contexto;
  }
}
