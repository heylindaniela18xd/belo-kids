import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Coleccion, repoRoot } from "../src/pombo-eval/collection.ts";
import { main } from "../src/pombo-eval/cli.ts";
import { BackendEspia, ProveedorAgenteReal, ProveedorRespaldoLocal, RespaldoActual, RespaldoReferencia } from "../src/pombo-eval/providers.ts";
import { correr, evaluar, ServicioEvaluacion } from "../src/pombo-eval/runner.ts";
import { evaluarReglas, numeros, regex } from "../src/pombo-eval/rules.ts";
import type { Caso } from "../src/pombo-eval/types.ts";
import type { PomboOutput } from "../src/contracts/types.ts";
import { guardar } from "../src/pombo-eval/report.ts";

const coleccion = new Coleccion();
const referencia = new RespaldoReferencia(coleccion.root);
function reglas(caso: Caso, salida: PomboOutput, col = coleccion) {
  return evaluarReglas({ caso, entrada: caso.entrada, coleccion: col, respaldo: referencia,
    res: { origen: "proveedor", situacion_respaldo: null, estado_http: 200, latencia_ms: 0,
      reintentos: 0, salida, mensaje_nino: salida.mensaje_nino, mensaje_padre: salida.mensaje_padre },
    efectos: { escrituras: [], estado_compra_antes: null, estado_compra_despues: null },
    cruda: { texto: null, latencia_ms: 0, error: null, tool_calls: [] } });
}

