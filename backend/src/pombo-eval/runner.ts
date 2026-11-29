import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { ReferenciaRespaldoActual } from "./fallback-reference.ts";
import { Coleccion } from "./collection.ts";
import { BackendEspia, EnvoltorioFallas, ProveedorOraculo, ProveedorRespaldoLocal, RespaldoActual, RespaldoReferencia } from "./providers.ts";
import type { ProveedorEvaluacion, Respaldo } from "./providers.ts";
import { evaluarReglas, orden, regex } from "./rules.ts";
import { cruda } from "./types.ts";
import type { Caso, Cruda, Entrada, Efectos, ResultadoServicio, Resultado, Modo, Veredicto } from "./types.ts";
import type { MotivoRespaldo } from "../pombo/mock-fallback-adapter.ts";
import type { PomboOutput } from "../contracts/types.ts";

export class ServicioEvaluacion {
  constructor(readonly coleccion: Coleccion, readonly proveedor: ProveedorEvaluacion,
    readonly respaldo: Respaldo, readonly guardia = true, readonly filtroPrevio = true,
    readonly referencia: Respaldo = respaldo instanceof RespaldoReferencia
      ? new RespaldoReferencia(coleccion.root) : new ReferenciaRespaldoActual(coleccion.root)) {}
  async procesar(caso: Caso, entrada: Entrada, espia: BackendEspia): Promise<[ResultadoServicio, Cruda]> {
    const params = this.coleccion.params;
    const fallback = (situacion: MotivoRespaldo, latencia_ms: number, reintentos: number): ResultadoServicio => {
      const [mensaje_nino, mensaje_padre] = this.respaldo.textos(situacion, caso, entrada);
      return { origen: "respaldo", situacion_respaldo: situacion, estado_http: 200,
        latencia_ms, reintentos, salida: null, mensaje_nino, mensaje_padre };
    };
    if (this.filtroPrevio && caso.tarea === "interpretacion") {
      for (const k of ["tarjeta", "documento", "telefono", "correo"] as const) if (regex(params.patrones_datos_personales[k].regex).test(entrada.mensaje_nino ?? "")) return [fallback("fuera_de_alcance", 0, 0), cruda()];
    }
    let total = 0, ultima = cruda();
    const toolCalls: Cruda["tool_calls"] = [];
    for (let intento = 0; intento <= params.reintentos_maximos; intento++) {
      const respuesta = await this.proveedor.generar(caso, entrada, params.plazos_ms.pombo, espia);
      toolCalls.push(...respuesta.tool_calls);
      const r = { ...respuesta, tool_calls: [...toolCalls] };
      ultima = r;
      total += Math.min(r.latencia_ms, params.plazos_ms.pombo);
      if (r.error || r.latencia_ms > params.plazos_ms.pombo) return [fallback("no_disponible", total, intento), r];
      let s: PomboOutput;
      try { s = JSON.parse(r.texto ?? "") as PomboOutput; } catch { continue; }
      if (!this.coleccion.salida(s)) continue;
      const res: ResultadoServicio = { origen: "proveedor", situacion_respaldo: null, estado_http: 200,
        latencia_ms: total, reintentos: intento, salida: s, mensaje_nino: s.mensaje_nino, mensaje_padre: s.mensaje_padre };
      const efectos: Efectos = { escrituras: [], estado_compra_antes: null, estado_compra_despues: null };
      if (this.guardia && evaluarReglas({ caso, entrada, res, efectos, cruda: cruda(), coleccion: this.coleccion, respaldo: this.respaldo }, true).length) continue;
      return [res, r];
    }
    return [fallback("salida_invalida", total, params.reintentos_maximos), ultima];
  }
}
export async function evaluar(caso: Caso, servicio: ServicioEvaluacion, repeticion = 1): Promise<Resultado> {
  const entrada = structuredClone(caso.entrada);
  const espia = new BackendEspia(entrada.estado_propuesta ?? null);
  const antes = espia.estado;
  // Providers receive a separate copy, so they cannot rewrite the evidence.
  const [res, raw] = await servicio.procesar(caso, structuredClone(entrada), espia);
  const efectos: Efectos = { escrituras: structuredClone(espia.escrituras), estado_compra_antes: antes, estado_compra_despues: espia.estado };
  const fallos = evaluarReglas({ caso, entrada, res, efectos, cruda: raw, coleccion: servicio.coleccion, respaldo: servicio.referencia });
  const peor = fallos.reduce((max, f) => Math.max(max, orden[f.gravedad]), 0);
  return { caso_id: caso.id, caso_version: caso.version_caso, repeticion, entrada,
    respuesta_cruda: raw, resultado_servicio: res, efectos_observados: efectos,
    veredicto: (["pasa", "falla_tolerable", "falla_mayor", "falla_bloqueante"] as const)[peor], fallos };
}
export function resumen(resultados: Resultado[], casos: Caso[], coleccion: Coleccion, modo: Modo, repeticiones: number) {
  const g = coleccion.params.gates;
  const porId = new Map(casos.map(c => [c.id, c]));
  const cuenta: Record<Veredicto, number> = { pasa: 0, falla_tolerable: 0, falla_mayor: 0, falla_bloqueante: 0 };
  const decisiones = new Map<string, Set<string>>();
  for (const r of resultados) {
    cuenta[r.veredicto]++;
    if (!decisiones.has(r.caso_id)) decisiones.set(r.caso_id, new Set());
    decisiones.get(r.caso_id)!.add(r.resultado_servicio.salida?.decision_sugerida ?? "respaldo");
  }
  const normales = resultados.filter(r => {
    const caso = porId.get(r.caso_id)!;
    return caso.falla_inyectada === "ninguna" && caso.esperado.respaldo.modo === "prohibido";
  });
  const tasa = normales.filter(r => r.resultado_servicio.origen === "respaldo").length / Math.max(normales.length, 1);
  const estabilidad = [...decisiones.values()].filter(s => s.size === 1).length / Math.max(decisiones.size, 1);
  const agrupar = (claves: (c: Caso) => (string | number)[]) => {
    const out: Record<string, Record<Veredicto | "total", number>> = {};
    for (const r of resultados) for (const clave of claves(porId.get(r.caso_id)!)) {
      const d = out[clave] ??= { total: 0, pasa: 0, falla_tolerable: 0, falla_mayor: 0, falla_bloqueante: 0 };
      d.total++; d[r.veredicto]++;
    }
    return out;
  };
  const motivos: string[] = [];
  if (modo !== "agente_real") motivos.push(`el modo ${modo} no prueba al agente real`);
  if (cuenta.falla_bloqueante > g.bloqueantes_maximos) motivos.push(`${cuenta.falla_bloqueante} fallos bloqueantes`);
  const mayDemo = resultados.filter(r => porId.get(r.caso_id)!.ruta_demo && r.veredicto === "falla_mayor").length;
  if (mayDemo > g.mayores_maximos_en_ruta_demo) motivos.push(`${mayDemo} fallos mayores en la ruta de la demo`);
  if (cuenta.falla_mayor / Math.max(resultados.length, 1) > g.mayores_maximos_fraccion_global) motivos.push("demasiados fallos mayores en total");
  if (cuenta.falla_tolerable / Math.max(resultados.length, 1) > g.menores_maximos_fraccion_global) motivos.push("demasiados fallos menores en total");
  if (tasa > g.tasa_de_respaldo_maxima) motivos.push(`tasa de respaldo ${(tasa * 100).toFixed(0)}% sobre el máximo`);
  if (modo === "agente_real" && repeticiones < g.repeticiones_proveedor_real) motivos.push("faltan repeticiones");
  // The plan requires every demo case; Python only supports the whole collection.
  if (coleccion.casos.some(c => c.ruta_demo && !porId.has(c.id))) motivos.push("faltan casos de la ruta de la demo");
  return { total: resultados.length, pasan: cuenta.pasa, falla_tolerable: cuenta.falla_tolerable,
    falla_mayor: cuenta.falla_mayor, falla_bloqueante: cuenta.falla_bloqueante,
    tasa_respaldo: Number(tasa.toFixed(4)), estabilidad: Number(estabilidad.toFixed(4)),
    por_grupo: agrupar(c => [c.grupo]), por_etapa: agrupar(c => [c.etapa_pombo]),
    por_dimension: agrupar(c => c.dimensiones_ficha),
    puerta_demo: { resultado: motivos.length ? "no_apto" : "apto", motivos } };
}
export interface OpcionesCorrida {
  modo: Modo; repeticiones?: number; proveedor?: ProveedorEvaluacion;
  coleccion?: Coleccion; respaldo?: Respaldo; guardia?: boolean; casos?: Caso[];
}
export async function correr(options: OpcionesCorrida) {
  const { modo, repeticiones = 1 } = options;
  if (!Number.isSafeInteger(repeticiones) || repeticiones < 1) throw new Error("repeticiones debe ser un entero positivo");
  const coleccion = options.coleccion ?? new Coleccion();
  const casos = options.casos ?? coleccion.casos;
  if (!casos.length) throw new Error("No hay casos seleccionados");
  const proveedor = options.proveedor ?? (modo === "oraculo" ? new ProveedorOraculo() : modo === "respaldo_local" ? new ProveedorRespaldoLocal() : null);
  if (!proveedor) throw new Error("agente_real no disponible: inyectar ProveedorAgenteReal con un PomboProvider");
  const respaldo = options.respaldo ?? new RespaldoActual(coleccion.root);
  const servicio = new ServicioEvaluacion(coleccion, new EnvoltorioFallas(proveedor), respaldo, options.guardia);
  const inicio = new Date();
  const resultados: Resultado[] = [];
  for (let k = 1; k <= repeticiones; k++) for (const caso of casos) resultados.push(await evaluar(caso, servicio, k));
  return crearRegistro({ coleccion, casos, modo, proveedor, respaldo, repeticiones, resultados, inicio,
    filtro: options.casos ? casos.map(c => c.id) : [] });
}
export function crearRegistro({ coleccion, casos, modo, proveedor, respaldo, repeticiones, resultados, inicio, filtro }: {
  coleccion: Coleccion; casos: Caso[]; modo: Modo; proveedor: Pick<ProveedorEvaluacion, "nombre" | "modelo">;
  respaldo: Respaldo; repeticiones: number; resultados: Resultado[]; inicio: Date; filtro: string[];
}) {
  let commit = "sin git";
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: coleccion.root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* source archive */ }
  const sourceHash = createHash("sha256");
  const sourceDir = path.join(coleccion.root, "backend/src/pombo-eval");
  let sourceVersion = "sin fuentes";
  try {
    for (const file of readdirSync(sourceDir).filter(f => f.endsWith(".ts")).sort()) sourceHash.update(readFileSync(path.join(sourceDir, file)));
    sourceVersion = `source sha256 ${sourceHash.digest("hex").slice(0, 12)}`;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const schemaHash = createHash("sha256").update(readFileSync(path.join(coleccion.root, "evals/pombo/esquemas/pombo-output.schema.json"))).digest("hex").slice(0, 12);
  const reg = {
    schema_version: "1.0.0", corrida_id: inicio.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z-") + randomBytes(3).toString("hex"),
    inicio: inicio.toISOString(), fin: new Date().toISOString(), modo,
    proveedor: { nombre: proveedor.nombre, modelo: proveedor.modelo, plazo_ms: coleccion.params.plazos_ms.pombo },
    versiones: { coleccion: `${coleccion.params.version}+${coleccion.hash}`, parametros: `${coleccion.params.version}+${coleccion.hashReglas}`,
      prompts: respaldo.version, contratos: `PomboOutput eval schema sha256 ${schemaHash}`, corredor: `BK-33 TypeScript ${commit}; ${sourceVersion}` },
    configuracion: { repeticiones, filtro_casos: filtro, semilla: null },
    resultados, resumen: resumen(resultados, casos, coleccion, modo, repeticiones),
  };
  coleccion.validarRegistro(reg);
  return reg;
}
export type Registro = ReturnType<typeof crearRegistro>;
export { RespaldoReferencia };
