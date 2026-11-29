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
        now_iso: "2026-11-27T18:00:00.000Z",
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
        now_iso: "2026-11-27T18:01:00.000Z",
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
        now_iso: "2026-11-27T18:02:00.000Z",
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
