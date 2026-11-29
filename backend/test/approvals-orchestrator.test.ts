import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApprovalsService } from "../src/approvals/service.ts";
import { AuditChainService } from "../src/audit/service.ts";
import { MockBeloAdapter } from "../src/belo/mock-adapter.ts";
import type { BeloAdapter } from "../src/belo/ports.ts";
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

// --- Revisión PR 14 ---------------------------------------------------------------------------

function esErrorDominio(codigo: string, httpStatus?: number) {
  return (err: unknown) =>
    err instanceof DomainError &&
    err.codigo === codigo &&
    (httpStatus === undefined || err.httpStatus === httpStatus);
}

async function pedirPase(
  h: ReturnType<typeof createTestHarness>,
  propuestaId: string,
  idem: string,
  unidades = 4500000
) {
  const sol = await h.orchestrator.procesarSolicitud(h.hijo, {
    billetera_id: h.billeteraId,
    idempotency_key: idem,
    propuesta_id: propuestaId,
    tipo: "compra",
    monto: { unidades_menores: unidades, exponente: 2, moneda: "ARS" },
    categoria: "juegos",
    comercio: { id: "mch_juego", nombre: "Juego Demo" },
  });
  assert.equal(sol.estado, "pendiente_aprobacion");
  return sol;
}

/** Orquestador sobre la misma base con un adaptador que ejecuta `antesDeConfirmar` tras cada cotización. */
function orquestadorConGancho(
  h: ReturnType<typeof createTestHarness>,
  antesDeConfirmar: () => void
): ProposalOrchestrator {
  const adaptador: BeloAdapter = {
    mode: "mock",
    ejecutar: async (solicitud) => {
      const res = await h.mockBelo.ejecutar(solicitud);
      if (solicitud.fase === "cotizar") {
        antesDeConfirmar();
      }
      return res;
    },
    consultarOperacion: (consulta) => h.mockBelo.consultarOperacion(consulta),
    gestionarTarjeta: (solicitud) => h.mockBelo.gestionarTarjeta(solicitud),
  };
  return new ProposalOrchestrator({
    db: h.db,
    contracts: h.contracts,
    audit: h.audit,
    families: h.families,
    ledger: h.ledger,
    approvals: h.approvals,
    belo: adaptador,
    clock: h.clock,
    maxReconciliationAttempts: 3,
  });
}

function confirmsEnviados(h: ReturnType<typeof createTestHarness>, propuestaId: string): number {
  return (
    h.db
      .prepare("SELECT COUNT(*) AS n FROM ejecuciones_belo WHERE fase = 'confirmar' AND propuesta_id = ?")
      .get(propuestaId) as { n: number }
  ).n;
}

