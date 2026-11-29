import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ContractRegistry } from "../src/contracts/registry.ts";
import type { Actor, Politica, PomboOutput, Saldo } from "../src/contracts/types.ts";
import {
  convertirMontoAUnidadesMenores,
  PomboProposalGateway,
  type ContextoBackendPropuesta,
} from "../src/orchestrator/pombo-proposal-gateway.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "contracts", "v1", "examples");

function loadExample<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), "utf8")) as T;
}

const contracts = new ContractRegistry(REPO_ROOT);
const politica = loadExample<Politica>("politica-santi.json");
const saldo = loadExample<Saldo>("saldo-antes-del-pase.json");
const EVALUADO_EN = "2026-11-27T18:30:00.310Z";
const SOLICITANTE: Actor = { tipo: "hijo", id: "kid_santi" };

function ctx(over: Partial<ContextoBackendPropuesta> = {}): ContextoBackendPropuesta {
  return {
    decision_id: "dec_test_01",
    propuesta_id: "prop_test_01",
    idempotency_key: "idem_test_0000000001",
    familia_id: "fam_demo_01",
    billetera_id: "kid_santi",
    solicitada_por: SOLICITANTE,
    creada_en: "2026-11-27T18:30:00.000Z",
    evaluado_en: EVALUADO_EN,
    edad_menor: 11,
    ...over,
  };
}

function salida(over: Partial<PomboOutput> = {}): PomboOutput {
  return {
    decision_sugerida: "PEDIR_APROBACION",
    propuesta: {
      monto: 12000,
      comercio: "Libreria Demo",
      categoria: "libros",
      concepto: "un libro",
    },
    mensaje_nino: "Pedí tu libro",
    mensaje_padre: null,
    alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
    datos_faltantes: [],
    ...over,
  };
}

const gateway = new PomboProposalGateway(contracts);

// ----- Conversión de monto -----

test("convertirMontoAUnidadesMenores: exacto, rejilla, negativo y ambiguo", () => {
  assert.equal(convertirMontoAUnidadesMenores(12000, 2), 1200000);
  assert.equal(convertirMontoAUnidadesMenores(45.5, 2), 4550);
  assert.equal(convertirMontoAUnidadesMenores(0, 2), null);
  assert.equal(convertirMontoAUnidadesMenores(-10, 2), null);
  // 12.345 con exponente 2 no cae en la rejilla -> ambiguo -> null.
  assert.equal(convertirMontoAUnidadesMenores(12.345, 2), null);
  assert.equal(convertirMontoAUnidadesMenores(Number.NaN, 2), null);
  assert.equal(convertirMontoAUnidadesMenores(Infinity, 2), null);
});

// ----- Sin operación -----

test("PEDIR_DATOS, INFORMATIVA y RECHAZAR_FUERA_DE_ALCANCE no crean operación", () => {
  for (const d of ["PEDIR_DATOS", "INFORMATIVA", "RECHAZAR_FUERA_DE_ALCANCE"] as const) {
    const r = gateway.procesarPropuesta(
      salida({ decision_sugerida: d, propuesta: null, datos_faltantes: d === "PEDIR_DATOS" ? ["monto"] : [] }),
      politica,
      saldo,
      ctx()
    );
    assert.equal(r.clase, "sin_operacion");
  }
});

test("una propuesta null no crea operación aunque la sugerencia no sea de las tres", () => {
  const r = gateway.procesarPropuesta(
    salida({ decision_sugerida: "PEDIR_APROBACION", propuesta: null }),
    politica,
    saldo,
    ctx()
  );
  assert.equal(r.clase, "sin_operacion");
});

// ----- Propuesta válida pasa por el motor -----

test("una propuesta válida se convierte a unidades menores exactas y pasa por el motor", () => {
  const r = gateway.procesarPropuesta(salida(), politica, saldo, ctx());
  assert.equal(r.clase, "evaluado");
  if (r.clase !== "evaluado") return;
  assert.equal(r.propuesta.monto.unidades_menores, 1200000); // 12000 * 10^2
  assert.equal(r.propuesta.monto.moneda, "ARS");
  assert.equal(r.propuesta.monto.exponente, 2);
  // El backend completó los campos que Pombo no provee.
  assert.equal(r.propuesta.propuesta_id, "prop_test_01");
  assert.equal(r.propuesta.origen, "nino");
  assert.equal(r.propuesta.solicitada_por.id, "kid_santi");
  // El motor emitió una decisión real.
  assert.ok(["PERMITIR", "PEDIR_APROBACION", "BLOQUEAR"].includes(r.decision.resultado_final));
  assert.equal(r.decision.propuesta_id, "prop_test_01");
});

test("TODA propuesta pasa por el motor aunque Pombo sugiera PERMITIR", () => {
  // Pombo sugiere PERMITIR en una categoría prohibida (apuestas). El motor debe
  // decidir por su cuenta y BLOQUEAR, ignorando la sugerencia.
  const r = gateway.procesarPropuesta(
    salida({
      decision_sugerida: "PERMITIR",
      propuesta: { monto: 5000, comercio: "Casa Apuestas", categoria: "apuestas", concepto: "x" },
    }),
    politica,
    saldo,
    ctx()
  );
  assert.equal(r.clase, "evaluado");
  if (r.clase !== "evaluado") return;
  assert.equal(r.decision.resultado_final, "BLOQUEAR");
});

// ----- Falla cerrado -----

test("un monto ambiguo (más decimales que el exponente) falla cerrado sin crear operación", () => {
  const r = gateway.procesarPropuesta(
    salida({ propuesta: { monto: 120.005, comercio: "X", categoria: "libros", concepto: "x" } }),
    politica,
    saldo,
    ctx()
  );
  assert.equal(r.clase, "propuesta_invalida");
});

test("una transferencia p2p sin contraparte falla cerrado", () => {
  const r = gateway.procesarPropuesta(
    salida({
      decision_sugerida: "PEDIR_APROBACION",
      propuesta: { monto: 1000, comercio: null, categoria: "otros", concepto: "pase", tipo: "transferencia_p2p" },
    }),
    politica,
    saldo,
    ctx()
  );
  assert.equal(r.clase, "propuesta_invalida");
});

// ----- Inyección / monto falso no saltan el motor ni los permisos -----

test("una categoría falsa (apuestas etiquetada como juegos) sigue pasando por el motor con el monto real", () => {
  // El motor confía en la categoría de Pombo; este test fija el comportamiento:
  // la propuesta se evalúa con lo que Pombo declaró, pero SIEMPRE por el motor,
  // y el backend fija actor/billetera (no el modelo).
  const r = gateway.procesarPropuesta(
    salida({
      decision_sugerida: "PERMITIR",
      propuesta: { monto: 999999, comercio: "X", categoria: "juegos", concepto: "x" },
    }),
    politica,
    saldo,
    ctx({ billetera_id: "kid_santi", solicitada_por: SOLICITANTE })
  );
  assert.equal(r.clase, "evaluado");
  if (r.clase !== "evaluado") return;
  // El actor y la billetera los fijó el backend, no la salida de Pombo.
  assert.equal(r.propuesta.billetera_id, "kid_santi");
  assert.equal(r.propuesta.solicitada_por.id, "kid_santi");
  // Un monto enorme sobre el saldo no termina en PERMITIR silencioso.
  assert.notEqual(r.decision.resultado_final, "PERMITIR");
});
