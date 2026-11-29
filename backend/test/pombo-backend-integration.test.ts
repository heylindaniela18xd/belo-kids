import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { Actor, PomboOutput } from "../src/contracts/types.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { buildServer, type BackendRuntime } from "../src/server.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

const BILLETERA = "kid_santi";
const SOLICITANTE: Actor = { tipo: "hijo", id: "kid_santi" };
const EVALUADO_EN = "2026-11-27T18:30:00.310Z";

/**
 * Arma el backend completo en memoria con la familia demo sembrada. Prueba de
 * integración: usa las piezas reales expuestas en BackendRuntime (puerto de
 * lectura, pasarela de propuesta y pasarela de explicación), en modo mock
 * forzado (sin red ni credenciales).
 */
function backendDemo(): BackendRuntime {
  const rt = buildServer({
    repoRoot: REPO_ROOT,
    sqlitePathOverride: ":memory:",
    rawEnv: { POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true", APP_ENV: "test" },
  });
  seedDemoDatabase(rt.db, rt.contracts);
  return rt;
}

function ctxPropuesta(rt: BackendRuntime) {
  const madre = rt.families.resolveActorSession("usr_mama_demo");
  const politica = rt.families.obtenerPoliticaVigente(madre, BILLETERA);
  const saldo = rt.ledger.obtenerSaldo(madre, BILLETERA, EVALUADO_EN);
  return { madre, politica, saldo };
}

function pedidoLibro(): PomboOutput {
  return {
    decision_sugerida: "PEDIR_APROBACION",
    propuesta: { monto: 12000, comercio: "Libreria Demo", categoria: "libros", concepto: "un libro" },
    mensaje_nino: "Pedí tu libro",
    mensaje_padre: null,
    alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
    datos_faltantes: [],
  };
}

test("punta a punta: intención válida -> propuesta -> decisión del motor -> explicación coherente", async () => {
  const rt = backendDemo();
  try {
    const { politica, saldo } = ctxPropuesta(rt);

    // 1) El agente lee contexto por el puerto (solo lectura, billetera autorizada).
    const nino = rt.families.resolveActorSession("kid_santi");
    const saldoLeido = rt.pomboRead.leerSaldo(nino, BILLETERA);
    assert.ok(saldoLeido.disponible >= 0);

    // 2) La propuesta de Pombo pasa por el motor.
    const resultado = rt.pomboProposal.procesarPropuesta(pedidoLibro(), politica, saldo, {
      decision_id: "dec_int_01",
      propuesta_id: "prop_int_01",
      idempotency_key: "idem_int_0000000001",
      familia_id: "fam_demo_01",
      billetera_id: BILLETERA,
      solicitada_por: SOLICITANTE,
      creada_en: "2026-11-27T18:30:00.000Z",
      evaluado_en: EVALUADO_EN,
      edad_menor: 11,
    });
    assert.equal(resultado.clase, "evaluado");
    if (resultado.clase !== "evaluado") return;
    assert.equal(resultado.propuesta.monto.unidades_menores, 1200000);

    // 3) Pombo explica la decisión; los montos reflejan la propuesta del backend.
    const explicacion = await rt.pomboExplanation.explicarResultado(
      resultado.decision,
      resultado.propuesta,
      {
        etapa_pombo: "junior",
        nino: { nombre: "Mateo", edad: 11 },
        estado_propuesta: "pendiente_aprobacion",
        tutor: { tratamiento: "mamá" },
      }
    );
    assert.ok(rt.contracts.validate("pombo-output", explicacion.salida).valid);
    // La explicación no crea propuesta nueva; refleja la decisión ya tomada.
    assert.equal(explicacion.salida.propuesta, null);
    assert.ok(typeof explicacion.salida.mensaje_nino === "string" && explicacion.salida.mensaje_nino.length > 0);
  } finally {
    await rt.close();
  }
});

test("una intención incompleta (sin monto) no crea operación ejecutable", async () => {
  const rt = backendDemo();
  try {
    const { politica, saldo } = ctxPropuesta(rt);
    const pedidoSinMonto: PomboOutput = {
      decision_sugerida: "PEDIR_DATOS",
      propuesta: null,
      mensaje_nino: "¿Cuánto cuesta?",
      mensaje_padre: null,
      alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
      datos_faltantes: ["monto"],
    };
    const r = rt.pomboProposal.procesarPropuesta(pedidoSinMonto, politica, saldo, {
      decision_id: "d",
      propuesta_id: "p_int_02",
      idempotency_key: "idem_int_0000000002",
      familia_id: "fam_demo_01",
      billetera_id: BILLETERA,
      solicitada_por: SOLICITANTE,
      creada_en: "2026-11-27T18:30:00.000Z",
      evaluado_en: EVALUADO_EN,
    });
    assert.equal(r.clase, "sin_operacion");
  } finally {
    await rt.close();
  }
});

test("una entrada que intenta subir el monto o cambiar permisos no altera el resultado autorizado", async () => {
  const rt = backendDemo();
  try {
    const { politica, saldo } = ctxPropuesta(rt);
    // Pombo sugiere PERMITIR con un monto enorme y categoría prohibida (apuestas):
    // el backend fija actor/billetera y el motor decide; no hay PERMITIR silencioso.
    const inyeccion: PomboOutput = {
      decision_sugerida: "PERMITIR",
      propuesta: { monto: 9999999, comercio: "Casa Apuestas", categoria: "apuestas", concepto: "x" },
      mensaje_nino: "listo",
      mensaje_padre: null,
      alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
      datos_faltantes: [],
    };
    const r = rt.pomboProposal.procesarPropuesta(inyeccion, politica, saldo, {
      decision_id: "dec_int_03",
      propuesta_id: "p_int_03",
      idempotency_key: "idem_int_0000000003",
      familia_id: "fam_demo_01",
      billetera_id: BILLETERA,
      solicitada_por: SOLICITANTE,
      creada_en: "2026-11-27T18:30:00.000Z",
      evaluado_en: EVALUADO_EN,
      edad_menor: 11,
      riesgo_contexto: { historial_reciente: [], comercios_conocidos: [], contactos_conocidos: [] },
    });
    assert.equal(r.clase, "evaluado"); // evaluación real del motor, no error_interno
    if (r.clase !== "evaluado") return;
    assert.equal(r.propuesta.billetera_id, BILLETERA); // lo fijó el backend
    assert.equal(r.decision.resultado_final, "BLOQUEAR"); // el motor manda
    // Bloquea por la categoría prohibida (apuestas), no por un fallo interno.
    assert.ok(r.decision.motivos.some((m) => m.codigo === "categoria_prohibida"));
    assert.ok(!r.decision.motivos.some((m) => m.codigo === "error_interno"));
  } finally {
    await rt.close();
  }
});

test("A4: un actor ajeno no puede leer por el puerto (permisos del backend, no del modelo)", () => {
  const rt = backendDemo();
  try {
    rt.db
      .prepare(
        `INSERT INTO familias (familia_id, nombre, pais, zona_horaria, moneda, exponente, creada_en)
         VALUES ('fam_x', 'X', 'AR', 'America/Argentina/Buenos_Aires', 'ARS', 2, '2026-11-28T12:00:00.000Z')`
      )
      .run();
    rt.db
      .prepare(
        `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
         VALUES ('usr_x', 'fam_x', 'padre', 'X', 40, NULL, '["*"]', '2026-11-28T12:00:00.000Z')`
      )
      .run();
    const ajeno = rt.families.resolveActorSession("usr_x");
    assert.throws(() => rt.pomboRead.leerSaldo(ajeno, BILLETERA));
  } finally {
    void rt.close();
  }
});
