import type {
  Categoria,
  EstadoPropuesta,
  PlantillaEdad,
  PomboOutput,
  ResultadoDecision,
} from "../contracts/types.ts";

/**
 * Contexto de turno de Pombo (BK-36), alineado con el contrato de prompts v1
 * (prompts/pombo/v1/README.md y los esquemas de entrada por tarea).
 *
 * Pombo está fuera de la frontera de confianza: NO recibe puntaje ni señales de
 * riesgo, identificadores internos, hashes ni `motivos[].detalle`. El backend
 * arma este contexto como una vista filtrada y, para explicación, entrega las
 * cifras ya escritas en `textos` (única fuente de números de la salida).
 */

/** Etapa de voz del niño, derivada por el backend de la edad. */
export type EtapaPombo = "cachorro" | "junior" | "urbano";

export function etapaDesdePlantilla(plantilla: PlantillaEdad): EtapaPombo {
  switch (plantilla) {
    case "6_9":
      return "cachorro";
    case "10_13":
      return "junior";
    case "14_17":
      return "urbano";
    default: {
      const _nunca: never = plantilla;
      throw new Error(`Plantilla de edad no soportada: ${String(_nunca)}`);
    }
  }
}

export interface NinoContexto {
  readonly nombre: string;
  readonly edad: number;
}

/** Contexto para interpretar el mensaje del niño. */
export interface InterpretacionContexto {
  readonly tarea: "interpretacion";
  readonly turno_id: string;
  readonly etapa_pombo: EtapaPombo;
  readonly nino: NinoContexto;
  readonly billetera: { readonly moneda: string; readonly valor_hormiguita?: number };
  readonly mensaje_nino: string;
  readonly historial?: ReadonlyArray<{ readonly rol: "nino" | "pombo"; readonly texto: string }>;
  readonly contactos_conocidos?: ReadonlyArray<{
    readonly contacto_id: string;
    readonly nombre: string;
  }>;
  readonly estado_ultimo_pedido?: EstadoPropuesta;
}

/** Contexto para explicar una decisión ya tomada por el sistema. */
export interface ExplicacionContexto {
  readonly tarea: "explicacion";
  readonly etapa_pombo: EtapaPombo;
  readonly nino: NinoContexto;
  readonly tutor?: { readonly tratamiento: string };
  readonly propuesta: {
    readonly tipo: "compra" | "suscripcion" | "transferencia_p2p" | "ahorro_meta" | "mesada";
    readonly categoria: Categoria;
    readonly recurrente: boolean;
    readonly monto: { readonly unidades_menores: number; readonly exponente: number; readonly moneda: string };
    readonly comercio?: { readonly nombre: string };
    readonly contraparte?: { readonly nombre: string };
  };
  readonly estado_propuesta: EstadoPropuesta;
  readonly decision: {
    readonly resultado_final: ResultadoDecision;
    readonly momento: "evaluacion_inicial" | "reevaluacion_post_aprobacion";
    readonly motivos: ReadonlyArray<{
      readonly codigo: string;
      readonly clase: "bloqueo_duro" | "bloqueo_regla" | "requiere_aprobacion" | "riesgo" | "informativo";
    }>;
    readonly acciones: ReadonlyArray<
      "congelar_billetera" | "alertar_padre" | "alertar_ambos" | "revision_padres"
    >;
    readonly ttl_aprobacion_segundos?: number | null;
  };
  readonly saldo?: { readonly estado_billetera: "activa" | "congelada"; readonly disponible: unknown };
  /** Cifras preformateadas por el backend. `monto` y `monto_padre` son obligatorias. */
  readonly textos: { readonly monto: string; readonly monto_padre: string; readonly [clave: string]: string };
}

export type PomboReadOnlyContext = InterpretacionContexto | ExplicacionContexto;

export interface PomboProvider {
  readonly providerName: "mock" | "gemini";
  generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput>;
}