describe("BK-11 revisión PR 14", () => {
  it("Un fallo a mitad de la decisión no deja la propuesta colgada: la aprobación sigue pendiente y la misma clave completa el flujo", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    const sol = await pedirPase(h, "prop_rev_colgada", "idem_rev_colgada_0001");

    const original = h.families.obtenerPoliticaVigente.bind(h.families);
    let fallar = true;
    h.families.obtenerPoliticaVigente = ((...args: Parameters<typeof original>) => {
      if (fallar) {
        fallar = false;
        throw new Error("fallo simulado al leer la política");
      }
      return original(...args);
    }) as typeof original;

    const decision = {
      aprobacion_id: sol.aprobacion!.aprobacion_id,
      resultado: "aprobar" as const,
      hash_propuesta: sol.hash_propuesta,
      idempotency_key: "idem_dec_rev_colgada_1",
    };
    await assert.rejects(() => h.orchestrator.decidirAprobacion(h.titular, decision), /fallo simulado/);

    const intermedia = h.orchestrator.obtenerVistaPropuesta(h.titular, "prop_rev_colgada");
    assert.equal(intermedia.estado, "pendiente_aprobacion");
    assert.equal(h.approvals.obtenerPorPropuestaId("prop_rev_colgada")?.estado, "pendiente");
    assert.equal(
      h.audit.listFamilyEvents(h.familiaId).filter((e) => e.propuesta_id === "prop_rev_colgada" && e.accion === "aprobacion_decidida").length,
      0
    );

    const reintento = await h.orchestrator.decidirAprobacion(h.titular, decision);
    assert.equal(reintento.estado, "ejecutada");
    assert.equal(reintento.saldo.disponible, 1500000);
    assert.equal(confirmsEnviados(h, "prop_rev_colgada"), 1);
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Si la ejecución se corta tras aprobar, la repetición con la misma clave la reanuda sin doble cargo", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    const sol = await pedirPase(h, "prop_rev_reanuda", "idem_rev_reanuda_0001");

    // Simula que el proceso se corta justo después de confirmar la decisión y antes de reservar.
    const interno = h.orchestrator as unknown as { reservarYEjecutarPropuesta: (...args: unknown[]) => Promise<void> };
    const original = interno.reservarYEjecutarPropuesta.bind(h.orchestrator);
    let fallar = true;
    interno.reservarYEjecutarPropuesta = (...args: unknown[]) => {
      if (fallar) {
        fallar = false;
        return Promise.reject(new Error("corte simulado antes de reservar"));
      }
      return original(...args);
    };

    const decision = {
      aprobacion_id: sol.aprobacion!.aprobacion_id,
      resultado: "aprobar" as const,
      hash_propuesta: sol.hash_propuesta,
      idempotency_key: "idem_dec_rev_reanuda_1",
    };
    await assert.rejects(() => h.orchestrator.decidirAprobacion(h.titular, decision), /corte simulado/);
    assert.equal(h.orchestrator.obtenerVistaPropuesta(h.titular, "prop_rev_reanuda").estado, "aprobada");

    const repetida = await h.orchestrator.decidirAprobacion(h.titular, decision);
    assert.equal(repetida.replayed, true);
    assert.equal(repetida.estado, "ejecutada");
    assert.equal(repetida.saldo.disponible, 1500000);
    assert.equal(confirmsEnviados(h, "prop_rev_reanuda"), 1);
  });

  it("Decisiones en paralelo: la misma decisión repetida cobra una sola vez y una decisión distinta recibe ya_decidida", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    const sol = await pedirPase(h, "prop_rev_paralelo", "idem_rev_paralelo_001");
    const base = {
      aprobacion_id: sol.aprobacion!.aprobacion_id,
      hash_propuesta: sol.hash_propuesta,
    };

    const resultados = await Promise.allSettled([
      h.orchestrator.decidirAprobacion(h.titular, { ...base, resultado: "aprobar", idempotency_key: "idem_dec_paralelo_01" }),
      h.orchestrator.decidirAprobacion(h.titular, { ...base, resultado: "aprobar", idempotency_key: "idem_dec_paralelo_01" }),
      h.orchestrator.decidirAprobacion(h.cotutor, { ...base, resultado: "rechazar", idempotency_key: "idem_dec_paralelo_02" }),
    ]);

    assert.equal(resultados[0].status, "fulfilled");
    assert.equal(resultados[1].status, "fulfilled");
    assert.equal(resultados[2].status, "rejected");
    assert.ok(esErrorDominio("ya_decidida", 409)((resultados[2] as PromiseRejectedResult).reason));

    const final = h.orchestrator.obtenerVistaPropuesta(h.titular, "prop_rev_paralelo");
    assert.equal(final.estado, "ejecutada");
    assert.equal(final.saldo.disponible, 1500000);
    assert.equal(confirmsEnviados(h, "prop_rev_paralelo"), 1);
    const cargos = h.db
      .prepare("SELECT COUNT(*) AS n FROM movimientos_historial WHERE etiqueta = 'Juego Demo'")
      .get() as { n: number };
    assert.equal(cargos.n, 1);
  });

  it("Guardia previa al confirm: billetera congelada o cotización vencida entre cotizar y confirmar no confirman y liberan la reserva", async (t) => {
    const h = createTestHarness();
    t.after(h.close);

    const conCongelamiento = orquestadorConGancho(h, () => {
      h.ledger.congelarBilletera(h.titular, {
        billetera_id: h.billeteraId,
        evento_auditoria_id: "aud_rev_congelar_entre",
        correlacion_id: "corr_rev_congelar_entre",
        now_iso: h.clock().toISOString(),
      });
    });
    const congelada = await conCongelamiento.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_rev_guardia_cong1",
      propuesta_id: "prop_rev_guardia_cong",
      tipo: "compra",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "libros",
      comercio: { nombre: "Libreria Guardia" },
    });
    assert.equal(congelada.estado, "fallida");
    assert.equal(congelada.saldo.reservado, 0);
    assert.equal(congelada.saldo.disponible, 6000000);
    assert.equal(confirmsEnviados(h, "prop_rev_guardia_cong"), 0);
    const rechazo = h.audit
      .listFamilyEvents(h.familiaId)
      .find((e) => e.propuesta_id === "prop_rev_guardia_cong" && e.accion === "ejecucion_rechazada");
    assert.equal((rechazo?.payload as { motivo?: string }).motivo, "billetera_congelada");

    h.ledger.descongelarBilletera(h.titular, {
      billetera_id: h.billeteraId,
      evento_auditoria_id: "aud_rev_descongelar",
      correlacion_id: "corr_rev_descongelar",
      now_iso: h.clock().toISOString(),
    });

    const conVencimiento = orquestadorConGancho(h, () => {
      h.advanceSeconds(301);
    });
    const vencida = await conVencimiento.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_rev_guardia_venc1",
      propuesta_id: "prop_rev_guardia_venc",
      tipo: "compra",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "libros",
      comercio: { nombre: "Libreria Vencida" },
    });
    assert.equal(vencida.estado, "fallida");
    assert.equal(vencida.saldo.reservado, 0);
    assert.equal(confirmsEnviados(h, "prop_rev_guardia_venc"), 0);
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Conciliación no_encontrada repite el mismo confirm con la misma referencia, conserva la reserva y agota a requiere_revision", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    h.mockBelo.setExecutionScenario("prop_rev_no_encontrada", {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      final_lookup_hallazgo: "no_encontrada",
    });
    const inc = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: "idem_rev_no_encontr01",
      propuesta_id: "prop_rev_no_encontrada",
      tipo: "compra",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Tienda Sin Rastro" },
    });
    assert.equal(inc.estado, "incierta");
    const referencia = inc.referencia_proveedor;

    for (let i = 1; i <= 3; i++) {
      const paso = await h.orchestrator.conciliarPropuesta(h.titular, { propuesta_id: "prop_rev_no_encontrada" });
      assert.equal(paso.saldo.reservado, 500000, `intento ${i}: la reserva se conserva`);
      assert.equal(paso.estado, i < 3 ? "incierta" : "requiere_revision");
    }

    const reintentos = h.audit
      .listFamilyEvents(h.familiaId)
      .filter(
        (e) =>
          e.propuesta_id === "prop_rev_no_encontrada" &&
          e.accion === "ejecucion_solicitada" &&
          (e.payload as { hallazgo_previo?: string }).hallazgo_previo === "no_encontrada"
      );
    assert.equal(reintentos.length, 3);
    for (const evento of reintentos) {
      const payload = evento.payload as { referencia_proveedor: string; fase: string; intento: number };
      assert.equal(payload.referencia_proveedor, referencia);
      assert.equal(payload.fase, "confirmar");
      assert.ok(payload.intento >= 2);
    }
    // Nunca una cotización nueva.
    assert.equal(
      (h.db.prepare("SELECT COUNT(*) AS n FROM ejecuciones_belo WHERE fase = 'cotizar' AND propuesta_id = ?").get("prop_rev_no_encontrada") as { n: number }).n,
      1
    );
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Solo compra, suscripción y P2P pasan por solicitudes; mesada y ahorro_meta responden 422", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    for (const tipo of ["mesada", "ahorro_meta"] as const) {
      await assert.rejects(
        () =>
          h.orchestrator.procesarSolicitud(h.hijo, {
            billetera_id: h.billeteraId,
            idempotency_key: `idem_rev_tipo_${tipo}_01`,
            tipo,
            monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
            categoria: "otros",
          }),
        esErrorDominio("validacion_esquema", 422)
      );
    }
    assert.equal(h.ledger.obtenerSaldo(h.hijo, h.billeteraId).disponible, 6000000);
  });

  it("Tras congelar, decidir una aprobación cancelada responde billetera_congelada; solo se notifica a quien puede decidir; las explicaciones de plantilla no se atribuyen a Pombo", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    h.db
      .prepare(
        `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
         VALUES ('usr_cotutor_lectura', 'fam_demo_01', 'cotutor', 'Lectura', 50, NULL, '["billetera.congelar"]', '2026-11-28T18:00:00.000Z')`
      )
      .run();

    const sol = await pedirPase(h, "prop_rev_congelada", "idem_rev_congelada_01");
    const notificacion = h.audit
      .listFamilyEvents(h.familiaId)
      .find((e) => e.propuesta_id === "prop_rev_congelada" && e.accion === "notificacion_encolada");
    const destinatarios = (notificacion?.payload as { destinatarios: string[] }).destinatarios;
    assert.ok(destinatarios.includes("usr_mama_demo"));
    assert.ok(destinatarios.includes("usr_cotutor_demo"));
    assert.equal(destinatarios.includes("usr_cotutor_lectura"), false);

    await h.orchestrator.congelarBilleteraYCancelarPendientes(h.titular, { billetera_id: h.billeteraId });
    await assert.rejects(
      () =>
        h.orchestrator.decidirAprobacion(h.titular, {
          aprobacion_id: sol.aprobacion!.aprobacion_id,
          resultado: "aprobar",
          hash_propuesta: sol.hash_propuesta,
          idempotency_key: "idem_dec_rev_cong_001",
        }),
      esErrorDominio("billetera_congelada", 409)
    );

    const explicaciones = h.audit.listFamilyEvents(h.familiaId).filter((e) => e.accion === "explicacion_generada");
    assert.ok(explicaciones.length > 0);
    assert.ok(explicaciones.every((e) => e.actor.tipo !== "pombo"));
  });

  it("HTTP: ttl_aprobacion_segundos del cuerpo se ignora; el TTL sale de la configuración de la familia", async (t) => {
    const server = buildServer({
      sqlitePathOverride: ":memory:",
      clock: () => new Date("2026-11-28T20:00:00.000Z"),
      approvalTtlSeconds: 120,
    });
    t.after(() => server.close());
    seedDemoDatabase(server.db, server.contracts);
    server.ledger.acreditarMesada(server.families.resolveActorSession("usr_mama_demo"), {
      billetera_id: "kid_santi",
      clave_idempotencia: "idem_http_rev_ttl_mesada",
      propuesta_id: "prop_http_rev_ttl_mesada",
      unidades_menores: 5000000,
      movimiento_mesada_id: "mov_http_rev_ttl_m",
      movimiento_ahorro_id: "mov_http_rev_ttl_a",
      evento_auditoria_id: "aud_http_rev_ttl_m",
      correlacion_id: "corr_http_rev_ttl_m",
      now_iso: "2026-11-28T20:00:00.000Z",
    });

    const res = await server.app.inject({
      method: "POST",
      url: "/v1/solicitudes",
      headers: { "x-actor-id": "usr_mama_demo", "idempotency-key": "idem_http_rev_ttl_0001" },
      payload: {
        billetera_id: "kid_santi",
        tipo: "compra",
        monto: { unidades_menores: 4500000, exponente: 2, moneda: "ARS" },
        categoria: "juegos",
        comercio: { nombre: "Tienda TTL" },
        ttl_aprobacion_segundos: 86400,
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { aprobacion: { ttl_segundos: number; expira_en: string; solicitada_en: string } };
    assert.notEqual(body.aprobacion.ttl_segundos, 86400);
    assert.equal(
      (Date.parse(body.aprobacion.expira_en) - Date.parse(body.aprobacion.solicitada_en)) / 1000,
      body.aprobacion.ttl_segundos
    );
  });
});

describe("BK-11 revisión PR 14, ronda 2", () => {
  async function compraIncierta(h: ReturnType<typeof createTestHarness>, propuestaId: string, idem: string) {
    h.mockBelo.setExecutionScenario(propuestaId, {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      final_lookup_hallazgo: "no_encontrada",
    });
    const inc = await h.orchestrator.procesarSolicitud(h.hijo, {
      billetera_id: h.billeteraId,
      idempotency_key: idem,
      propuesta_id: propuestaId,
      tipo: "compra",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      categoria: "juegos",
      comercio: { nombre: "Tienda Incierta" },
    });
    assert.equal(inc.estado, "incierta");
    assert.equal(inc.saldo.reservado, 500000);
    return inc;
  }

  function sinLiberacion(h: ReturnType<typeof createTestHarness>, propuestaId: string) {
    const eventos = h.audit.listFamilyEvents(h.familiaId).filter((e) => e.propuesta_id === propuestaId);
    assert.equal(eventos.some((e) => e.accion === "reserva_liberada"), false);
    assert.equal(eventos.some((e) => e.a_estado === "fallida"), false);
    const agotada = eventos.find((e) => e.accion === "conciliacion_agotada");
    assert.ok(agotada, "audita conciliacion_agotada");
    assert.equal(agotada.de_estado, "incierta");
    assert.equal(agotada.a_estado, "requiere_revision");
    return agotada.payload as { motivo?: string };
  }

  it("Conciliación con la cotización vencida: no confirma ni libera; pasa a requiere_revision con la reserva retenida", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    await compraIncierta(h, "prop_r2_cot_vencida", "idem_r2_cot_vencida_1");

    h.advanceSeconds(3600);
    const res = await h.orchestrator.conciliarPropuesta(h.titular, { propuesta_id: "prop_r2_cot_vencida" });
    assert.equal(res.estado, "requiere_revision");
    assert.equal(res.saldo.reservado, 500000);
    assert.equal(sinLiberacion(h, "prop_r2_cot_vencida").motivo, "cotizacion_vencida");
    assert.equal(confirmsEnviados(h, "prop_r2_cot_vencida"), 1);
    assert.equal(h.audit.verifyFamilyAuditChain(h.familiaId).valid, true);
  });

  it("Conciliación con la billetera congelada: no confirma ni libera; pasa a requiere_revision con la reserva retenida", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    await compraIncierta(h, "prop_r2_congelada", "idem_r2_congelada_001");

    h.ledger.congelarBilletera(h.titular, {
      billetera_id: h.billeteraId,
      evento_auditoria_id: "aud_r2_congelar",
      correlacion_id: "corr_r2_congelar",
      now_iso: h.clock().toISOString(),
    });
    const res = await h.orchestrator.conciliarPropuesta(h.titular, { propuesta_id: "prop_r2_congelada" });
    assert.equal(res.estado, "requiere_revision");
    assert.equal(res.saldo.reservado, 500000);
    assert.equal(sinLiberacion(h, "prop_r2_congelada").motivo, "billetera_congelada");
    assert.equal(confirmsEnviados(h, "prop_r2_congelada"), 1);
  });

  it("Conciliación con la aprobación parental vencida: el confirm no sale y la reserva queda retenida en requiere_revision", async (t) => {
    const h = createTestHarness();
    t.after(h.close);
    h.mockBelo.setExecutionScenario("prop_r2_apr_vencida", {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      final_lookup_hallazgo: "no_encontrada",
    });
    const sol = await pedirPase(h, "prop_r2_apr_vencida", "idem_r2_apr_vencida_1");
    h.advanceSeconds(30);
    const inc = await h.orchestrator.decidirAprobacion(h.titular, {
      aprobacion_id: sol.aprobacion!.aprobacion_id,
      resultado: "aprobar",
      hash_propuesta: sol.hash_propuesta,
      idempotency_key: "idem_dec_r2_apr_venc1",
    });
    assert.equal(inc.estado, "incierta");

    // Pasa la vigencia de la aprobación (120 s) pero no la de la cotización (5 min).
    h.advanceSeconds(150);
    const res = await h.orchestrator.conciliarPropuesta(h.titular, { propuesta_id: "prop_r2_apr_vencida" });
    assert.equal(res.estado, "requiere_revision");
    assert.equal(res.saldo.reservado, 4500000);
    assert.match(sinLiberacion(h, "prop_r2_apr_vencida").motivo ?? "", /^autorizacion_no_vigente:/);
    assert.equal(confirmsEnviados(h, "prop_r2_apr_vencida"), 1);
  });
});
