import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { formatMonthlyStatementCsv } from "../src/api/csv-reports.ts";
import { buildExplicacionContexto, buildInterpretacionContexto } from "../src/api/pombo-context.ts";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { buildServer } from "../src/server.ts";

const AR_TYC_BLOCKS = ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"].map(
  (bloque_id) => ({ bloque_id, aceptado: true })
);

function createTestServer(
  fixedIso = "2026-11-28T15:00:00.000Z",
  extraEnv: Record<string, string | undefined> = {}
) {
  let current = new Date(fixedIso);
  const runtime = buildServer({
    sqlitePathOverride: ":memory:",
    rawEnv: {
      APP_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3000",
      DEMO_RESET_ENABLED: "true",
      BELO_PROVIDER: "mock",
      BELO_REAL_ENABLED: "false",
      POMBO_PROVIDER: "mock",
      POMBO_FORCE_MOCK: "true",
      ...extraEnv,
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
      assert.equal(res.headers["x-frame-options"], "DENY");
      assert.ok(typeof res.headers["content-security-policy"] === "string");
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
    //    y recorta politica + omite saldo duplicado en propuestas_kids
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
    assert.equal("saldo" in kidsEstado.propuestas_kids[0], false);
    assert.equal("reglas" in kidsEstado.politica, false);
    assert.equal(kidsEstado.politica.umbral_unidades_menores, 3000000);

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

    // Alta de nuevo hijo exige TyC por bloque, rechaza campos extra/saldo inicial y crea en $0
    const failAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {
        nombre: "Sofi",
        edad: 15,
        tyc: { version_documento: "v1.0.0-AR", bloques: AR_TYC_BLOCKS.slice(0, 4) },
      },
    });
    assert.equal(failAlta.statusCode, 422);

    const extraFieldAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {
        nombre: "Sofi",
        edad: 15,
        saldo_inicial_unidades_menores: 1e300,
        tyc: { version_documento: "v1.0.0-AR", bloques: AR_TYC_BLOCKS },
      },
    });
    assert.equal(extraFieldAlta.statusCode, 422);

    const okAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {
        nombre: "Sofi",
        edad: 15,
        tyc: { version_documento: "v1.0.0-AR", bloques: AR_TYC_BLOCKS },
      },
    });
    assert.equal(okAlta.statusCode, 201);
    assert.equal(okAlta.json().perfil.plantilla_edad, "14_17");
    assert.equal(okAlta.json().saldo.disponible, 0);

    // Edad fuera de rango 6..17 es rechazada antes de escribir filas
    const badAgeAlta = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/hijos",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {
        nombre: "Mayor",
        edad: 20,
        tyc: { version_documento: "v1.0.0-AR", bloques: AR_TYC_BLOCKS },
      },
    });
    assert.equal(badAgeAlta.statusCode, 422);
    const orphanCount = runtime.db
      .prepare("SELECT COUNT(*) AS n FROM usuarios WHERE nombre = 'Mayor'")
      .get() as { n: number };
    assert.equal(orphanCount.n, 0);
  } finally {
    await runtime.close();
  }
});

