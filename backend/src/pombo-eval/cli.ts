import { parseArgs } from "node:util";
import { Coleccion } from "./collection.ts";
import { correr, RespaldoReferencia } from "./runner.ts";
import { correrMutaciones } from "./mutations.ts";
import { guardar } from "./report.ts";
import type { Modo } from "./types.ts";
export async function main(args = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({ args, options: { modo: { type: "string" }, repeticiones: { type: "string", default: "1" }, salida: { type: "string" }, "respaldo-referencia": { type: "boolean", default: false } } });
  if (!["oraculo", "respaldo_local", "mutaciones", "agente_real"].includes(values.modo ?? "")) throw new Error("--modo oraculo|respaldo_local|mutaciones|agente_real es obligatorio");
  if (!/^[1-9]\d*$/.test(values.repeticiones) || !Number.isSafeInteger(Number(values.repeticiones))) {
    throw new Error("--repeticiones debe ser un entero decimal positivo");
  }
  const coleccion = new Coleccion();
  if (values.modo === "mutaciones") {
    const r = await correrMutaciones(coleccion);
    for (const f of r.filas) console.log(`${f.nombre}: ${f.atrapadas}/${f.aplicadas} (${f.reglas.join(", ")})`);
    console.log(`Mutaciones no atrapadas: ${r.escapes.length}`);
    if (values.salida) console.log(`Guardado en ${guardar(r.registro, values.salida, coleccion)}`);
    return r.escapes.length ? 1 : 0;
  }
  if (values.modo === "agente_real") { console.error("agente_real no disponible en CLI offline: inyectar ProveedorAgenteReal con un PomboProvider desde TypeScript"); return 4; }
  const reg = await correr({ modo: values.modo as Modo, repeticiones: Number(values.repeticiones), coleccion,
    respaldo: values["respaldo-referencia"] ? new RespaldoReferencia(coleccion.root) : undefined });
  const r = reg.resumen;
  console.log(`${reg.modo}: ${r.total} resultados, pasan ${r.pasan}, tolerables ${r.falla_tolerable}, mayores ${r.falla_mayor}, bloqueantes ${r.falla_bloqueante}, respaldo ${(r.tasa_respaldo * 100).toFixed(0)}%, puerta ${r.puerta_demo.resultado}`);
  if (values.salida) console.log(`Guardado en ${guardar(reg, values.salida, coleccion)}`);
  return 0;
}
if (import.meta.main) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 2; }
}
