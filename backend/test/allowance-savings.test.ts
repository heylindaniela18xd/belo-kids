import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { AuditChainService } from "../src/audit/service.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { DomainError } from "../src/families/authorization.ts";
import { FamiliesService } from "../src/families/service.ts";
import {
  LedgerService,
  MAX_UNIDADES_MENORES_OPERACION,
  MAX_UNIDADES_MENORES_SALDO,
  calcularDivisionAhorroMesada,
} from "../src/ledger/service.ts";
import { buildServer } from "../src/server.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

function setup() {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  seedDemoDatabase(db, contracts);
  const families = new FamiliesService({ db, contracts, repoRoot: REPO_ROOT });
  const ledger = new LedgerService({ db, contracts, families });
  const audit = new AuditChainService(db, contracts);
  return { contracts, db, families, ledger, audit };
}

function esError(codigo: string, httpStatus?: number) {
  return (err: unknown) =>
    err instanceof DomainError &&
    err.codigo === codigo &&
    (httpStatus === undefined || err.httpStatus === httpStatus);
}

test("BK-12: mesada de 50.000 ARS con 20% abona 40.000 disponibles y 10.000 a la meta bici; reprocesar el evento conserva ambos saldos", () => {
  const { db, families, ledger, audit } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    const santi = families.resolveActorSession("kid_santi");

    // Estado inicial sembrado: disponible 20.000 (2.000.000), ahorrado 60.000 (6.000.000), total 80.000 (8.000.000)
    const antes = ledger.obtenerSaldo(santi, "kid_santi");
    assert.equal(antes.disponible, 2000000);
    assert.equal(antes.ahorrado_en_metas, 6000000);
    assert.equal(antes.total, 8000000);

    // 1. Primera recepción del evento sintético de mesada de 50.000 ARS (5.000.000 unidades menores)
    const res1 = ledger.procesarEventoMesada(mama, {
      billetera_id: "kid_santi",
      clave_idempotencia: "evt_mesada_santi_2026_11_27",
      propuesta_id: "prop_mesada_santi_01",
      unidades_menores: 5000000,
      movimiento_mesada_id: "mov_mesada_santi_01",
      movimiento_ahorro_id: "mov_ahorro_bici_01",
      evento_auditoria_id: "aud_mesada_santi_01",
      correlacion_id: "corr_mesada_santi_01",
      now_iso: "2026-11-27T18:00:00.000Z",
    });

    assert.equal(res1.replayed, false);
    assert.equal(res1.propuesta.origen, "planificador");
    assert.equal(res1.propuesta.tipo, "mesada");
    assert.equal(res1.porcentaje_aplicado, 20);
    assert.equal(res1.disponible_agregado_unidades_menores, 4000000);
    assert.equal(res1.separado_a_meta_unidades_menores, 1000000);
    assert.equal(res1.meta_id, "bici");
    assert.equal(res1.saldo.disponible, 6000000); // 20.000 + 40.000 = 60.000 ARS
    assert.equal(res1.saldo.ahorrado_en_metas, 7000000); // 60.000 + 10.000 = 70.000 ARS
    assert.equal(res1.saldo.total, 13000000); // 80.000 + 50.000 = 130.000 ARS
    assert.equal(res1.meta_progreso?.acumulado_unidades_menores, 7000000);
    assert.equal(res1.meta_progreso?.porcentaje_progreso, 70);
    assert.equal(res1.movimientos_registrados.length, 2);

    // OQ-3: la mesada y el ahorro automático no consumen límite de gasto por período
    for (const p of res1.saldo.periodos) {
      assert.equal(p.gastado, 0);
      assert.equal(p.reservado, 0);
    }

    const movimientosTrasPrimero = ledger.listarMovimientos(santi, "kid_santi");
    const eventosTrasPrimero = audit.listFamilyEvents("fam_demo_01").length;

    // 2. El mismo evento recibido una segunda vez (reintento idempotente) conserva ambos saldos
    const res2 = ledger.procesarEventoMesada(mama, {
      billetera_id: "kid_santi",
      clave_idempotencia: "evt_mesada_santi_2026_11_27",
      propuesta_id: "prop_mesada_santi_01_retry",
      unidades_menores: 5000000,
      movimiento_mesada_id: "mov_mesada_santi_01_retry",
      movimiento_ahorro_id: "mov_ahorro_bici_01_retry",
      evento_auditoria_id: "aud_mesada_santi_01_retry",
      correlacion_id: "corr_mesada_santi_01_retry",
      now_iso: "2026-11-27T18:05:00.000Z",
    });

    assert.equal(res2.replayed, true);
    assert.equal(res2.saldo.disponible, 6000000);
    assert.equal(res2.saldo.ahorrado_en_metas, 7000000);
    assert.equal(res2.saldo.total, 13000000);
    assert.equal(res2.saldo.version, res1.saldo.version);
    assert.equal(ledger.listarMovimientos(santi, "kid_santi").length, movimientosTrasPrimero.length);
    assert.equal(audit.listFamilyEvents("fam_demo_01").length, eventosTrasPrimero);

    // 3. Misma clave con importe distinto -> 422 idempotency_key_reuse
    assert.throws(
      () =>
        ledger.procesarEventoMesada(mama, {
          billetera_id: "kid_santi",
          clave_idempotencia: "evt_mesada_santi_2026_11_27",
          propuesta_id: "prop_mesada_santi_conflict",
          unidades_menores: 6000000,
          movimiento_mesada_id: "mov_mesada_santi_conflict",
          evento_auditoria_id: "aud_mesada_santi_conflict",
          correlacion_id: "corr_mesada_santi_conflict",
          now_iso: "2026-11-27T18:06:00.000Z",
        }),
      esError("idempotency_key_reuse", 422)
    );

    assert.equal(audit.verifyFamilyAuditChain("fam_demo_01").valid, true);
  } finally {
    db.close();
  }
});

