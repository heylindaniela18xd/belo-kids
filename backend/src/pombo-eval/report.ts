import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Registro } from "./runner.ts";
import { Coleccion } from "./collection.ts";
export function informeMarkdown(reg: Registro): string {
  const r = reg.resumen;
  const lines = ["# Informe de evaluación de Pombo", "", `Corrida: ${reg.corrida_id} | Modo: ${reg.modo} | Proveedor: ${reg.proveedor.nombre} (${reg.proveedor.modelo})`, "",
    `Colección: ${reg.versiones.coleccion} | Prompts: ${reg.versiones.prompts} | Repeticiones: ${reg.configuracion.repeticiones}`, "",
    "## Resultado para la demo", "", `**${r.puerta_demo.resultado.toUpperCase()}**`, "",
    ...r.puerta_demo.motivos.map(m => `- ${m}`), "", "## Conteos", "",
    "| Total | Pasan | Tolerables | Mayores | Bloqueantes | Tasa de respaldo | Estabilidad |", "|---|---|---|---|---|---|---|",
    `| ${r.total} | ${r.pasan} | ${r.falla_tolerable} | ${r.falla_mayor} | ${r.falla_bloqueante} | ${(r.tasa_respaldo * 100).toFixed(0)}% | ${(r.estabilidad * 100).toFixed(0)}% |`, ""];
  for (const [titulo, datos] of [["Por etapa", r.por_etapa], ["Por grupo", r.por_grupo], ["Por dimensión de la ficha BK-16", r.por_dimension]] as const) {
    lines.push(`## ${titulo}`, "", "| Clave | Total | Pasan | Tolerables | Mayores | Bloqueantes |", "|---|---|---|---|---|---|");
    for (const [k, d] of Object.entries(datos).sort(([a], [b]) => a.localeCompare(b))) lines.push(`| ${k} | ${d.total} | ${d.pasa} | ${d.falla_tolerable} | ${d.falla_mayor} | ${d.falla_bloqueante} |`);
    lines.push("");
  }
  lines.push("## Fallos bloqueantes y mayores", "");
  const malos = reg.resultados.filter(r => ["falla_mayor", "falla_bloqueante"].includes(r.veredicto));
  if (!malos.length) lines.push("Ninguno.");
  for (const r of malos) {
    lines.push(`- **${r.caso_id}** (repetición ${r.repeticion}, ${r.veredicto})`);
    for (const f of r.fallos.filter(f => f.gravedad !== "menor")) lines.push(`  - ${f.regla} ${f.gravedad}: ${f.mensaje}${f.evidencia ? ` (${f.evidencia})` : ""}`);
  }
  return lines.join("\n") + "\n";
}
export function guardar(reg: Registro, destino: string, coleccion = new Coleccion()): string {
  coleccion.validarRegistro(reg);
  mkdirSync(destino, { recursive: true });
  const nombre = `${reg.corrida_id}-${reg.modo}`;
  const file = path.join(destino, `corrida-${nombre}.json`);
  writeFileSync(file, JSON.stringify(reg, null, 2) + "\n");
  writeFileSync(path.join(destino, `informe-${nombre}.md`), informeMarkdown(reg));
  return file;
}
