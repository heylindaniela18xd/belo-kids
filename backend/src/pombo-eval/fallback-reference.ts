import path from "node:path";
import type { EtapaPombo } from "../pombo/ports.ts";
import type { MotivoRespaldo } from "../pombo/mock-fallback-adapter.ts";
import type { Caso, Entrada } from "./types.ts";
import type { Respaldo } from "./providers.ts";
import { loadJson } from "./collection.ts";

interface Plantilla {
  mensaje_nino: Record<EtapaPombo, string>;
  mensaje_padre: string | null;
}
interface Archivo {
  situaciones: Record<MotivoRespaldo, {
    interpretacion: Plantilla;
    explicacion?: Record<string, Plantilla>;
  }>;
}
/** Independent expectation from the canonical JSON, not from MockFallbackAdapter.
 * Reproduces the documented state/tutor table, without calling its helpers or
 * projecting through the provider under evaluation.
 */
export class ReferenciaRespaldoActual implements Respaldo {
  readonly version = "referencia de plantillas canónicas";
  private readonly data: Archivo;
  constructor(root: string) {
    this.data = loadJson(path.join(root, "prompts/pombo/v1/respaldo/respuestas-respaldo.json")) as Archivo;
  }
  textos(situacion: MotivoRespaldo, caso: Caso, entrada: Entrada): [string, string | null] {
    const s = this.data.situaciones[situacion];
    if (caso.tarea === "interpretacion") return [s.interpretacion.mensaje_nino[caso.etapa_pombo], null];
    const decision = entrada.decision as { resultado_final: string; acciones: string[]; motivos: string[] };
    const estado = entrada.estado_propuesta;
    const clave = estado === "ejecutada" && decision.resultado_final !== "BLOQUEAR" ? "PERMITIR" :
      estado === "pendiente_aprobacion" ? "PEDIR_APROBACION" : estado === "bloqueada" ? "BLOQUEAR" : "EN_CURSO";
    const bloque = s.explicacion?.[clave] ?? s.explicacion?.EN_CURSO ?? s.interpretacion;
    const avisar = estado === "pendiente_aprobacion" || decision.acciones.length > 0 ||
      decision.motivos.some(codigo => /fraude|riesgo|categoria/.test(codigo));
    const monto = entrada.textos?.monto ?? "";
    const sub = (t: string) => t.replaceAll("{monto_padre}", entrada.textos?.monto_padre ?? monto)
      .replaceAll("{monto}", monto).replaceAll("{nino}", entrada.nino.nombre);
    return [sub(bloque.mensaje_nino[caso.etapa_pombo]),
      avisar && bloque.mensaje_padre !== null ? sub(bloque.mensaje_padre) : null];
  }
}