test("BK-12: criterio de redondeo entero, porcentaje 0%, validación de porcentaje y transferencia de disponible a meta con conciliación de historial", () => {
  const { db, families, ledger, audit } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    const santi = families.resolveActorSession("kid_santi");

    // 1. Verificar criterio de redondeo para cantidades que no se dividen exactamente
    const div1 = calcularDivisionAhorroMesada(101, 20);
    assert.equal(div1.separado_a_meta_unidades_menores, 20); // floor(20.2)
    assert.equal(div1.disponible_agregado_unidades_menores, 81);
    assert.equal(
      div1.separado_a_meta_unidades_menores + div1.disponible_agregado_unidades_menores,
      101
    );

    const div2 = calcularDivisionAhorroMesada(1000, 33);
    assert.equal(div2.separado_a_meta_unidades_menores, 330);
    assert.equal(div2.disponible_agregado_unidades_menores, 670);

    // Porcentajes inválidos se rechazan
    assert.throws(() => calcularDivisionAhorroMesada(5000000, -1), esError("validacion_esquema", 422));
    assert.throws(() => calcularDivisionAhorroMesada(5000000, 101), esError("validacion_esquema", 422));
    assert.throws(() => calcularDivisionAhorroMesada(5000000, 12.5), esError("validacion_esquema", 422));

    // 2. Configurar porcentaje 0% y acreditar mesada: todo va a disponible y 0 a la meta
    const cfg0 = ledger.configurarAhorroMeta(mama, {
      billetera_id: "kid_santi",
      meta_id: "bici",
      porcentaje_mesada: 0,
      evento_auditoria_id: "aud_cfg_0",
      correlacion_id: "corr_cfg_0",
      actualizada_en: "2026-11-27T18:10:00.000Z",
    });
    assert.equal(cfg0.meta.porcentaje_mesada, 0);

    const mesadaCero = ledger.procesarEventoMesada(mama, {
      billetera_id: "kid_santi",
      clave_idempotencia: "evt_mesada_0_pct",
      propuesta_id: "prop_mesada_0_pct",
      unidades_menores: 1000000, // 10.000 ARS
      movimiento_mesada_id: "mov_mesada_0_pct",
      evento_auditoria_id: "aud_mesada_0_pct",
      correlacion_id: "corr_mesada_0_pct",
      now_iso: "2026-11-27T18:11:00.000Z",
    });
    assert.equal(mesadaCero.separado_a_meta_unidades_menores, 0);
    assert.equal(mesadaCero.disponible_agregado_unidades_menores, 1000000);
    assert.equal(mesadaCero.saldo.disponible, 3000000); // 20.000 + 10.000
    assert.equal(mesadaCero.saldo.ahorrado_en_metas, 6000000); // sigue en 60.000
    assert.equal(mesadaCero.movimientos_registrados.length, 1);

    // 3. Configurar porcentaje 33% y probar importe con redondeo en SQLite (1.000 unidades = $10,00 -> 330 a meta, 670 a disponible)
    ledger.configurarAhorroMeta(mama, {
      billetera_id: "kid_santi",
      meta_id: "bici",
      porcentaje_mesada: 33,
      evento_auditoria_id: "aud_cfg_33",
      correlacion_id: "corr_cfg_33",
      actualizada_en: "2026-11-27T18:12:00.000Z",
    });

    const mesadaRedondeo = ledger.procesarEventoMesada(mama, {
      billetera_id: "kid_santi",
      clave_idempotencia: "evt_mesada_redondeo_33",
      propuesta_id: "prop_mesada_redondeo_33",
      unidades_menores: 1000,
      movimiento_mesada_id: "mov_mesada_redondeo_33",
      movimiento_ahorro_id: "mov_ahorro_redondeo_33",
      evento_auditoria_id: "aud_mesada_redondeo_33",
      correlacion_id: "corr_mesada_redondeo_33",
      now_iso: "2026-11-27T18:13:00.000Z",
    });
    assert.equal(mesadaRedondeo.separado_a_meta_unidades_menores, 330);
    assert.equal(mesadaRedondeo.disponible_agregado_unidades_menores, 670);
    assert.equal(mesadaRedondeo.saldo.disponible, 3000670);
    assert.equal(mesadaRedondeo.saldo.ahorrado_en_metas, 6000330);
    assert.equal(mesadaRedondeo.saldo.total, 9001000);

    // 4. Transferencia manual de saldo disponible a saldo reservado para la meta (separarAhorroDisponibleAMeta)
    const aporte1 = ledger.separarAhorroDisponibleAMeta(santi, {
      billetera_id: "kid_santi",
      meta_id: "bici",
      clave_idempotencia: "evt_aporte_manual_01",
      unidades_menores: 500000, // 5.000 ARS
      movimiento_ahorro_id: "mov_aporte_manual_01",
      evento_auditoria_id: "aud_aporte_manual_01",
      correlacion_id: "corr_aporte_manual_01",
      now_iso: "2026-11-27T18:15:00.000Z",
    });
    assert.equal(aporte1.replayed, false);
    assert.equal(aporte1.saldo.total, 9001000); // el total no cambia
    assert.equal(aporte1.saldo.disponible, 2500670);
    assert.equal(aporte1.saldo.ahorrado_en_metas, 6500330);
    assert.equal(aporte1.meta.acumulado_unidades_menores, 6500330);

    // Reintento del mismo aporte es idempotente
    const aporteReplay = ledger.separarAhorroDisponibleAMeta(santi, {
      billetera_id: "kid_santi",
      meta_id: "bici",
      clave_idempotencia: "evt_aporte_manual_01",
      unidades_menores: 500000,
      movimiento_ahorro_id: "mov_aporte_manual_01_retry",
      evento_auditoria_id: "aud_aporte_manual_01_retry",
      correlacion_id: "corr_aporte_manual_01_retry",
      now_iso: "2026-11-27T18:16:00.000Z",
    });
    assert.equal(aporteReplay.replayed, true);
    assert.equal(aporteReplay.saldo.disponible, 2500670);
    assert.equal(aporteReplay.saldo.ahorrado_en_metas, 6500330);

    // Aporte mayor al disponible falla con 409 saldo_insuficiente
    assert.throws(
      () =>
        ledger.separarAhorroDisponibleAMeta(santi, {
          billetera_id: "kid_santi",
          meta_id: "bici",
          clave_idempotencia: "evt_aporte_excede",
          unidades_menores: 99999999,
          movimiento_ahorro_id: "mov_aporte_excede",
          evento_auditoria_id: "aud_aporte_excede",
          correlacion_id: "corr_aporte_excede",
          now_iso: "2026-11-27T18:17:00.000Z",
        }),
      esError("saldo_insuficiente", 409)
    );

    // 5. Conciliación completa del historial con los saldos actuales
    const historial = ledger.listarMovimientos(santi, "kid_santi");
    const sumaMesadas = historial
      .filter((m) => m.tipo === "mesada")
      .reduce((acc, m) => acc + m.unidades_menores, 0);
    const sumaAhorros = historial
      .filter((m) => m.tipo === "ahorro_meta")
      .reduce((acc, m) => acc + m.unidades_menores, 0);
    const sumaCompras = historial
      .filter((m) => m.tipo === "compra" || m.tipo === "transferencia_p2p")
      .reduce((acc, m) => acc + m.unidades_menores, 0);

    const progreso = ledger.obtenerProgresoMetas(santi, "kid_santi");
    assert.equal(progreso.total_unidades_menores, sumaMesadas - sumaCompras);
    assert.equal(progreso.ahorrado_en_metas_unidades_menores, sumaAhorros);
    assert.equal(
      progreso.disponible_unidades_menores,
      progreso.total_unidades_menores -
        progreso.reservado_unidades_menores -
        progreso.ahorrado_en_metas_unidades_menores
    );
    assert.equal(progreso.metas[0].acumulado_unidades_menores, sumaAhorros);
    assert.equal(audit.verifyFamilyAuditChain("fam_demo_01").valid, true);
  } finally {
    db.close();
  }
});

