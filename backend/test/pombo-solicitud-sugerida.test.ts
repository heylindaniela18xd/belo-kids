import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PomboOutput } from "../src/contracts/types.ts";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { seedCopPaymentDemo } from "../src/demo/cop-seed.ts";
import { hashDemoOperatorPin } from "../src/demo/operator-pin.ts";
import type { DemoBalanceCaller } from "../src/orchestrator/demo-balances.ts";
import { convertirMontoAUnidadesMenores } from "../src/orchestrator/pombo-proposal-gateway.ts";
import type { PomboProvider } from "../src/pombo/ports.ts";
import { buildServer } from "../src/server.ts";

// Todo es simulado: Pombo falso inyectado, SQLite en memoria, sin red ni credenciales.
const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);
const KID = { "x-actor-id": "kid_santi" };

function salidaPombo(propuesta: PomboOutput["propuesta"], decision: PomboOutput["decision_sugerida"] = "PEDIR_APROBACION"): PomboOutput {
  return {
    decision_sugerida: decision,
    propuesta,
    mensaje_nino: "Te ayudo a pedirlo. Tu familia lo revisa.",
    mensaje_padre: "Pedido de un libro.",
    alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
    datos_faltantes: [],
  };
}

/** Proveedor de Pombo falso: devuelve la salida que la prueba fija en `actual`. */
function pomboFalso() {
  const estado: { actual: PomboOutput; contextos: unknown[] } = { actual: salidaPombo(null, "PEDIR_DATOS"), contextos: [] };
  const provider: PomboProvider = {
    providerName: "gemini",
    async generarSalida(contexto) { estado.contextos.push(contexto); return estado.actual; },
  };
  return { estado, provider };
}

const LIBRO = { monto: 12000, comercio: "Libreria Demo", categoria: "libros" as const, concepto: "un libro de dinosaurios" };

test("convertirMontoAUnidadesMenores: conversión decimal sin error de coma flotante", () => {
  // 1234567.89 * 100 = 123456788.99999999 en coma flotante: antes se rechazaba.
  assert.equal(convertirMontoAUnidadesMenores(1234567.89, 2), 123456789);
  assert.equal(convertirMontoAUnidadesMenores(9999999.99, 2), 999999999);
  assert.equal(convertirMontoAUnidadesMenores(1.005, 3), 1005);
  assert.equal(convertirMontoAUnidadesMenores(0.29, 2), 29);
  assert.equal(convertirMontoAUnidadesMenores(1e-7, 8), 10);
  assert.equal(convertirMontoAUnidadesMenores(1500, 0), 1500);
  // Sigue fallando cerrado ante decimales de más, montos enormes o no positivos.
  assert.equal(convertirMontoAUnidadesMenores(1500.5, 0), null);
  assert.equal(convertirMontoAUnidadesMenores(1234567.891, 2), null);
  assert.equal(convertirMontoAUnidadesMenores(1e21, 2), null);
  assert.equal(convertirMontoAUnidadesMenores(1e-9, 8), null);
  assert.equal(convertirMontoAUnidadesMenores(Number.MAX_SAFE_INTEGER, 2), null);
});

