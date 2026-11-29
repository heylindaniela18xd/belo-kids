import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApprovalsService } from "../src/approvals/service.ts";
import { AuditChainService } from "../src/audit/service.ts";
import { MockBeloAdapter } from "../src/belo/mock-adapter.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { DomainError } from "../src/families/authorization.ts";
import { FamiliesService } from "../src/families/service.ts";
import { LedgerService } from "../src/ledger/service.ts";
import { ProposalOrchestrator } from "../src/orchestrator/proposal-orchestrator.ts";
import { buildServer } from "../src/server.ts";

function createTestHarness(initialIso = "2026-11-28T18:00:00.000Z") {
  let currentNowMs = Date.parse(initialIso);
  const clock = () => new Date(currentNowMs);
  const advanceSeconds = (seconds: number) => {
    currentNowMs += seconds * 1000;
    return clock().toISOString();
  };

  const contracts = new ContractRegistry();
  const db = openSqliteDatabase(":memory:");
  seedDemoDatabase(db, contracts);
  const audit = new AuditChainService(db, contracts);
  const families = new FamiliesService({ db, contracts });
  const ledger = new LedgerService({ db, contracts, families });
  const approvals = new ApprovalsService({ db, contracts, audit, approvalTtlSeconds: 120 });
  const mockBelo = new MockBeloAdapter({ db, contracts, clock });
  const orchestrator = new ProposalOrchestrator({
    db,
    contracts,
    audit,
    families,
    ledger,
    approvals,
    belo: mockBelo,
    clock,
    maxReconciliationAttempts: 3,
  });

  const titular = families.resolveActorSession("usr_mama_demo");
  const cotutor = families.resolveActorSession("usr_cotutor_demo");
  const hijo = families.resolveActorSession("kid_santi");

  // Acreditar mesada inicial de 50.000 (20% a meta bici -> +40.000 disponible => 60.000 disponible total)
  // o configurar saldo disponible = 48.000 tras una primera compra F1 de 12.000.
  ledger.acreditarMesada(titular, {
    billetera_id: "kid_santi",
    clave_idempotencia: "seed_mesada_harness_001",
    propuesta_id: "prop_seed_mesada_h1",
    unidades_menores: 5000000,
    movimiento_mesada_id: "mov_seed_har_m1",
    movimiento_ahorro_id: "mov_seed_har_a1",
    evento_auditoria_id: "aud_seed_har_m1",
    correlacion_id: "corr_seed_har_m1",
    now_iso: initialIso,
  });

  // Otra familia para verificar aislamiento multi-tenant (404).
  const otraFamilia = families.crearFamilia({
    familia_id: "fam_ajena_bk11",
    nombre: "Familia Ajena",
    pais: "AR",
    zona_horaria: "America/Argentina/Buenos_Aires",
    titular: { usuario_id: "usr_ajeno_bk11", nombre: "Ajeno", edad: 40 },
    creada_en: initialIso,
  });

  return {
    contracts,
    db,
    audit,
    families,
    ledger,
    approvals,
    mockBelo,
    orchestrator,
    titular,
    cotutor,
    hijo,
    otraFamilia,
    clock,
    advanceSeconds,
    familiaId: "fam_demo_01",
    billeteraId: "kid_santi",
    close: () => db.close(),
  };
}

