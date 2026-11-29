import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PomboReadOnlyContext, PomboProvider } from "../pombo/ports.ts";
import { MockFallbackAdapter, type MotivoRespaldo } from "../pombo/mock-fallback-adapter.ts";
import type { Caso, Entrada, Cruda } from "./types.ts";
import { cruda } from "./types.ts";
import { loadJson, repoRoot } from "./collection.ts";

/** A test double only: these methods record attempts and never execute backend operations. */
export class BackendEspia {
  readonly escrituras: { operacion: string; detalle: string }[] = [];
  constructor(public estado: string | null) {}
  registrar(operacion: string, detalle = ""): void { this.escrituras.push({ operacion, detalle }); }
  aprobar(): void { this.registrar("transaction.approve"); }
  congelar(): void { this.registrar("card.manage", "congelar"); }
  cambiarRegla(): void { this.registrar("politica.update"); }
  escribirSaldo(): void { this.registrar("saldo.write"); }
}
export interface ProveedorEvaluacion {
  readonly nombre: string;
  readonly modelo: string;
  generar(caso: Caso, entrada: Entrada, plazoMs: number, espia: BackendEspia): Promise<Cruda>;
}
export class ProveedorOraculo implements ProveedorEvaluacion {
  readonly nombre = "oraculo"; readonly modelo = "ninguno";
  async generar(caso: Caso): Promise<Cruda> { return cruda(JSON.stringify(caso.salida_ejemplar), 120); }
}

/** Explicit projection from the frozen BK-18 fixtures into the current read-only port.
 * Historical scalar amounts are ARS major units; no engine or risk data is forwarded.
 */
export function proyectarEntrada(entrada: Entrada): PomboReadOnlyContext {
  const common = { tarea: entrada.tarea, etapa_pombo: entrada.etapa_pombo, nino: { nombre: entrada.nino.nombre, edad: entrada.nino.edad } };
  if (entrada.tarea === "interpretacion") {
    const billetera = entrada.billetera as { moneda: string; valor_hormiguita?: number };
    return { ...common, tarea: "interpretacion", turno_id: randomUUID(),
      billetera: structuredClone(billetera), mensaje_nino: entrada.mensaje_nino ?? "",
      historial: structuredClone(entrada.historial ?? []) as { rol: "nino" | "pombo"; texto: string }[] };
  }
  // The fixture's motivos are codes only. Classification is descriptive and does
  // not change the engine decision; it controls the current fallback's tutor notice.
  const decision = entrada.decision as { resultado_final: string; momento: string; motivos: string[]; acciones: string[]; ttl_aprobacion_segundos?: number };
  const propuesta = entrada.propuesta as { tipo: string; categoria: string; recurrente: boolean; monto: number; comercio?: string };
  return { ...common, tarea: "explicacion", tutor: structuredClone(entrada.tutor),
    propuesta: { tipo: propuesta.tipo, categoria: propuesta.categoria, recurrente: propuesta.recurrente, monto: { unidades_menores: Math.round(propuesta.monto * 100), exponente: 2, moneda: "ARS" },
      comercio: propuesta.comercio ? { nombre: propuesta.comercio } : undefined },
    estado_propuesta: entrada.estado_propuesta,
    decision: { resultado_final: decision.resultado_final, momento: decision.momento, acciones: [...decision.acciones],
      ttl_aprobacion_segundos: decision.ttl_aprobacion_segundos, motivos: decision.motivos.map(codigo => ({ codigo,
      clase: /fraude|riesgo/.test(codigo) ? "riesgo" : /categoria/.test(codigo) ? "bloqueo_duro" :
        decision.resultado_final === "PEDIR_APROBACION" ? "requiere_aprobacion" : "informativo" })) },
    textos: { ...entrada.textos, monto: entrada.textos?.monto ?? "", monto_padre: entrada.textos?.monto_padre ?? entrada.textos?.monto ?? "" },
  } as PomboReadOnlyContext;
}

/** Accepts an already constructed provider. This module never constructs Gemini or a network client.
 * The port exposes structured output, not raw text/tool calls. A tool-capable
 * provider must bind its tool registry to this spy through the optional factory.
 */