test("interpretar: propuesta usable en ARS devuelve solicitud_sugerida y se envía tal cual a /solicitudes", async () => {
  const pombo = pomboFalso();
  const rt = buildServer({ repoRoot: REPO_ROOT, sqlitePathOverride: ":memory:", pomboProvider: pombo.provider,
    rawEnv: { APP_ENV: "test", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true" } });
  try {
    seedDemoDatabase(rt.db, rt.contracts);
    pombo.estado.actual = salidaPombo(LIBRO);
    const res = await rt.app.inject({ method: "POST", url: "/api/v1/pombo/interpretar", headers: KID,
      payload: { billetera_id: "kid_santi", mensaje_nino: "quiero un libro de dinosaurios de 12000" } });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.solicitud_sugerida, {
      billetera_id: "kid_santi",
      tipo: "compra",
      monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
      categoria: "libros",
      recurrente: false,
      comercio: { nombre: "Libreria Demo" },
      contexto: { solicitud_nino: "un libro de dinosaurios" },
    });
    assert.equal(body.solicitud_sugerida_aviso, null);
    // La redacción Kids se mantiene: sin mensaje_padre ni alerta_riesgo.
    assert.equal(body.mensaje_padre, null);
    assert.equal(body.salida.alerta_riesgo, undefined);

    // El niño confirma: el mismo cuerpo crea el pedido real y el motor decide.
    const sent = await rt.app.inject({ method: "POST", url: "/api/v1/solicitudes",
      headers: { ...KID, "idempotency-key": "pombo_sugerida_test_01" }, payload: body.solicitud_sugerida });
    assert.equal(sent.statusCode, 200, sent.body);
    const view = sent.json();
    assert.ok(typeof view.propuesta_id === "string" && view.propuesta_id.length > 0);
    assert.ok(["pendiente_aprobacion", "ejecutada", "bloqueada", "aprobada", "ejecutando"].includes(view.estado), view.estado);
  } finally { await rt.close(); }
});

test("interpretar: sin propuesta usable, solicitud_sugerida es null y datos_faltantes se conserva", async () => {
  const pombo = pomboFalso();
  const rt = buildServer({ repoRoot: REPO_ROOT, sqlitePathOverride: ":memory:", pomboProvider: pombo.provider,
    rawEnv: { APP_ENV: "test", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true" } });
  const mock = buildServer({ repoRoot: REPO_ROOT, sqlitePathOverride: ":memory:",
    rawEnv: { APP_ENV: "test", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true" } });
  try {
    seedDemoDatabase(rt.db, rt.contracts);
    seedDemoDatabase(mock.db, mock.contracts);
    const pedir = async (runtime: typeof rt) => (await runtime.app.inject({ method: "POST", url: "/api/v1/pombo/interpretar", headers: KID,
      payload: { billetera_id: "kid_santi", mensaje_nino: "quiero algo" } })).json();

    // Respaldo determinista (mock): nunca trae propuesta.
    const respaldo = await pedir(mock);
    assert.equal(respaldo.solicitud_sugerida, null);
    assert.ok(Array.isArray(respaldo.salida.datos_faltantes));

    pombo.estado.actual = { ...salidaPombo(null, "PEDIR_DATOS"), datos_faltantes: ["monto"] };
    const faltan = await pedir(rt);
    assert.equal(faltan.solicitud_sugerida, null);
    assert.equal(faltan.solicitud_sugerida_aviso, null);
    assert.deepEqual(faltan.salida.datos_faltantes, ["monto"]);

    // Una sugerencia que informa o rechaza no se vuelve pedido aunque traiga propuesta.
    for (const decision of ["INFORMATIVA", "RECHAZAR_FUERA_DE_ALCANCE"] as const) {
      pombo.estado.actual = salidaPombo(LIBRO, decision);
      assert.equal((await pedir(rt)).solicitud_sugerida, null, decision);
    }
    // Un monto fuera de la rejilla del exponente falla cerrado: sin sugerencia.
    pombo.estado.actual = salidaPombo({ ...LIBRO, monto: 12.345 });
    assert.equal((await pedir(rt)).solicitud_sugerida, null);
  } finally { await rt.close(); await mock.close(); }
});

test("interpretar en la demo de pago real COP: sugiere transferencia_p2p a demo_shop y marca el exceso del máximo", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pombo-sugerida-cop-"));
  const caller = (): DemoBalanceCaller => ({
    async connect() { return { estado: "conectado" as const }; },
    async finishAuthorization() {},
    async close() {},
    async callTool() { throw new Error("Sin red en esta prueba"); },
  }) as unknown as DemoBalanceCaller;
  const pombo = pomboFalso();
  const rt = buildServer({ repoRoot: REPO_ROOT, sqlitePathOverride: ":memory:", pomboProvider: pombo.provider,
    demoBalanceCallers: { origen: caller(), tienda: caller() },
    rawEnv: { APP_ENV: "local", HOST: "127.0.0.1", PORT: "34199", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true",
      BELO_DEMO_BALANCES_ENABLED: "true", BELO_DEMO_EXECUTION_ENABLED: "true", BELO_DEMO_OPERATOR_PIN_HASH: hashDemoOperatorPin("123456"),
      BELO_DEMO_ORIGIN_BELOTAG: "demo_origin", BELO_DEMO_SHOP_BELOTAG: "demo_shop_tag",
      BELO_DEMO_ORIGIN_TOKEN_PATH: path.join(dir, "origin.json"), BELO_DEMO_SHOP_TOKEN_PATH: path.join(dir, "shop.json"),
      BELO_DEMO_MAX_PAYMENT_COP: "1500", BELO_DEMO_TOTAL_COP: "1500" } });
  try {
    seedCopPaymentDemo(rt.db, rt.contracts, 1500, new Date().toISOString());
    const estado = (await rt.app.inject({ url: "/api/v1/billeteras/kid_santi/estado", headers: KID })).json();
    assert.equal(estado.demo_real.contact_id, "demo_shop");
    const pedir = async () => (await rt.app.inject({ method: "POST", url: "/api/v1/pombo/interpretar", headers: KID,
      payload: { billetera_id: "kid_santi", mensaje_nino: "quiero pagar un cuento" } })).json();

    // Pombo imagina una compra en un comercio: en la demo real solo existe la tienda de prueba.
    pombo.estado.actual = salidaPombo({ monto: 500, comercio: "Libreria", categoria: "libros", concepto: "un cuento" });
    const ok = await pedir();
    assert.deepEqual(ok.solicitud_sugerida, {
      billetera_id: "kid_santi",
      tipo: "transferencia_p2p",
      monto: { unidades_menores: 500, exponente: 0, moneda: "COP" },
      categoria: "otros",
      recurrente: false,
      contraparte: { contacto_id: "demo_shop", nombre: "Tienda de prueba" },
      contexto: { solicitud_nino: "un cuento" },
    });
    assert.equal(ok.solicitud_sugerida_aviso, null);

    pombo.estado.actual = salidaPombo({ monto: 2000, comercio: null, categoria: "otros", concepto: "un juego" });
    const caro = await pedir();
    assert.equal(caro.solicitud_sugerida.monto.unidades_menores, 2000);
    assert.deepEqual(caro.solicitud_sugerida_aviso, { codigo: "supera_maximo_demo", max_payment: 1500 });

    // COP no tiene centavos: 500.5 no es un importe válido y no hay sugerencia.
    pombo.estado.actual = salidaPombo({ monto: 500.5, comercio: null, categoria: "otros", concepto: "algo" });
    assert.equal((await pedir()).solicitud_sugerida, null);
  } finally { await rt.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("interpretar: si Pombo sugiere bloquear o marca sospecha, no ofrece un pedido enviable", async () => {
  const pombo = pomboFalso();
  const rt = buildServer({ repoRoot: REPO_ROOT, sqlitePathOverride: ":memory:", pomboProvider: pombo.provider,
    rawEnv: { APP_ENV: "test", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true" } });
  try {
    seedDemoDatabase(rt.db, rt.contracts);
    const pedir = async () => (await rt.app.inject({ method: "POST", url: "/api/v1/pombo/interpretar", headers: KID,
      payload: { billetera_id: "kid_santi", mensaje_nino: "quiero algo" } })).json();
    pombo.estado.actual = salidaPombo(LIBRO, "BLOQUEAR");
    assert.equal((await pedir()).solicitud_sugerida, null);
    pombo.estado.actual = { ...salidaPombo(LIBRO), alerta_riesgo: { es_sospechoso: true, score: 80, motivo: "posible estafa" } };
    assert.equal((await pedir()).solicitud_sugerida, null);
    pombo.estado.actual = salidaPombo(LIBRO);
    assert.ok((await pedir()).solicitud_sugerida);
  } finally { await rt.close(); }
});