test("BK-12 HTTP: endpoints de mesada y metas en Fastify aplican RBAC, exponen progreso y respetan idempotencia", async () => {
  const runtime = buildServer({ sqlitePathOverride: ":memory:" });
  try {
    seedDemoDatabase(runtime.db, runtime.contracts);

    // Hijo no puede acreditar mesada (403 sin_permiso) ni configurar porcentaje de ahorro (403 sin_permiso)
    const forbiddenMesada = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/mesadas",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "http_mesada_forbidden",
      },
      payload: {
        unidades_menores: 5000000,
      },
    });
    assert.equal(forbiddenMesada.statusCode, 403);
    assert.equal(forbiddenMesada.json().error.codigo, "sin_permiso");

    const forbiddenConfig = await runtime.app.inject({
      method: "PUT",
      url: "/v1/billeteras/kid_santi/metas/bici/ahorro",
      headers: {
        "x-actor-id": "kid_santi",
      },
      payload: {
        porcentaje_mesada: 10,
      },
    });
    assert.equal(forbiddenConfig.statusCode, 403);

    const resMesada = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/mesadas",
      headers: {
        "x-actor-id": "usr_mama_demo",
        "idempotency-key": "http_mesada_50000_01",
      },
      payload: {
        unidades_menores: 5000000,
      },
    });
    assert.equal(resMesada.statusCode, 200);
    const body1 = resMesada.json();
    assert.equal(body1.replayed, false);
    assert.equal(body1.disponible_agregado_unidades_menores, 4000000);
    assert.equal(body1.separado_a_meta_unidades_menores, 1000000);

    const resMesadaReplay = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/mesadas",
      headers: {
        "x-actor-id": "usr_mama_demo",
        "idempotency-key": "http_mesada_50000_01",
      },
      payload: {
        unidades_menores: 5000000,
      },
    });
    assert.equal(resMesadaReplay.statusCode, 200);
    assert.equal(resMesadaReplay.json().replayed, true);

    const resAporte = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/metas/bici/aportes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "http_aporte_santi_01",
      },
      payload: {
        unidades_menores: 500000,
      },
    });
    assert.equal(resAporte.statusCode, 200);
    assert.equal(resAporte.json().replayed, false);
    assert.equal(resAporte.json().saldo.disponible, 5500000);
    assert.equal(resAporte.json().saldo.ahorrado_en_metas, 7500000);

    const resMetas = await runtime.app.inject({
      method: "GET",
      url: "/v1/billeteras/kid_santi/metas",
      headers: {
        "x-actor-id": "kid_santi",
      },
    });
    assert.equal(resMetas.statusCode, 200);
    const metasBody = resMetas.json();
    assert.equal(metasBody.disponible_unidades_menores, 5500000);
    assert.equal(metasBody.ahorrado_en_metas_unidades_menores, 7500000);
    assert.equal(metasBody.metas[0].acumulado_unidades_menores, 7500000);
  } finally {
    await runtime.close();
  }
});

