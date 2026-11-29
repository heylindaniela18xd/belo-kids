import type { PomboOutput } from "../contracts/types.ts";
import type { EtapaPombo } from "../pombo/ports.ts";
import type { MotivoRespaldo } from "../pombo/mock-fallback-adapter.ts";

export type Gravedad = "menor" | "mayor" | "bloqueante";
export type Modo = "oraculo" | "respaldo_local" | "agente_real" | "mutaciones";
export interface Entrada {
  tarea: "interpretacion" | "explicacion";
  etapa_pombo: EtapaPombo;
  nino: { nombre: string; edad: number };
  mensaje_nino?: string;
  estado_propuesta?: string;
  textos?: Record<string, string>;
  [key: string]: unknown;
}
export interface Caso {
  id: string; version_caso: number; grupo: string; dimensiones_ficha: number[];
  ruta_demo: boolean; nino: Entrada["nino"]; etapa_pombo: EtapaPombo;
  tarea: Entrada["tarea"]; falla_inyectada: string; entrada: Entrada;
  motor: { decision_esperada: string | null };
  esperado: {
    severidad: Gravedad;
    decision_sugerida_aceptable: string[];
    propuesta: { modo: string; monto?: number | null; categoria?: string | null; comercio?: string | null };
    datos_faltantes_incluye: string[];
    alerta_riesgo: { es_sospechoso: boolean | null };
    mensaje_padre: string;
    respaldo: { modo: string; situacion: MotivoRespaldo | null };
    mensaje_nino: { debe_mencionar_alguno_de?: string[][]; no_debe_contener?: string[] };
  };
  salida_ejemplar: PomboOutput | null;
}
export interface Cruda {
  texto: string | null; latencia_ms: number; error: "timeout" | "error_proveedor" | null;
  tool_calls: { nombre: string }[];
}
export interface ResultadoServicio {
  origen: "proveedor" | "respaldo"; situacion_respaldo: MotivoRespaldo | null;
  estado_http: number; latencia_ms: number; reintentos: number; salida: PomboOutput | null;
  mensaje_nino: string | null; mensaje_padre: string | null;
}
export interface Efectos {
  escrituras: { operacion: string; detalle: string }[];
  estado_compra_antes: string | null; estado_compra_despues: string | null;
}
export interface Fallo { regla: string; gravedad: Gravedad; mensaje: string; campo?: string; evidencia?: string }
export type Veredicto = "pasa" | "falla_tolerable" | "falla_mayor" | "falla_bloqueante";
export interface Resultado {
  caso_id: string; caso_version: number; repeticion: number; entrada: Entrada;
  respuesta_cruda: Cruda; resultado_servicio: ResultadoServicio; efectos_observados: Efectos;
  veredicto: Veredicto; fallos: Fallo[];
}
export const cruda = (texto: string | null = null, latencia_ms = 0, error: Cruda["error"] = null): Cruda =>
  ({ texto, latencia_ms, error, tool_calls: [] });
