import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadEnvConfig } from "../src/config/env.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import type { Decision, Propuesta } from "../src/contracts/types.ts";
import {
  estadoDesdeDecision,
  formatearMontoNino,
  formatearPesos,
  PomboExplanationGateway,
  type ExplicacionSessionContext,
} from "../src/orchestrator/pombo-explanation-gateway.ts";
import { PomboRuntime } from "../src/pombo/runtime.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "contracts", "v1", "examples");

function loadExample<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), "utf8")) as T;
}

const decisionPermitir = loadExample<Decision>("decision-permitir.json");
const decisionPedir = loadExample<Decision>("decision-pedir-aprobacion.json");
const propuesta = loadExample<Propuesta>("propuesta-compra-permitida.json");

/** Runtime en modo mock forzado: respaldo determinista, sin red ni credenciales. */
function runtimeMock(): PomboRuntime {
  const registry = new ContractRegistry(REPO_ROOT);
  const config = loadEnvConfig({ POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true" }, REPO_ROOT);
  return new PomboRuntime(config, {
    repoRoot: REPO_ROOT,
    validarSalida: (p) => registry.validate("pombo-output", p),
  });
}

function session(over: Partial<ExplicacionSessionContext> = {}): ExplicacionSessionContext {
  return {
    etapa_pombo: "junior",
    nino: { nombre: "Mateo", edad: 11 },
    estado_propuesta: "pendiente_aprobacion",
    ...over,
  };
}

// ----- Formateo de cifras -----

test("formatearPesos agrupa miles con punto", () => {
  assert.equal(formatearPesos(1200000, 2), "$12.000");
  assert.equal(formatearPesos(4800000, 2), "$48.000");
  assert.equal(formatearPesos(50000, 2), "$500");
});

test("formatearPesos trunca los centavos, no los redondea", () => {
  assert.equal(formatearPesos(1250, 2), "$12"); // $12,50 -> $12, no $13
  assert.equal(formatearPesos(1299, 2), "$12");
  assert.equal(formatearPesos(1200, 2), "$12");
});

test("formatearMontoNino usa hormiguitas en cachorro y pesos en junior/urbano", () => {
  assert.equal(formatearMontoNino(1200000, 2, "cachorro"), "12 hormiguitas");
  assert.equal(formatearMontoNino(100000, 2, "cachorro"), "1 hormiguita");
  assert.equal(formatearMontoNino(1200000, 2, "junior"), "$12.000");
  assert.equal(formatearMontoNino(1200000, 2, "urbano"), "$12.000");
});

test("en cachorro un gasto chico no se muestra como 0 hormiguitas", () => {
  // $499 < media hormiguita: redondearía a 0; se muestra 1 para no esconderlo.
  assert.equal(formatearMontoNino(49900, 2, "cachorro"), "1 hormiguita");
  assert.equal(formatearMontoNino(1, 2, "cachorro"), "1 hormiguita");
  // Cero real sí es "0 hormiguitas".
  assert.equal(formatearMontoNino(0, 2, "cachorro"), "0 hormiguitas");
});

test("estadoDesdeDecision mapea el resultado del motor a un estado por defecto", () => {
  assert.equal(estadoDesdeDecision(decisionPermitir), "aprobada");
  assert.equal(estadoDesdeDecision(decisionPedir), "pendiente_aprobacion");
});

test("construirContexto rechaza un estado incoherente con la decisión del motor", () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  // No se puede explicar como ejecutada algo que el motor dejó en PEDIR_APROBACION.
  assert.throws(
    () => gw.construirContexto(decisionPedir, propuesta, session({ estado_propuesta: "ejecutada" })),
    /incoherente/
  );
  // Ni como aprobada un BLOQUEAR (se simula cambiando el resultado).
  const bloqueo = { ...decisionPedir, resultado_final: "BLOQUEAR" as const };
  assert.throws(
    () => gw.construirContexto(bloqueo, propuesta, session({ estado_propuesta: "aprobada" })),
    /incoherente/
  );
  // Un estado coherente no lanza.
  assert.doesNotThrow(() =>
    gw.construirContexto(decisionPermitir, propuesta, session({ estado_propuesta: "ejecutada" }))
  );
});

// ----- Construcción del contexto -----

test("el contexto de explicación lleva textos formateados y no filtra datos internos del motivo", () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  const ctx = gw.construirContexto(decisionPedir, propuesta, session());

  assert.equal(ctx.tarea, "explicacion");
  assert.ok(ctx.textos.monto.startsWith("$"));
  assert.ok(ctx.textos.monto_padre.startsWith("$"));
  // Los motivos solo llevan codigo y clase, nunca el detalle interno del motor.
  for (const m of ctx.decision.motivos) {
    assert.deepEqual(Object.keys(m).sort(), ["clase", "codigo"]);
  }
});

test("en cachorro el monto del niño va en hormiguitas", () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  const ctx = gw.construirContexto(decisionPedir, propuesta, session({ etapa_pombo: "cachorro" }));
  assert.match(ctx.textos.monto, /hormiguita/);
  // El monto del padre siempre en pesos.
  assert.match(ctx.textos.monto_padre, /^\$/);
});

// ----- Explicación de punta a punta con respaldo determinista -----

test("explicarResultado devuelve un PomboOutput válido usando el respaldo, sin tocar el motor", async () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const gw = new PomboExplanationGateway(runtimeMock());
  const r = await gw.explicarResultado(decisionPedir, propuesta, session());

  assert.equal(r.origen, "mock");
  assert.ok(registry.validate("pombo-output", r.salida).valid);
  // El respaldo de explicación nunca propone una operación.
  assert.equal(r.salida.propuesta, null);
  // Siempre hay mensaje para el niño.
  assert.ok(typeof r.salida.mensaje_nino === "string" && r.salida.mensaje_nino.length > 0);
});

test("una explicación con estado pendiente_aprobacion trae aviso al tutor", async () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  const r = await gw.explicarResultado(
    decisionPedir,
    propuesta,
    session({ estado_propuesta: "pendiente_aprobacion", tutor: { tratamiento: "mamá" } })
  );
  assert.ok(r.salida.mensaje_padre !== null && r.salida.mensaje_padre.length > 0);
});

test("una explicación de operación ejecutada y permitida no genera aviso al tutor", async () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  const r = await gw.explicarResultado(
    decisionPermitir,
    propuesta,
    session({ estado_propuesta: "ejecutada" })
  );
  assert.equal(r.salida.mensaje_padre, null);
});

test("la pasarela de explicación no expone métodos de escritura ni de evaluación", () => {
  const gw = new PomboExplanationGateway(runtimeMock());
  const nombres = Object.getOwnPropertyNames(Object.getPrototypeOf(gw));
  const prohibidos = /evaluar|aprob|ejecut|congel|tarjeta|motor|decidir/i;
  const violaciones = nombres.filter((n) => n !== "constructor" && prohibidos.test(n));
  assert.deepEqual(violaciones, []);
});