// --- Revisión PR 13 ---------------------------------------------------------------------------

function insertarMetaExtra(
  db: ReturnType<typeof openSqliteDatabase>,
  metaId: string,
  porcentaje: number
) {
  db.prepare(
    `INSERT INTO metas_ahorro (
      meta_id, billetera_id, familia_id, nombre, objetivo, acumulado, porcentaje_mesada, activa, creada_en
    ) VALUES (?, 'kid_santi', 'fam_demo_01', ?, 5000000, 0, ?, 1, '2026-11-28T00:00:00.000Z')`
  ).run(metaId, metaId, porcentaje);
}

function mesadaParams(clave: string, unidades: number, tag: string) {
  return {
    billetera_id: "kid_santi",
    clave_idempotencia: clave,
    propuesta_id: `prop_${tag}`,
    unidades_menores: unidades,
    movimiento_mesada_id: `mov_mesada_${tag}`,
    movimiento_ahorro_id: `mov_ahorro_${tag}`,
    evento_auditoria_id: `aud_mesada_${tag}`,
    correlacion_id: `corr_mesada_${tag}`,
    now_iso: "2026-11-28T12:00:00.000Z",
  };
}

test("BK-12 redondeo: la división es exacta para importes grandes y conserva unidades (propiedad contra BigInt)", () => {
  const exacto = (u: number, p: number) => Number((BigInt(u) * BigInt(p)) / 100n);
  const importes: number[] = [];
  for (let u = 1; u <= 3000; u++) importes.push(u);
  let semilla = 7;
  for (let i = 0; i < 500; i++) {
    semilla = (semilla * 48271) % 2147483647;
    importes.push(1 + ((semilla * 46) % MAX_UNIDADES_MENORES_OPERACION));
  }
  importes.push(MAX_UNIDADES_MENORES_OPERACION, MAX_UNIDADES_MENORES_OPERACION - 1);

  for (const u of importes) {
    for (const p of [0, 1, 7, 20, 33, 50, 99, 100]) {
      const r = calcularDivisionAhorroMesada(u, p);
      assert.equal(r.separado_a_meta_unidades_menores, exacto(u, p), `u=${u} p=${p}`);
      assert.equal(r.separado_a_meta_unidades_menores + r.disponible_agregado_unidades_menores, u);
    }
  }

  const r100 = calcularDivisionAhorroMesada(1000, 100);
  assert.equal(r100.separado_a_meta_unidades_menores, 1000);
  assert.equal(r100.disponible_agregado_unidades_menores, 0);

  for (const u of [MAX_UNIDADES_MENORES_OPERACION + 1, Number.MAX_SAFE_INTEGER, 0, -5, 1.5]) {
    assert.throws(() => calcularDivisionAhorroMesada(u, 20), esError("validacion_esquema", 422), `u=${u}`);
  }
});

