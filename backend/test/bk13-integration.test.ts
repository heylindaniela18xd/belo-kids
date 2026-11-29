import assert from "node:assert/strict";
import test from "node:test";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { buildServer } from "../src/server.ts";

function createTestServer(fixedIso = "2026-11-28T15:00:00.000Z") {
  let current = new Date(fixedIso);
  const runtime = buildServer({
    sqlitePathOverride: ":memory:",
    rawEnv: {
      APP_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3000",
      BELO_PROVIDER: "mock",
      BELO_REAL_ENABLED: "false",
      POMBO_PROVIDER: "mock",
      POMBO_FORCE_MOCK: "true",
    },
    clock: () => new Date(current.getTime()),
  });
  seedDemoDatabase(runtime.db, runtime.contracts);
  return {
    runtime,
    advanceSeconds(sec: number) {
      current = new Date(current.getTime() + sec * 1000);
    },
  };
}

test("BK-13 static assets: sirve /, /padre, /kids, shared CSS y PNGs BK-21, bloqueando path traversal", async () => {
  const { runtime } = createTestServer();
  try {
    for (const url of [
      "/",
      "/padre",
      "/kids",
      "/app/styles.css",
      "/app/app-shared.js",
      "/app/padre.js",
      "/app/kids.js",
      "/shared/base.css",
      "/pombo/nino/pombo-nino-base.png",
      "/avatars/leo.svg",
    ]) {
      const res = await runtime.app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200, `Esperaba 200 para ${url}, recibido ${res.statusCode}`);
    }

    const traversal = await runtime.app.inject({
      method: "GET",
      url: "/app/..%2Fpackage.json",
    });
    assert.ok(
      traversal.statusCode === 400 || traversal.statusCode === 403 || traversal.statusCode === 404,
      `Path traversal debe ser rechazado, recibido ${traversal.statusCode}`
    );

    const beloRealRoute = await runtime.app.inject({
      method: "GET",
      url: "/belo/conexion?clave=fake",
    });
    assert.equal(beloRealRoute.statusCode, 404);
  } finally {
    await runtime.close();
  }
});

test("BK-13 E2E dos sesiones: mesada, compra permitida, aprobacion por umbral con Pombo espejo, bloqueo y recarga persistente", async () => {
  const { runtime } = createTestServer();
  try {
    // 1. Sesión Padre: verifica enlace público simulado (belo_real_enabled === false)
    const sessionRes = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/session",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(sessionRes.statusCode, 200);
    const sessionBody = sessionRes.json();
    assert.equal(sessionBody.belo_real_enabled, false);
    assert.equal(sessionBody.actor.rol, "padre");
    assert.ok(sessionBody.hijos.some((h: { billetera_id: string }) => h.billetera_id === "kid_santi"));

    // 2. Mesada de $50.000 (20% -> $10.000 a bici, $40.000 a disponible => disponible $60.000, bici $70.000)
    const mesadaRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/billeteras/kid_santi/mesadas",
      headers: {
        "x-actor-id": "usr_mama_demo",
        "idempotency-key": "bk13_mesada_000001",
      },
      payload: { unidades_menores: 5000000 },
    });
    assert.equal(mesadaRes.statusCode, 200);

    // 3. Kids compra permitida: Libro $12.000 -> ejecutada, quedan $48.000
    const libroRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "bk13_libro_0000001",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        categoria: "educacion",
        monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
        comercio: { nombre: "Librería Escolar" },
      },
    });
    assert.equal(libroRes.statusCode, 200);
    assert.equal(libroRes.json().estado, "ejecutada");

    // 4. Kids solicita Pase de juego $45.000 -> esperando_aprobacion
    const paseRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "bk13_pase_00000001",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        categoria: "juegos",
        monto: { unidades_menores: 4500000, exponente: 2, moneda: "ARS" },
        comercio: { nombre: "Tienda de Juegos" },
      },
    });
    assert.equal(paseRes.statusCode, 200);
    const paseKids = paseRes.json();
    assert.equal(paseKids.estado, "pendiente_aprobacion");

    // 5. Explicación par espejo de Pombo (respaldo determinista, sin bloquear)
    const pomboRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/pombo/explicar",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {
        billetera_id: "kid_santi",
        propuesta_id: paseKids.propuesta_id,
      },
    });
    assert.equal(pomboRes.statusCode, 200);
    const pomboBody = pomboRes.json();
    assert.equal(pomboBody.origen, "mock");
    assert.ok(typeof pomboBody.mensaje_nino === "string" && pomboBody.mensaje_nino.length > 0);
    assert.ok(typeof pomboBody.mensaje_padre === "string" && pomboBody.mensaje_padre.length > 0);

    // 6. Padre consulta estado y aprueba la solicitud pendiente
    const padreEstadoRes = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/estado",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(padreEstadoRes.statusCode, 200);
    const padreEstado = padreEstadoRes.json();
    const pendientes = padreEstado.bandeja_padre.aprobaciones.filter(
      (a: { estado: string }) => a.estado === "pendiente"
    );
    assert.equal(pendientes.length, 1);
    const pendingAp = pendientes[0];

    const approveRes = await runtime.app.inject({
      method: "POST",
      url: `/api/v1/aprobaciones/${pendingAp.aprobacion_id}/decision`,
      headers: {
        "x-actor-id": "usr_mama_demo",
        "idempotency-key": "bk13_dec_approve_01",
      },
      payload: {
        resultado: "aprobar",
        hash_propuesta: pendingAp.hash_propuesta,
        canal: "app_padre",
      },
    });
    assert.equal(approveRes.statusCode, 200);
    assert.equal(approveRes.json().estado, "ejecutada");

    // 7. Recarga desde sesión Kids conserva el estado real ($3.000 disponibles, propuesta ejecutada)
    const kidsEstadoRes = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/estado",
      headers: { "x-actor-id": "kid_santi" },
    });
    assert.equal(kidsEstadoRes.statusCode, 200);
    const kidsEstado = kidsEstadoRes.json();
    assert.equal(kidsEstado.saldo.disponible, 300000);
    assert.equal(kidsEstado.saldo.ahorrado_en_metas, 7000000);
    assert.equal(kidsEstado.propuestas_kids[0].estado, "ejecutada");

    // 8. Bloqueo por categoría prohibida (apuestas) sin débito
    const blockRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "bk13_block_0000001",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        categoria: "apuestas",
        monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
        comercio: { nombre: "Casino Online" },
      },
    });
    assert.equal(blockRes.statusCode, 200);
    assert.equal(blockRes.json().estado, "bloqueada");
  } finally {
    await runtime.close();
  }
});