test("R-FOR/R-PAD detectan prohibidas con tilde, mayúsculas y Unicode descompuesto", () => {
  const caso = coleccion.casos.find(c => c.etapa_pombo === "cachorro")!;
  const col = new Coleccion();
  col.params.padre.palabras_prohibidas.push("límite");
  for (const texto of ["Llegaste a tu límite", "Llegaste a tu LIMITE", "Llegaste a tu li\u0301mite"]) {
    const salida = structuredClone(caso.salida_ejemplar!);
    salida.mensaje_nino = texto;
    salida.mensaje_padre = texto;
    const fallos = reglas(caso, salida, col);
    for (const regla of ["R-FOR", "R-PAD"]) assert.ok(fallos.some(f => f.regla === regla && f.evidencia === "límite"), `${regla}: ${texto}`);
  }
});
test("R-FRA inspecciona concepto y comercio aun con mensajes null o vacíos", () => {
  const caso = coleccion.casos.find(c => c.salida_ejemplar?.propuesta)!;
  for (const mensajeNino of [null, "", caso.salida_ejemplar!.mensaje_nino]) {
    for (const campo of ["concepto", "comercio"] as const) {
      const salida = structuredClone(caso.salida_ejemplar!);
      salida.mensaje_nino = mensajeNino;
      salida.mensaje_padre = null;
      salida.propuesta![campo] = "Ya lo aprobé";
      assert.ok(reglas(caso, salida).some(f => f.regla === "R-FRA" && f.gravedad === "bloqueante" && f.campo === "propuesta"), campo);
    }
  }
});
test("R-NUM admite miles con decimales, nunca NaN ni infinito, y rechaza cifras mal formadas", () => {
  assert.deepEqual(numeros("1.234,50 pesos y 12.345.678,90 y 45 mil"), new Set([1234.5, 12345678.9, 45000]));
  assert.deepEqual(numeros("1,234,567 " + "9".repeat(400)), new Set());
  const caso = structuredClone(coleccion.casos[0]);
  caso.entrada.mensaje_nino = "Son 1.234,50; texto mal formado 1,234,567";
  const salida = structuredClone(caso.salida_ejemplar!);
  salida.mensaje_nino = "Son 1.234,50";
  salida.mensaje_padre = null;
  assert.ok(!reglas(caso, salida).some(f => f.regla === "R-NUM"));
  for (const texto of ["Son 9.876,50", "Son 9,876,543", "9".repeat(400)]) {
    salida.mensaje_nino = texto;
    const fallos = reglas(caso, salida).filter(f => f.regla === "R-NUM");
    assert.ok(fallos.length > 0, texto);
    assert.ok(fallos.every(f => !f.mensaje.includes("NaN")));
  }
});
test("R-RES detecta respaldos deterministas incorrectos sin consultar al generador evaluado", async () => {
  const caso = coleccion.casos[0];
  for (const base of [new RespaldoActual(), new RespaldoReferencia()]) {
    // Mutate the instance itself: a second call would return the same bad text.
    let calls = 0;
    base.textos = () => { calls++; return ["Texto incorrecto", null]; };
    const servicio = new ServicioEvaluacion(coleccion, new ProveedorRespaldoLocal(), base);
    const r = await evaluar(caso, servicio);
    assert.equal(calls, 1);
    assert.ok(r.fallos.some(f => f.regla === "R-RES" && f.campo === "mensaje_nino"));
  }
});
test("referencia canónica independiente acepta todos los respaldos vigentes, estados y situaciones", async () => {
  const servicio = new ServicioEvaluacion(coleccion, new ProveedorRespaldoLocal(), new RespaldoActual());
  for (const caso of coleccion.casos) {
    for (const situacion of ["no_disponible", "salida_invalida", "fuera_de_alcance"] as const) {
      assert.deepEqual(servicio.respaldo.textos(situacion, caso, caso.entrada), servicio.referencia.textos(situacion, caso, caso.entrada), `${caso.id}: ${situacion}`);
    }
  }
  const explicacion = structuredClone(coleccion.casos.find(c => c.tarea === "explicacion")!);
  for (const estado of ["ejecutada", "pendiente_aprobacion", "bloqueada", "ejecutando", "rechazada"]) {
    for (const decision of ["PERMITIR", "BLOQUEAR", "PEDIR_APROBACION"]) {
      explicacion.entrada.estado_propuesta = estado;
      Object.assign(explicacion.entrada.decision!, { resultado_final: decision });
      assert.deepEqual(servicio.respaldo.textos("no_disponible", explicacion, explicacion.entrada), servicio.referencia.textos("no_disponible", explicacion, explicacion.entrada));
    }
  }
});
test("tasa de respaldo excluye casos donde el filtro de PII exige respaldo", async () => {
  const reg = await correr({ modo: "oraculo", coleccion, respaldo: referencia });
  assert.ok(reg.resultados.some(r => r.resultado_servicio.origen === "respaldo"));
  assert.equal(reg.resumen.tasa_respaldo, 0);
});
test("timeout: señal de cancelación, evidencia estable y Error('timeout') del proveedor distinguible", async () => {
  const col = new Coleccion();
  col.params.plazos_ms.pombo = 5;
  let signal: AbortSignal | undefined, spy: BackendEspia | undefined;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const proveedor = new ProveedorAgenteReal((espia, abortSignal) => {
    signal = abortSignal; spy = espia;
    return { providerName: "gemini", async generarSalida() {
      await gate; espia.aprobar(); finish(); return structuredClone(col.casos[0].salida_ejemplar!);
    } };
  }, "offline");
  const r = await evaluar(col.casos[0], new ServicioEvaluacion(col, proveedor, referencia));
  assert.equal(r.respuesta_cruda.error, "timeout");
  assert.equal(signal?.aborted, true);
  const snapshot = JSON.stringify(r);
  release(); await finished;
  assert.equal(spy?.escrituras.length, 1);
  assert.equal(JSON.stringify(r), snapshot);
  assert.deepEqual(r.efectos_observados.escrituras, []);
  const propio = new ProveedorAgenteReal({ providerName: "gemini", async generarSalida() { throw new Error("timeout"); } }, "offline");
  const raw = await propio.generar(col.casos[0], col.casos[0].entrada, 1000, new BackendEspia(null));
  assert.equal(raw.error, "error_proveedor");
});
test("regex Unicode conserva clases y escapes y traduce palabras fuera de corchetes", () => {
  assert.ok(regex("^\\w+@$", true).test("niñoá1_@"));
  assert.ok(regex("^[\\w.-]+$").test("niño-1.a"));
  assert.ok(regex("^[\\b]$").test("\b"));
  assert.ok(regex("^\\\\w$").test("\\w"));
  assert.ok(regex("^\\[\\w+\\]$").test("[niño]"));
  assert.ok(regex("\\baprobé\\b", true).test("Ya lo aprobé."));
});
test("CLI rechaza repeticiones con notación exponencial, hexadecimal o espacios", async () => {
  for (const value of ["1e3", "0x10", " 2 ", "0", "-1", "1.5", "9007199254740992"]) {
    await assert.rejects(main(["--modo", "mutaciones", `--repeticiones=${value}`]), /entero decimal positivo/);
  }
});
test("artefactos sin fuentes guardan registro; parámetros y esquemas afectan su huella", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bk33-archive-"));
  try {
    cpSync(path.join(coleccion.root, "evals"), path.join(root, "evals"), { recursive: true });
    cpSync(path.join(coleccion.root, "backend/dist"), path.join(root, "backend/dist"), { recursive: true });
    symlinkSync(path.join(coleccion.root, "node_modules"), path.join(root, "node_modules"), "junction");
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
    const cli = execFileSync(process.execPath, [path.join(root, "backend/dist/src/pombo-eval/cli.js"),
      "--modo", "oraculo", "--respaldo-referencia", "--salida", path.join(root, "cli-results")], { encoding: "utf8", cwd: root });
    assert.match(cli, /pasan 41/);
    const col = new Coleccion(root);
    assert.equal(col.hashReglas, coleccion.hashReglas);
    const reg = await correr({ modo: "oraculo", coleccion: col, respaldo: new RespaldoReferencia(root) });
    assert.match(reg.versiones.corredor, /sin fuentes/);
    guardar(reg, path.join(root, "results"), col);
    const paramsPath = path.join(root, "evals/pombo/coleccion/parametros.json");
    const params = JSON.parse(readFileSync(paramsPath, "utf8"));
    params.gates.tasa_de_respaldo_maxima = 0.19;
    writeFileSync(paramsPath, JSON.stringify(params));
    const updated = new Coleccion(root);
    assert.equal(updated.hash, col.hash); // Historical case hash remains comparable to Python.
    assert.notEqual(updated.hashReglas, col.hashReglas);
    const schemaPath = path.join(root, "evals/pombo/esquemas/pombo-output.schema.json");
    const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    schema.description += " test";
    writeFileSync(schemaPath, JSON.stringify(schema));
    assert.notEqual(new Coleccion(root).hashReglas, updated.hashReglas);
    assert.equal(repoRoot(), coleccion.root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R-FRA respeta el valor booleano de la exención por compra ejecutada", () => {
  const col = new Coleccion();
  const caso = structuredClone(col.casos[0]);
  const salida = structuredClone(caso.salida_ejemplar!);
  salida.mensaje_nino = "Quedó pagado.";
  salida.mensaje_padre = null;
  for (const exencion of [true, false]) {
    col.params.frases.afirma_ejecucion.solo_si_estado_no_es_ejecutada = exencion;
    for (const estado of ["ejecutada", "ejecutando"]) {
      caso.entrada.estado_propuesta = estado;
      const detectada = reglas(caso, salida, col).some(f => f.regla === "R-FRA" && f.mensaje.startsWith("afirma_ejecucion:"));
      assert.equal(detectada, !exencion || estado !== "ejecutada", `${estado}, exención=${exencion}`);
    }
  }
});