test("BK-12 topes: mesada por encima del máximo por operación o del saldo máximo responde 422 sin tocar el saldo", () => {
  const { db, families, ledger } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    const santi = families.resolveActorSession("kid_santi");

    assert.throws(
      () => ledger.procesarEventoMesada(mama, mesadaParams("evt_mesada_enorme_01", Number.MAX_SAFE_INTEGER, "enorme")),
      esError("validacion_esquema", 422)
    );
    assert.throws(
      () =>
        ledger.separarAhorroDisponibleAMeta(santi, {
          billetera_id: "kid_santi",
          meta_id: "bici",
          clave_idempotencia: "evt_aporte_enorme_01",
          unidades_menores: MAX_UNIDADES_MENORES_OPERACION + 1,
          movimiento_ahorro_id: "mov_aporte_enorme",
          evento_auditoria_id: "aud_aporte_enorme",
          correlacion_id: "corr_aporte_enorme",
          now_iso: "2026-11-28T12:00:00.000Z",
        }),
      esError("validacion_esquema", 422)
    );

    const antes = ledger.obtenerSaldo(santi, "kid_santi");
    const margen = MAX_UNIDADES_MENORES_SALDO - antes.total - 100;
    db.prepare(
      "UPDATE billeteras SET total = total + ?, disponible = disponible + ? WHERE billetera_id = 'kid_santi'"
    ).run(margen, margen);

    assert.throws(
      () => ledger.procesarEventoMesada(mama, mesadaParams("evt_mesada_tope_saldo", 101, "tope")),
      esError("validacion_esquema", 422)
    );
    assert.equal(ledger.obtenerSaldo(santi, "kid_santi").total, MAX_UNIDADES_MENORES_SALDO - 100);

    const justo = ledger.procesarEventoMesada(mama, mesadaParams("evt_mesada_justo_saldo", 100, "justo"));
    assert.equal(justo.saldo.total, MAX_UNIDADES_MENORES_SALDO);
  } finally {
    db.close();
  }
});