test("BK-13 review regressions: redaccion Kids en Pombo, RBAC en demo/reset, validacion de entrada Gemini y categorias Kids", async () => {
  const { runtime } = createTestServer();
  try {
    // 1. Crear propuesta y verificar que /pombo/explicar redacta mensaje_padre y alerta_riesgo para rol hijo
    const reqRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "bk13_redact_test_01",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        categoria: "comida",
        monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
        comercio: { nombre: "Kiosco del Club" },
      },
    });
    assert.equal(reqRes.statusCode, 200);
    const propuestaId = reqRes.json().propuesta_id;

    const pomboKidsRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/pombo/explicar",
      headers: { "x-actor-id": "kid_santi" },
      payload: { billetera_id: "kid_santi", propuesta_id: propuestaId },
    });
    assert.equal(pomboKidsRes.statusCode, 200);
    const pomboKids = pomboKidsRes.json();
    assert.ok(typeof pomboKids.mensaje_nino === "string" && pomboKids.mensaje_nino.length > 0);
    assert.equal(pomboKids.mensaje_padre, null);
    assert.equal("alerta_riesgo" in pomboKids.salida, false);
    assert.equal("mensaje_padre" in pomboKids.salida, false);

    // 2. /pombo/interpretar rechaza mensaje_nino > 500 caracteres y redacta salida para Kids
    const tooLongRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/pombo/interpretar",
      headers: { "x-actor-id": "kid_santi" },
      payload: { billetera_id: "kid_santi", mensaje_nino: "a".repeat(501) },
    });
    assert.equal(tooLongRes.statusCode, 422);

    const interpKidsRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/pombo/interpretar",
      headers: { "x-actor-id": "kid_santi" },
      payload: { billetera_id: "kid_santi", mensaje_nino: "Quiero comprar un libro de 12000 pesos" },
    });
    assert.equal(interpKidsRes.statusCode, 200);
    assert.equal(interpKidsRes.json().mensaje_padre, null);
    assert.equal("alerta_riesgo" in interpKidsRes.json().salida, false);

    // 3. Los constructores de contexto cumplen los esquemas de entrada de Gemini (validateEntry)
    const expCtx = buildExplicacionContexto({
      plantillaEdad: "10_13",
      ninoNombre: "Santi con nombre largo".repeat(3),
      ninoEdad: 11,
      propuesta: {
        tipo: "compra",
        categoria: "libros",
        recurrente: false,
        monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
        comercio: { nombre: "Librería ".repeat(15) },
      },
      estadoPropuesta: "ejecutada",
      decision: {
        resultado_final: "PERMITIR",
        momento: "evaluacion_inicial",
        motivos: [],
        acciones: [],
        ttl_aprobacion_segundos: null,
      },
      saldo: {
        estado_billetera: "activa",
        disponible: 800000,
        moneda: "ARS",
        exponente: 2,
      },
    });
    const expValid = runtime.contracts.validateEntry("explicacion", {
      schema_version: "1.0.0",
      etapa_pombo: expCtx.etapa_pombo,
      nino: expCtx.nino,
      tutor: expCtx.tutor,
      propuesta: expCtx.propuesta,
      estado_propuesta: expCtx.estado_propuesta,
      decision: expCtx.decision,
      saldo: expCtx.saldo,
      textos: expCtx.textos,
    });
    assert.equal(expValid.valid, true, JSON.stringify(expValid.errors));

    const intCtx = buildInterpretacionContexto({
      turnoId: "turno_12345678",
      plantillaEdad: "10_13",
      ninoNombre: "Santi",
      ninoEdad: 11,
      moneda: "ARS",
      mensajeNino: "Quiero comprar un libro",
    });
    const intValid = runtime.contracts.validateEntry("interpretacion", {
      schema_version: "1.0.0",
      turno_id: intCtx.turno_id,
      etapa_pombo: intCtx.etapa_pombo,
      nino: intCtx.nino,
      billetera: intCtx.billetera,
      mensaje_nino: intCtx.mensaje_nino,
    });
    assert.equal(intValid.valid, true, JSON.stringify(intValid.errors));

    // 4. POST /demo/reset exige Titular y rechaza anónimos, Kids y Co-tutor
    const anonReset = await runtime.app.inject({ method: "POST", url: "/api/v1/demo/reset" });
    assert.equal(anonReset.statusCode, 401);

    const kidReset = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "kid_santi" },
    });
    assert.equal(kidReset.statusCode, 403);

    const cotutorReset = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_cotutor_demo" },
    });
    assert.equal(cotutorReset.statusCode, 403);

    const titularReset = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(titularReset.statusCode, 200);

    // 5. Verificar que todas las categorías del <select> de frontend/kids.js son válidas en contrato
    const repoRoot = resolveRepoRootFromModuleDir(import.meta.dirname);
    const kidsJs = readFileSync(path.join(repoRoot, "frontend", "kids.js"), "utf8");
    const validCategories = new Set([
      "juegos",
      "comida",
      "transporte",
      "libros",
      "educacion",
      "apuestas",
      "cripto",
      "adultos",
      "prestamos",
      "divisas",
      "otros",
    ]);
    // El selector original ahora son tarjetas radio en el pedido guiado de BK-15.
    const categoryContext = { window: {} as { BeloKidsPurchaseOptions?: string[][] } };
    vm.runInNewContext(readFileSync(path.join(repoRoot, "frontend/design/purchase-options.js"), "utf8"), categoryContext);
    const optionValues = categoryContext.window.BeloKidsPurchaseOptions?.map(option => option[0]) ?? [];
    assert.ok(optionValues.length > 0);
    for (const val of optionValues) {
      assert.ok(validCategories.has(val), `Categoría inválida en frontend/kids.js: ${val}`);
    }

    // 6. Progreso de meta expone porcentaje_progreso numérico y permite configurar 0%
    const setZeroRes = await runtime.app.inject({
      method: "PUT",
      url: "/api/v1/billeteras/kid_santi/metas/bici/ahorro",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: { porcentaje_mesada: 0 },
    });
    assert.equal(setZeroRes.statusCode, 200);

    const estadoRes = await runtime.app.inject({
      method: "GET",
      url: "/api/v1/billeteras/kid_santi/estado",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(estadoRes.statusCode, 200);
    const meta = estadoRes.json().metas.metas[0];
    assert.equal(typeof meta.porcentaje_progreso, "number");
    assert.equal(meta.porcentaje_mesada, 0);
  } finally {
    await runtime.close();
  }
});