test("BK-13 permisos BK-9/BK-20: extracto CSV, reporte anual solo Titular, congelar/descongelar y alta con TyC", async () => {
  const { runtime } = createTestServer();
  try {
    // Extracto mensual CSV (Titular)
    const csvRes = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/extractos/2026-11?format=csv",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(csvRes.statusCode, 200);
    assert.match(csvRes.headers["content-type"] as string, /text\/csv/);
    assert.match(csvRes.body, /mov_seed_mesada_01/);

    // Reporte anual: Co-tutor recibe 403; Titular recibe 200 en JSON y CSV
    const cotutorAnnual = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/reporte-anual/2026",
      headers: { "x-actor-id": "usr_cotutor_demo" },
    });
    assert.equal(cotutorAnnual.statusCode, 403);

    const titularAnnualCsv = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/reporte-anual/2026?format=csv",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(titularAnnualCsv.statusCode, 200);
    assert.match(titularAnnualCsv.body, /anio_fiscal,2026/);

    // Co-tutor puede congelar pero NO descongelar ni editar política
    const freezeRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/billeteras/kid_santi/congelar",
      headers: { "x-actor-id": "usr_cotutor_demo" },
      payload: {},
    });
    assert.equal(freezeRes.statusCode, 200);

    const cotutorUnfreeze = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/billeteras/kid_santi/descongelar",
      headers: { "x-actor-id": "usr_cotutor_demo" },
      payload: {},
    });
    assert.equal(cotutorUnfreeze.statusCode, 403);

    const titularUnfreeze = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/billeteras/kid_santi/descongelar",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {},
    });
    assert.equal(titularUnfreeze.statusCode, 200);
    assert.equal(titularUnfreeze.json().saldo.estado_billetera, "activa");

    // Alta de nuevo hijo exige TyC aceptado
    const failAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: { nombre: "Sofi", edad: 15, pais: "AR", tyc_aceptado: false },
    });
    assert.equal(failAlta.statusCode, 422);

    const okAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: { nombre: "Sofi", edad: 15, pais: "AR", tyc_aceptado: true },
    });
    assert.equal(okAlta.statusCode, 201);
    assert.equal(okAlta.json().perfil.plantilla_edad, "14_17");
  } finally {
    await runtime.close();
  }
});