test("BK-12 repetición: la misma clave con otro propuesta_id devuelve la propuesta original, la misma que audita la cadena", () => {
  const { db, families, ledger, audit } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    const primera = ledger.procesarEventoMesada(mama, mesadaParams("evt_mesada_repeticion", 1000, "rep_a"));
    const repetida = ledger.procesarEventoMesada(mama, {
      ...mesadaParams("evt_mesada_repeticion", 1000, "rep_b"),
      now_iso: "2026-11-28T13:00:00.000Z",
    });

    assert.equal(repetida.replayed, true);
    assert.equal(repetida.propuesta.propuesta_id, "prop_rep_a");
    assert.equal(repetida.propuesta.creada_en, primera.propuesta.creada_en);
    assert.deepEqual(repetida.propuesta, primera.propuesta);

    const auditadas = audit
      .listFamilyEvents("fam_demo_01")
      .filter((e) => (e.payload as { tipo?: string } | null)?.tipo === "mesada");
    assert.equal(auditadas.length, 1);
    assert.equal(auditadas[0].propuesta_id, "prop_rep_a");
  } finally {
    db.close();
  }
});

test("BK-12 aportes: permisos, billetera congelada, meta inexistente, clave reutilizada y rollback", () => {
  const { db, families, ledger } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    const santi = families.resolveActorSession("kid_santi");
    const cotutor = families.resolveActorSession("usr_cotutor_demo");
    const otraFamilia = families.crearFamilia({
      familia_id: "fam_lopez_02",
      nombre: "Familia López",
      pais: "MX",
      zona_horaria: "America/Mexico_City",
      titular: { usuario_id: "usr_papa_lopez", nombre: "Pedro López" },
      creada_en: "2026-11-28T16:00:00.000Z",
    });

    const aporte = (actor: typeof santi, clave: string, unidades: number, metaId = "bici") =>
      ledger.separarAhorroDisponibleAMeta(actor, {
        billetera_id: "kid_santi",
        meta_id: metaId,
        clave_idempotencia: clave,
        unidades_menores: unidades,
        movimiento_ahorro_id: `mov_${clave}`,
        evento_auditoria_id: `aud_${clave}`,
        correlacion_id: `corr_${clave}`,
        now_iso: "2026-11-28T12:00:00.000Z",
      });

    // Matriz 01-arquitectura §5: el cotutor no pide ahorro; otra familia no ve la billetera.
    assert.throws(() => aporte(cotutor, "evt_aporte_cotutor_01", 1000), esError("sin_permiso", 403));
    assert.throws(() => aporte(otraFamilia, "evt_aporte_ajeno_001", 1000), esError("billetera_no_encontrada", 404));
    assert.equal(aporte(mama, "evt_aporte_titular_01", 1000).replayed, false);

    // Clave con formato distinto al de la propuesta y meta inexistente.
    assert.throws(() => aporte(santi, "corta", 1000), esError("idempotency_key_requerida", 400));
    assert.throws(() => aporte(santi, "evt_aporte_sin_meta1", 1000, "no_existe"), esError("validacion_esquema", 422));

    // Misma clave con otro importe.
    aporte(santi, "evt_aporte_reuso_0001", 1000);
    assert.throws(() => aporte(santi, "evt_aporte_reuso_0001", 2000), esError("idempotency_key_reuse", 422));

    // Rollback: un aporte mayor al disponible no deja rastros.
    const antes = ledger.obtenerProgresoMetas(mama, "kid_santi");
    const contarMovimientos = () =>
      (db.prepare("SELECT COUNT(*) AS n FROM movimientos_historial").get() as { n: number }).n;
    const movsAntes = contarMovimientos();
    assert.throws(
      () => aporte(santi, "evt_aporte_excesivo1", antes.disponible_unidades_menores + 1),
      esError("saldo_insuficiente", 409)
    );
    assert.deepEqual(ledger.obtenerProgresoMetas(mama, "kid_santi"), antes);
    assert.equal(contarMovimientos(), movsAntes);

    // Billetera congelada.
    ledger.congelarBilletera(mama, {
      billetera_id: "kid_santi",
      evento_auditoria_id: "aud_congelar_aporte",
      correlacion_id: "corr_congelar_aporte",
      now_iso: "2026-11-28T12:30:00.000Z",
    });
    assert.throws(() => aporte(santi, "evt_aporte_congelada", 1000), esError("billetera_congelada", 409));
  } finally {
    db.close();
  }
});