test("BK-13 demo/reset rechazado en APP_ENV=production", async () => {
  const prodRuntime = buildServer({
    sqlitePathOverride: ":memory:",
    rawEnv: {
      APP_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "3000",
      BELO_PROVIDER: "mock",
      BELO_REAL_ENABLED: "false",
      POMBO_PROVIDER: "mock",
      POMBO_FORCE_MOCK: "true",
    },
  });
  try {
    seedDemoDatabase(prodRuntime.db, prodRuntime.contracts);
    const res = await prodRuntime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await prodRuntime.close();
  }
});

test("BK-13 PR #15 review: /v1 intacto, aislamiento entre familias, CSV formulas, anio fiscal y guardia demo/reset", async () => {
  const { runtime } = createTestServer();
  try {
    // 1. /v1 permanece intacto (las rutas nuevas de BK-13 no existen en /v1)
    const v1Session = await runtime.app.inject({
      method: "GET",
      url: "/v1/session",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(v1Session.statusCode, 404);

    // 2. Año fiscal rechaza hex y decimales
    for (const badYear of ["0x7EA", "2026.0", "202"]) {
      const yrRes = await runtime.app.inject({
        method: "GET",
        url: `/api/v1/billeteras/kid_santi/reporte-anual/${badYear}`,
        headers: { "x-actor-id": "usr_mama_demo" },
      });
      assert.equal(yrRes.statusCode, 422, `Año inválido ${badYear} debe dar 422`);
    }

    // 3. /pombo/explicar con propuesta inexistente devuelve 404 propuesta_no_encontrada
    const missingPropRes = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/pombo/explicar",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: { billetera_id: "kid_santi", propuesta_id: "prop_inexistente" },
    });
    assert.equal(missingPropRes.statusCode, 404);
    assert.equal(missingPropRes.json().error.codigo, "propuesta_no_encontrada");

    // 4. Neutralización CSV ante espacio inicial y signo igual de ancho completo (＝)
    const csv = formatMonthlyStatementCsv({
      billetera_id: "kid_santi",
      familia_id: "fam_demo_01",
      periodo_mes: "2026-11",
      moneda: "ARS",
      exponente: 2,
      disponible_cierre: 2000000,
      ahorrado_en_metas_cierre: 6000000,
      movimientos: [
        {
          movimiento_id: "m1",
          billetera_id: "kid_santi",
          tipo: "compra",
          etiqueta: " =HYPERLINK(\"http://evil\")",
          unidades_menores: 10050,
          moneda: "ARS",
          exponente: 2,
          ts: "2026-11-28T12:00:00.000Z",
        },
        {
          movimiento_id: "m2",
          billetera_id: "kid_santi",
          tipo: "compra",
          etiqueta: "\uFF1D1+1",
          unidades_menores: 500,
          moneda: "ARS",
          exponente: 2,
          ts: "2026-11-28T12:01:00.000Z",
        },
      ],
    });
    assert.match(csv, /' =HYPERLINK/);
    assert.match(csv, /'\uFF1D1\+1/);
    assert.match(csv, /,100\.50,ARS/);

    // 5. Segunda familia: aislamiento de lectura y bloqueo de demo/reset cuando existen otras familias
    runtime.families.crearFamilia({
      familia_id: "fam_otra_02",
      nombre: "Familia Pérez",
      pais: "AR",
      zona_horaria: "America/Argentina/Buenos_Aires",
      titular: { usuario_id: "usr_otro_titular", nombre: "Marta", edad: 40 },
      creada_en: "2026-11-28T12:00:00.000Z",
    });

    for (const reqOpts of [
      { method: "GET" as const, url: "/api/v1/billeteras/kid_santi/estado" },
      { method: "GET" as const, url: "/api/v1/billeteras/kid_santi/extractos/2026-11" },
      { method: "GET" as const, url: "/api/v1/billeteras/kid_santi/reporte-anual/2026" },
      {
        method: "POST" as const,
        url: "/api/v1/pombo/explicar",
        payload: { billetera_id: "kid_santi", propuesta_id: "prop_1" },
      },
    ]) {
      const r = await runtime.app.inject({
        ...reqOpts,
        headers: { "x-actor-id": "usr_otro_titular" },
      });
      assert.equal(r.statusCode, 404, `Acceso cruzado a ${reqOpts.url} debe devolver 404`);
    }

    const otherReset = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_otro_titular" },
    });
    assert.equal(otherReset.statusCode, 403);

    const demoResetWithExtraFamily = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(demoResetWithExtraFamily.statusCode, 403);
  } finally {
    await runtime.close();
  }
});

test("BK-13 demo/reset deshabilitado por defecto sin DEMO_RESET_ENABLED=true", async () => {
  const { runtime } = createTestServer("2026-11-28T15:00:00.000Z", { DEMO_RESET_ENABLED: "false" });
  try {
    const res = await runtime.app.inject({
      method: "POST",
      url: "/api/v1/demo/reset",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await runtime.close();
  }
});