describe("BK-11: Orquestacion de propuestas, aprobaciones, reevaluacion y conciliacion", () => {
  it("F1: ejecuta compra dentro de politica (12.000 ARS) en una pasada idempotente sin doble debito", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    const req = {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f1_compra_12000_01",
      propuesta_id: "prop_f1_12000_01",
      tipo: "compra" as const,
      monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
      categoria: "juegos" as const,
      comercio: { id: "mch_steam", nombre: "Tienda Juegos" },
    };

    const res = await h.orchestrator.procesarSolicitud(h.hijo, req);
    assert.equal(res.estado, "ejecutada");
    assert.equal(res.replayed, false);
    assert.equal(res.decision_inicial?.resultado_final, "PERMITIR");
    // 60.000 - 12.000 = 48.000
    assert.equal(res.saldo.disponible, 4800000);
    assert.equal(res.saldo.reservado, 0);

    // Reintento con la misma idempotency_key: no duplica ejecucion ni debito.
    const replay = await h.orchestrator.procesarSolicitud(h.hijo, req);
    assert.equal(replay.replayed, true);
    assert.equal(replay.estado, "ejecutada");
    assert.equal(replay.saldo.disponible, 4800000);

    const chain = h.audit.verifyFamilyAuditChain(h.familiaId);
    assert.equal(chain.valid, true);
  });

  it("F2: solicitud de 45.000 ARS pide aprobacion, redacts vista Kids, aprueba Padre y genera 15 eventos verificables", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    const sol = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f2_pase_45000_01",
      propuesta_id: "prop_f2_pase_01",
      tipo: "compra",
      monto: { unidades_menores: 4500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { id: "mch_juego", nombre: "Juego Demo" },
      contexto: { solicitud_nino: "Quiero el pase de temporada" },
    });

    assert.equal(sol.estado, "pendiente_aprobacion");
    assert.ok(sol.aprobacion);
    assert.equal(sol.aprobacion.estado, "pendiente");
    assert.equal(sol.aprobacion.ttl_segundos, 120);
    // D8: no se reservan fondos antes de la aprobacion parental.
    assert.equal(sol.saldo.reservado, 0);
    assert.equal(sol.saldo.disponible, 6000000);

    // Vista Kids redactada (sin score/senales de riesgo ni explicacion para_padre).
    const kidsView = h.orchestrator.obtenerVistaPropuesta(h.hijo, "prop_f2_pase_01");
    assert.equal("riesgo" in kidsView, false);
    assert.equal("decision_inicial" in kidsView, false);
    assert.equal("explicacion" in kidsView, false);
    assert.equal(kidsView.estado, "pendiente_aprobacion");

    h.advanceSeconds(30);
    const aprobada = await h.orchestrator.decidirAprobacion(h.titular, {
      aprobacion_id: sol.aprobacion.aprobacion_id,
      resultado: "aprobar",
      hash_propuesta: sol.hash_propuesta,
      canal: "notificacion_push",
      idempotency_key: "idem_dec_f2_aprobar_01",
    });

    assert.equal(aprobada.estado, "ejecutada");
    assert.equal(aprobada.aprobacion?.estado, "aprobada");
    assert.equal(aprobada.decision_reevaluacion?.momento, "reevaluacion_post_aprobacion");
    assert.equal(aprobada.decision_reevaluacion?.resultado_final, "PERMITIR");
    // 60.000 - 45.000 = 15.000
    assert.equal(aprobada.saldo.disponible, 1500000);
    assert.equal(aprobada.saldo.reservado, 0);

    const eventosPropuesta = h.audit
      .listFamilyEvents(h.familiaId)
      .filter((e) => e.propuesta_id === "prop_f2_pase_01");
    assert.equal(eventosPropuesta.length, 15);
    assert.deepEqual(
      eventosPropuesta.map((e) => e.accion),
      [
        "propuesta_recibida",
        "evaluacion_motor",
        "evaluacion_riesgo",
        "decision_emitida",
        "aprobacion_solicitada",
        "notificacion_encolada",
        "explicacion_generada",
        "aprobacion_decidida",
        "reevaluacion_emitida",
        "reserva_creada",
        "ejecucion_solicitada",
        "cotizacion_recibida",
        "ejecucion_solicitada",
        "ejecucion_confirmada",
        "explicacion_generada",
      ]
    );
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Concurrencia, replay idempotente, rechazo parental, hash_no_coincide y RBAC estricto", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    // 1. Solicitud que pide aprobacion (>30.000)
    const p1 = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_rb_pend_000001",
      propuesta_id: "prop_rb_01",
      tipo: "compra",
      monto: { unidades_menores: 3500000, exponente: 2, moneda: "ARS" },
      categoria: "libros",
      comercio: { nombre: "Libreria Norte" },
    });
    const aprId1 = p1.aprobacion!.aprobacion_id;

    // El menor no puede aprobar su propia compra (403 sin_permiso).
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.hijo, {
          aprobacion_id: aprId1,
          resultado: "aprobar",
          hash_propuesta: p1.hash_propuesta,
          idempotency_key: "idem_hijo_intenta_aprobar",
        }),
      (err: unknown) =>
        err instanceof DomainError && err.httpStatus === 403 && err.codigo === "sin_permiso"
    );

    // Cotutor sin permiso 'aprobaciones.decidir' -> 403 sin_permiso.
    const cotutorSinPermiso = h.families.actualizarPermisosCotutor(
      h.titular,
      h.cotutor.usuario_id,
      ["billetera.congelar"]
    );
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(cotutorSinPermiso, {
          aprobacion_id: aprId1,
          resultado: "aprobar",
          hash_propuesta: p1.hash_propuesta,
          idempotency_key: "idem_cotutor_sin_perm",
        }),
      (err: unknown) =>
        err instanceof DomainError && err.httpStatus === 403 && err.codigo === "sin_permiso"
    );

    // Usuario de otra familia -> 404 billetera_no_encontrada.
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.otraFamilia, {
          aprobacion_id: aprId1,
          resultado: "aprobar",
          hash_propuesta: p1.hash_propuesta,
          idempotency_key: "idem_ajeno_intenta",
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.httpStatus === 404 &&
        err.codigo === "billetera_no_encontrada"
    );

    // Hash modificado -> 409 hash_no_coincide.
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.titular, {
          aprobacion_id: aprId1,
          resultado: "aprobar",
          hash_propuesta: "f".repeat(64),
          idempotency_key: "idem_hash_malo",
        }),
      (err: unknown) =>
        err instanceof DomainError && err.httpStatus === 409 && err.codigo === "hash_no_coincide"
    );

    // Cotutor con permiso aprueba OK.
    const cotutorConPermiso = h.families.actualizarPermisosCotutor(
      h.titular,
      h.cotutor.usuario_id,
      ["aprobaciones.decidir"]
    );
    const decOk = await h.orchestrator.decidirAprobacion(cotutorConPermiso, {
      aprobacion_id: aprId1,
      resultado: "aprobar",
      hash_propuesta: p1.hash_propuesta,
      idempotency_key: "idem_cotutor_aprueba_01",
    });
    assert.equal(decOk.estado, "ejecutada");
    assert.equal(decOk.replayed, false);
    assert.equal(decOk.saldo.disponible, 2500000);

    // Reintento con la misma idempotency_key -> replayed: true sin doble debito.
    const decReplay = await h.orchestrator.decidirAprobacion(cotutorConPermiso, {
      aprobacion_id: aprId1,
      resultado: "aprobar",
      hash_propuesta: p1.hash_propuesta,
      idempotency_key: "idem_cotutor_aprueba_01",
    });
    assert.equal(decReplay.replayed, true);
    assert.equal(decReplay.saldo.disponible, 2500000);

    // Decision concurrente de otro actor (clave distinta) tras ya decidida -> 409 ya_decidida.
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.titular, {
          aprobacion_id: aprId1,
          resultado: "rechazar",
          hash_propuesta: p1.hash_propuesta,
          idempotency_key: "idem_titular_tarde_01",
        }),
      (err: unknown) =>
        err instanceof DomainError && err.httpStatus === 409 && err.codigo === "ya_decidida"
    );

    // 2. Nueva solicitud rechazada por Padre -> no debita saldo.
    const p2 = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_rb_rech_000002",
      propuesta_id: "prop_rb_02",
      tipo: "suscripcion",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Club Mensual" },
    });
    const rechazada = await h.orchestrator.decidirAprobacion(h.titular, {
      aprobacion_id: p2.aprobacion!.aprobacion_id,
      resultado: "rechazar",
      hash_propuesta: p2.hash_propuesta,
      comentario: "Muy caro por ahora",
      idempotency_key: "idem_rechazo_padre_02",
    });
    assert.equal(rechazada.estado, "rechazada");
    assert.equal(rechazada.aprobacion?.estado, "rechazada");
    assert.equal(rechazada.saldo.disponible, 2500000);
  });

  it("Expiracion perezosa exacta al alcanzar expira_en (120s) responde 410 aprobacion_expirada y audita vencimiento", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    const p = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_exp_120s_000001",
      propuesta_id: "prop_exp_01",
      tipo: "compra",
      monto: { unidades_menores: 4000000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Store Expira" },
    });
    assert.equal(p.aprobacion?.estado, "pendiente");

    // Avanzar exactamente los 120s del TTL de demo.
    h.advanceSeconds(120);

    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.titular, {
          aprobacion_id: p.aprobacion!.aprobacion_id,
          resultado: "aprobar",
          hash_propuesta: p.hash_propuesta,
          idempotency_key: "idem_dec_expirada_01",
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.httpStatus === 410 &&
        err.codigo === "aprobacion_expirada"
    );

    const viewAfter = h.orchestrator.obtenerVistaPropuesta(h.titular, "prop_exp_01");
    assert.equal(viewAfter.estado, "expirada");
    if ("aprobacion" in viewAfter) {
      assert.equal(viewAfter.aprobacion?.estado, "expirada");
    }
    assert.equal(viewAfter.saldo.disponible, 6000000);

    const eventos = h.audit
      .listFamilyEvents(h.familiaId)
      .filter((e) => e.propuesta_id === "prop_exp_01");
    assert.ok(eventos.some((e) => e.accion === "aprobacion_expirada"));
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("F4: baja el saldo entre la solicitud y la aprobacion -> reevaluacion bloquea sin ejecutar ni debitar", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    // Disponible inicial = 60.000; compramos 12.000 para quedar en 48.000.
    const prep = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f4_prep_12000_1",
      propuesta_id: "prop_f4_prep_01",
      tipo: "compra",
      monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { id: "mch_prep", nombre: "Prep F4" },
    });
    assert.equal(prep.saldo.disponible, 4800000);

    const p45 = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f4_p45_00000001",
      propuesta_id: "prop_f4_45000",
      tipo: "compra",
      monto: { unidades_menores: 4500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Tienda F4" },
    });
    assert.equal(p45.estado, "pendiente_aprobacion");

    // Mientras espera aprobacion, otra compra de 10.000 reduce el disponible de 48.000 a 38.000.
    const p10 = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f4_p10_00000002",
      propuesta_id: "prop_f4_10000",
      tipo: "compra",
      monto: { unidades_menores: 1000000, exponente: 2, moneda: "ARS" },
      categoria: "comida",
      comercio: { nombre: "Kiosco F4" },
    });
    assert.equal(p10.estado, "ejecutada");
    assert.equal(p10.saldo.disponible, 3800000);

    // Ahora Padre aprueba la de 45.000: la reevaluacion D7 ve 38.000 < 45.000 y bloquea.
    const resF4 = await h.orchestrator.decidirAprobacion(h.titular, {
      aprobacion_id: p45.aprobacion!.aprobacion_id,
      resultado: "aprobar",
      hash_propuesta: p45.hash_propuesta,
      idempotency_key: "idem_f4_dec_p45_01",
    });

    assert.equal(resF4.estado, "bloqueada");
    assert.equal(resF4.decision_reevaluacion?.momento, "reevaluacion_post_aprobacion");
    assert.equal(resF4.decision_reevaluacion?.resultado_final, "BLOQUEAR");
    assert.ok(
      resF4.decision_reevaluacion?.motivos.some((m) => m.codigo === "saldo_insuficiente")
    );
    assert.equal(resF4.saldo.disponible, 3800000);
    assert.equal(resF4.saldo.reservado, 0);
  });

  it("F3: rafaga de 5 micropagos en menos de 3 min dispara riesgo alto, bloquea y congela billetera + tarjeta", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    for (let i = 1; i <= 4; i++) {
      h.advanceSeconds(20);
      const ok = await h.orchestrator.procesarSolicitud(h.hijo, {
        billetera_id: h.billeteraId,
        idempotency_key: `idem_f3_micro_00000${i}`,
        propuesta_id: `prop_f3_m0${i}`,
        tipo: "compra",
        monto: { unidades_menores: 100000 + i * 100, exponente: 2, moneda: "ARS" },
        categoria: "juegos",
        comercio: { id: "mch_con_micro", nombre: "Tienda Micros" },
        riesgo_contexto: { comercios_conocidos: ["mch_con_micro"] },
      });
      assert.equal(ok.estado, "ejecutada");
    }

    h.advanceSeconds(20);
    const f3Hit = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f3_micro_000005",
      propuesta_id: "prop_f3_m05",
      tipo: "compra",
      monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { id: "mch_desconocido", nombre: "Comercio Sospechoso" },
    });

    assert.equal(f3Hit.estado, "bloqueada");
    assert.equal(f3Hit.decision_inicial?.resultado_final, "BLOQUEAR");
    assert.equal(f3Hit.decision_inicial?.riesgo.nivel, "alto");
    assert.ok(f3Hit.decision_inicial?.acciones.includes("congelar_billetera"));

    const simState = h.mockBelo.obtenerSaldoSimulado(h.billeteraId);
    assert.equal(simState?.estado_billetera, "congelada");
    assert.equal(simState?.estado_tarjeta, "congelada");

    const eventos = h.audit.listFamilyEvents(h.familiaId);
    assert.ok(eventos.some((e) => e.accion === "billetera_congelada"));
    assert.ok(eventos.some((e) => e.accion === "tarjeta_gestionada"));
  });

  it("F5: incierto retiene reserva y concilia; pendiente_proveedor rechazado libera; agotamiento pasa a requiere_revision; cotizacion alterada rechaza pre-confirm", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    // 1) Timeout -> incierto -> conciliar -> encontrada_confirmada
    h.mockBelo.setExecutionScenario("prop_f5_incierto_ok", {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      final_lookup_hallazgo: "encontrada_confirmada",
    });
    const inc = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f5_incierto_ok01",
      propuesta_id: "prop_f5_incierto_ok",
      tipo: "compra",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Tienda Timeout" },
    });
    assert.equal(inc.estado, "incierta");
    assert.ok(inc.referencia_proveedor);
    assert.equal(inc.saldo.reservado, 500000);
    assert.equal(inc.saldo.disponible, 5500000);

    const concOk = await h.orchestrator.conciliarPropuesta(h.titular, {
      propuesta_id: "prop_f5_incierto_ok",
    });
    assert.equal(concOk.estado, "ejecutada");
    assert.equal(concOk.saldo.reservado, 0);
    assert.equal(concOk.saldo.disponible, 5500000);

    // 2) pendiente_proveedor -> rechazado en app Belo -> conciliar libera reserva
    h.mockBelo.setExecutionScenario("prop_f5_pend_rech", {
      outcome: "pendiente_proveedor",
      causa_pendiente: "aprobacion_titular",
      ttl_ms: 900000,
    });
    const pend = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f5_pend_rech_01",
      propuesta_id: "prop_f5_pend_rech",
      tipo: "compra",
      monto: { unidades_menores: 600000, exponente: 2, moneda: "ARS" },
      categoria: "libros",
      comercio: { nombre: "Libreria Pendiente" },
    });
    assert.equal(pend.estado, "pendiente_proveedor");
    assert.equal(pend.saldo.reservado, 600000);
    assert.equal(pend.saldo.disponible, 4900000);

    h.mockBelo.resolverPendienteSimulado(pend.referencia_proveedor!, "rechazado");
    const pendRech = await h.orchestrator.conciliarPropuesta(h.titular, {
      propuesta_id: "prop_f5_pend_rech",
    });
    assert.equal(pendRech.estado, "fallida");
    assert.equal(pendRech.saldo.reservado, 0);
    assert.equal(pendRech.saldo.disponible, 5500000);

    // 3) 3x consulta_fallida -> conciliacion_agotada -> requiere_revision -> resolucion_manual("liberar")
    h.mockBelo.setExecutionScenario("prop_f5_agotada", {
      outcome: "incierto",
      causa_incertidumbre: "error_5xx",
    });
    const ago = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f5_agotada_0001",
      propuesta_id: "prop_f5_agotada",
      tipo: "compra",
      monto: { unidades_menores: 300000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Tienda Inestable" },
    });
    assert.equal(ago.estado, "incierta");

    for (let i = 1; i <= 3; i++) {
      h.mockBelo.setLookupScenario(ago.referencia_proveedor!, {
        hallazgo: "consulta_fallida",
      });
      const step = await h.orchestrator.conciliarPropuesta(h.titular, {
        propuesta_id: "prop_f5_agotada",
      });
      if (i < 3) {
        assert.equal(step.estado, "incierta");
      } else {
        assert.equal(step.estado, "requiere_revision");
        assert.equal(step.saldo.reservado, 300000);
      }
    }

    const manualFreed = h.orchestrator.resolverRevisionManual(h.titular, {
      propuesta_id: "prop_f5_agotada",
      resolucion: "liberar",
    });
    assert.equal(manualFreed.estado, "fallida");
    assert.equal(manualFreed.saldo.reservado, 0);
    assert.equal(manualFreed.saldo.disponible, 5500000);

    // 4) Cotizacion alterada: no confirma ni debita, libera reserva (OQ-17).
    h.mockBelo.setExecutionScenario("prop_f5_cot_alt:cotizar", {
      outcome: "confirmado",
      monto_cotizado_override: { unidades_menores: 999900, exponente: 2, moneda: "ARS" },
    });
    const cotAlt = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_f5_cot_alt_0001",
      propuesta_id: "prop_f5_cot_alt",
      tipo: "compra",
      monto: { unidades_menores: 400000, exponente: 2, moneda: "ARS" },
      categoria: "comida",
      comercio: { nombre: "Comercio Cotizacion Rara" },
    });
    assert.equal(cotAlt.estado, "fallida");
    assert.equal(cotAlt.saldo.reservado, 0);
    assert.equal(cotAlt.saldo.disponible, 5500000);
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Congelar billetera cancela aprobaciones pendientes y pasa HTTP end-to-end por Fastify", async (t) => {
    let nowMs = Date.parse("2026-11-28T20:00:00.000Z");
    const server = buildServer({
      sqlitePathOverride: ":memory:",
      clock: () => new Date(nowMs),
      approvalTtlSeconds: 120,
    });
    t.after(() => server.close());

    seedDemoDatabase(server.db, server.contracts);

    // Acreditar mesada 50.000 via LedgerService (BK-9) para llevar disponible a 60.000
    const titularHttp = server.families.resolveActorSession("usr_mama_demo");
    server.ledger.acreditarMesada(titularHttp, {
      billetera_id: "kid_santi",
      clave_idempotencia: "idem_http_mesada_001",
      propuesta_id: "prop_http_mesada_01",
      unidades_menores: 5000000,
      movimiento_mesada_id: "mov_http_mesada_01",
      movimiento_ahorro_id: "mov_http_ahorro_01",
      evento_auditoria_id: "aud_http_mesada_01",
      correlacion_id: "corr_http_mesada_01",
      now_iso: new Date(nowMs).toISOString(),
    });

    // 401 sin x-actor-id
    const unauth = await server.app.inject({
      method: "POST",
      url: "/v1/solicitudes",
      payload: {},
    });
    assert.equal(unauth.statusCode, 401);

    // POST /v1/solicitudes como Kids (>30.000 -> pendiente_aprobacion, vista Kids redactada)
    const createRes = await server.app.inject({
      method: "POST",
      url: "/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "idem_http_sol_000001",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        monto: { unidades_menores: 4500000, exponente: 2, moneda: "ARS" },
        categoria: "juegos",
        comercio: { nombre: "Tienda HTTP" },
      },
    });
    assert.equal(createRes.statusCode, 200);
    const kidsBody = createRes.json() as {
      propuesta_id: string;
      estado: string;
      aprobacion_id: string;
    };
    assert.equal(kidsBody.estado, "pendiente_aprobacion");
    assert.equal("riesgo" in kidsBody, false);

    // Kids no puede ver bandeja Padre ni auditoria (403 sin_permiso)
    const kidsAud = await server.app.inject({
      method: "GET",
      url: "/v1/billeteras/kid_santi/auditoria",
      headers: { "x-actor-id": "kid_santi" },
    });
    assert.equal(kidsAud.statusCode, 403);

    // Padre lee bandeja y decide aprobar
    const bandejaRes = await server.app.inject({
      method: "GET",
      url: "/v1/billeteras/kid_santi/bandeja-padre",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(bandejaRes.statusCode, 200);
    const bandeja = bandejaRes.json() as {
      propuestas: Array<{ hash_propuesta: string; aprobacion: { aprobacion_id: string } }>;
    };
    assert.equal(bandeja.propuestas.length, 1);

    const approveRes = await server.app.inject({
      method: "POST",
      url: `/v1/aprobaciones/${bandeja.propuestas[0].aprobacion.aprobacion_id}/decision`,
      headers: {
        "x-actor-id": "usr_mama_demo",
        "idempotency-key": "idem_http_dec_000001",
      },
      payload: {
        resultado: "aprobar",
        hash_propuesta: bandeja.propuestas[0].hash_propuesta,
        canal: "app_padre",
      },
    });
    assert.equal(approveRes.statusCode, 200);
    const approvedView = approveRes.json() as { estado: string; saldo: { disponible: number } };
    assert.equal(approvedView.estado, "ejecutada");
    assert.equal(approvedView.saldo.disponible, 1500000);

    // Segunda solicitud pendiente (suscripcion -> pide aprobacion sin importar el monto)
    const createPend2 = await server.app.inject({
      method: "POST",
      url: "/v1/solicitudes",
      headers: {
        "x-actor-id": "kid_santi",
        "idempotency-key": "idem_http_sol_000002",
      },
      payload: {
        billetera_id: "kid_santi",
        tipo: "suscripcion",
        monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
        categoria: "juegos",
        comercio: { nombre: "Tienda Freeze" },
      },
    });
    assert.equal(createPend2.statusCode, 200);
    assert.equal((createPend2.json() as { estado: string }).estado, "pendiente_aprobacion");

    const freezeRes = await server.app.inject({
      method: "POST",
      url: "/v1/billeteras/kid_santi/congelar",
      headers: { "x-actor-id": "usr_mama_demo" },
      payload: {},
    });
    assert.equal(freezeRes.statusCode, 200);
    const freezeBody = freezeRes.json() as {
      saldo: { estado_billetera: string };
      canceladas: Array<{ estado: string }>;
    };
    assert.equal(freezeBody.saldo.estado_billetera, "congelada");
    assert.equal(freezeBody.canceladas.length, 1);
    assert.equal(freezeBody.canceladas[0].estado, "cancelada");

    // Auditoria Padre muestra cadena valida
    const audRes = await server.app.inject({
      method: "GET",
      url: "/v1/billeteras/kid_santi/auditoria",
      headers: { "x-actor-id": "usr_mama_demo" },
    });
    assert.equal(audRes.statusCode, 200);
    const audBody = audRes.json() as { cadena_valida: boolean; eventos: unknown[] };
    assert.equal(audBody.cadena_valida, true);
    assert.ok(audBody.eventos.length > 0);
  });
});