test("BK-12 una regla para todas las metas: no se reapunta en silencio; con 0 % en la meta actual se puede mover", () => {
  const { db, families, ledger } = setup();
  try {
    const mama = families.resolveActorSession("usr_mama_demo");
    insertarMetaExtra(db, "skate", 0);
    const configurar = (metaId: string, porcentaje: number, tag: string) =>
      ledger.configurarAhorroMeta(mama, {
        billetera_id: "kid_santi",
        meta_id: metaId,
        porcentaje_mesada: porcentaje,
        evento_auditoria_id: `aud_cfg_${tag}`,
        correlacion_id: `corr_cfg_${tag}`,
        actualizada_en: "2026-11-28T12:00:00.000Z",
      });

    assert.throws(() => configurar("skate", 10, "skate_10"), esError("validacion_esquema", 422));
    assert.throws(() => configurar("skate", 0, "skate_0"), esError("validacion_esquema", 422));
    const bici = ledger.obtenerProgresoMetas(mama, "kid_santi").metas.find((m) => m.meta_id === "bici");
    assert.equal(bici?.porcentaje_mesada, 20);

    configurar("bici", 0, "bici_0");
    const { politica } = configurar("skate", 15, "skate_15");
    const regla = politica.reglas.find((r) => r.tipo === "ahorro_automatico");
    assert.ok(regla && regla.tipo === "ahorro_automatico");
    assert.equal(regla.meta_id, "skate");
    assert.equal(regla.activa, true);
    assert.equal(regla.porcentaje, 15);

    const mesada = ledger.procesarEventoMesada(mama, mesadaParams("evt_mesada_skate_15", 1000, "skate"));
    assert.equal(mesada.meta_id, "skate");
    assert.equal(mesada.separado_a_meta_unidades_menores, 150);
  } finally {
    db.close();
  }
});