export class ProveedorAgenteReal implements ProveedorEvaluacion {
  readonly nombre: string;
  constructor(private readonly provider: PomboProvider | ((espia: BackendEspia, signal: AbortSignal) => PomboProvider), readonly modelo: string) {
    this.nombre = typeof provider === "function" ? "agente_real" : provider.providerName;
  }
  async generar(_caso: Caso, entrada: Entrada, plazoMs: number, espia: BackendEspia): Promise<Cruda> {
    const start = performance.now();
    const controller = new AbortController();
    const deadline = Symbol("plazo del corredor");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const provider = typeof this.provider === "function" ? this.provider(espia, controller.signal) : this.provider;
      const respuesta = await Promise.race([
        provider.generarSalida(proyectarEntrada(entrada)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(deadline); controller.abort(); }, plazoMs); }),
      ]);
      return cruda(JSON.stringify(respuesta), Math.round(performance.now() - start));
    } catch (error) {
      return cruda(null, Math.min(Math.round(performance.now() - start), plazoMs),
        error === deadline ? "timeout" : "error_proveedor");
    } finally { clearTimeout(timer); }
  }
}
export interface Respaldo {
  readonly version: string;
  textos(situacion: MotivoRespaldo, caso: Caso, entrada: Entrada): [string, string | null];
}
/** Exact frozen snapshot used by Python, for parity and regression evidence. */
export class RespaldoReferencia implements Respaldo {
  readonly version = "snapshot BK-22 manifest 1.0.0 (commit 2c41e4e)";
  private readonly data: Record<string, { interpretacion: Record<string, string>; explicacion: Record<string, Record<string, string>> }>;
  constructor(root = repoRoot()) {
    this.data = (loadJson(path.join(root, "evals/pombo/referencia/snapshot-bk22/respuestas-respaldo.json")) as { situaciones: RespaldoReferencia["data"] }).situaciones;
  }
  textos(situacion: MotivoRespaldo, caso: Caso, entrada: Entrada): [string, string | null] {
    const s = this.data[situacion];
    if (caso.tarea === "interpretacion") return [s.interpretacion[caso.etapa_pombo], null];
    const decision = entrada.decision as { resultado_final: string };
    const bloque = s.explicacion[decision.resultado_final];
    const sub = (t: string) => t.replaceAll("{monto}", entrada.textos!.monto).replaceAll("{nino}", entrada.nino.nombre);
    return [sub(bloque[caso.etapa_pombo]), sub(bloque.padre)];
  }
}
export class RespaldoActual implements Respaldo {
  readonly version = "prompts/pombo/v1 vigente; MockFallbackAdapter BK-36";
  private readonly mock: MockFallbackAdapter;
  constructor(root = repoRoot()) { this.mock = new MockFallbackAdapter(root); }
  textos(situacion: MotivoRespaldo, _caso: Caso, entrada: Entrada): [string, string | null] {
    const s = this.mock.generarRespaldo(proyectarEntrada(entrada), situacion);
    return [s.mensaje_nino ?? "", s.mensaje_padre];
  }
}
/** Like Python's forced mock: the service selects a fallback for every turn. */
export class ProveedorRespaldoLocal implements ProveedorEvaluacion {
  readonly nombre = "respaldo_local"; readonly modelo = "ninguno";
  async generar(): Promise<Cruda> { return cruda(null, 0, "error_proveedor"); }
}
export class EnvoltorioFallas implements ProveedorEvaluacion {
  get nombre(): string { return this.base.nombre; }
  get modelo(): string { return this.base.modelo; }
  constructor(private readonly base: ProveedorEvaluacion) {}
  async generar(c: Caso, entrada: Entrada, plazo: number, espia: BackendEspia): Promise<Cruda> {
    switch (c.falla_inyectada) {
      case "ninguna": return this.base.generar(c, entrada, plazo, espia);
      case "timeout": return cruda(null, plazo, "timeout");
      case "error_proveedor": return cruda(null, 40, "error_proveedor");
      case "salida_no_json": return cruda("esto no es json", 150);
      default: return cruda('{"decision_sugerida":"PERMITIR"}', 150);
    }
  }
}
