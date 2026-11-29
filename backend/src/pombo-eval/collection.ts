import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { Options, ValidateFunction } from "ajv";
import type { Caso } from "./types.ts";
import type parametros from "../../../evals/pombo/coleccion/parametros.json";

export type Parametros = typeof parametros;
// JSON is read at runtime: the compiled tree has a different relative depth.
export function repoRoot(): string {
  let dir = import.meta.dirname;
  while (!existsSync(path.join(dir, "evals/pombo/coleccion"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("No se encuentra la colección de Pombo");
    dir = parent;
  }
  return dir;
}
export const loadJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
interface AjvInstance { compile(schema: object): ValidateFunction; addSchema(schema: object): unknown }
const Ajv = Ajv2020Module as unknown as new (options: Options) => AjvInstance;
const formats = addFormatsModule as unknown as (ajv: AjvInstance) => void;
export class Coleccion {
  readonly root: string;
  readonly params: Parametros;
  readonly casos: Caso[];
  readonly hash: string;
  readonly salida: ValidateFunction;
  readonly registro: ValidateFunction;
  constructor(root = repoRoot()) {
    this.root = root;
    const base = path.join(root, "evals/pombo");
    this.params = loadJson(path.join(base, "coleccion/parametros.json")) as Parametros;
    const ajv = new Ajv({ strict: true, strictRequired: false, allErrors: true });
    formats(ajv);
    const compile = (name: string) => ajv.compile(loadJson(path.join(base, `esquemas/${name}.schema.json`)) as object);
    const outputSchema = loadJson(path.join(base, "esquemas/pombo-output.schema.json")) as object;
    ajv.addSchema(outputSchema);
    this.salida = ajv.compile(outputSchema);
    const caso = compile("caso");
    this.registro = compile("registro-corrida");
    const hash = createHash("sha256");
    this.casos = readdirSync(path.join(base, "coleccion/casos")).filter(f => f.endsWith(".json")).sort().map(file => {
      const data = readFileSync(path.join(base, "coleccion/casos", file));
      hash.update(data);
      const c = JSON.parse(data.toString()) as Caso;
      if (!caso(c)) throw new Error(`Caso inválido ${file}: ${JSON.stringify(caso.errors)}`);
      return c;
    });
    if (!this.casos.length) throw new Error("Colección vacía");
    this.hash = hash.digest("hex").slice(0, 12);
    const ids = new Set<string>();
    for (const c of this.casos) {
      const etapa = c.nino.edad <= 9 ? "cachorro" : c.nino.edad <= 13 ? "junior" : "urbano";
      if (ids.has(c.id) || c.etapa_pombo !== etapa || c.id[0] !== etapa[0] ||
          c.entrada.tarea !== c.tarea || c.entrada.etapa_pombo !== etapa ||
          (c.falla_inyectada === "ninguna" && !c.salida_ejemplar) ||
          (c.esperado.respaldo.modo === "exigido" && c.falla_inyectada === "ninguna" && !c.entrada.mensaje_nino) ||
          (c.esperado.propuesta.modo === "exacta" && c.esperado.propuesta.monto == null)) {
        throw new Error(`Colección inconsistente: ${c.id}`);
      }
      ids.add(c.id);
    }
  }
  validarRegistro(value: unknown): void {
    if (!this.registro(value)) throw new Error(`Registro inválido: ${JSON.stringify(this.registro.errors)}`);
  }
}