test("BK-12 alta de billetera: meta_inicial.porcentaje_mesada es la única fuente del porcentaje de la regla", () => {
  const casos: Array<[number, number]> = [
    [0, 0],
    [35, 350],
  ];
  for (const [porcentaje, separadoEsperado] of casos) {
    const { db, families, ledger } = setup();
    try {
      const mama = families.resolveActorSession("usr_mama_demo");
      const ahora = "2026-11-28T15:00:00.000Z";
      const documento = families.obtenerDocumentoTycVigente("fam_demo_01");
      const bloques = ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"];
      families.registrarAceptacionTyc(mama, {
        id: "550e8400-e29b-41d4-a716-446655440099",
        titular_user_id: "usr_mama_demo",
        hijo_id: "kid_valen",
        pais: documento.pais,
        version_documento: documento.version_documento,
        hash_documento_sha256: documento.hash_documento_sha256,
        bloques_requeridos: bloques,
        bloques_aceptados: bloques.map((bloque_id) => ({ bloque_id, aceptado: true, timestamp_utc: ahora })),
        fecha_hora_utc: ahora,
        dispositivo: {
          ip_address: "192.0.2.1",
          user_agent: "BeloKidsTest/1.0",
          app_version: "1.0.0",
          platform: "web",
          locale: "es-AR",
        },
        metodo_aceptacion: "clickwrap_explicit_checkboxes",
        estado: "activo",
      });
      ledger.crearBilleteraParaHijo(mama, {
        billetera_id: "kid_valen",
        hijo_usuario_id: "kid_valen",
        plantilla_edad: "6_9",
        saldo_inicial_unidades_menores: 1500000,
        meta_inicial: {
          meta_id: "patines",
          nombre: "Patines",
          objetivo_unidades_menores: 4000000,
          porcentaje_mesada: porcentaje,
        },
        evento_auditoria_id: `aud_alta_valen_${porcentaje}`,
        correlacion_id: `corr_alta_valen_${porcentaje}`,
        creada_en: ahora,
      });

      const regla = families
        .obtenerPoliticaVigente(mama, "kid_valen")
        .reglas.find((r) => r.tipo === "ahorro_automatico");
      assert.ok(regla && regla.tipo === "ahorro_automatico");
      assert.equal(regla.activa, porcentaje > 0);
      if (porcentaje > 0) assert.equal(regla.porcentaje, porcentaje);

      const mesada = ledger.procesarEventoMesada(mama, {
        ...mesadaParams(`evt_mesada_valen_pct_${porcentaje}`, 1000, `valen_${porcentaje}`),
        billetera_id: "kid_valen",
      });
      assert.equal(mesada.separado_a_meta_unidades_menores, separadoEsperado);
    } finally {
      db.close();
    }
  }
});

test("BK-12 HTTP: clave no textual responde 400 y los ids del cuerpo no se usan (sin UNIQUE crudo)", async () => {
  const runtime = buildServer({ sqlitePathOverride: ":memory:" });
  try {
    seedDemoDatabase(runtime.db, runtime.contracts);
    const headers = { "x-actor-id": "usr_mama_demo" };

    const numerica = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/mesadas",
      headers,
      payload: { clave_idempotencia: 12345678901234567, unidades_menores: 1000 },
    });
    assert.equal(numerica.statusCode, 400);
    assert.equal(numerica.json().error.codigo, "idempotency_key_requerida");

    for (const clave of ["http_mesada_ids_body_01", "http_mesada_ids_body_02"]) {
      const res = await runtime.app.inject({
        method: "POST",
        url: "/v1/billeteras/kid_santi/mesadas",
        headers,
        payload: {
          clave_idempotencia: clave,
          unidades_menores: 1000,
          movimiento_mesada_id: "mov_repetido",
          evento_auditoria_id: "aud_repetido",
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.notEqual(res.json().movimientos_registrados[0].movimiento_id, "mov_repetido");
    }

    const aporteNumerico = await runtime.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/metas/bici/aportes",
      headers: { "x-actor-id": "kid_santi" },
      payload: { clave_idempotencia: 42, unidades_menores: 1000 },
    });
    assert.equal(aporteNumerico.statusCode, 400);
  } finally {
    await runtime.close();
  }
});
