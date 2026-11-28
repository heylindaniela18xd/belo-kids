import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { AuditChainService } from "../src/audit/service.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { DomainError } from "../src/families/authorization.ts";
import { FamiliesService, type RegistroAceptacionTyc } from "../src/families/service.ts";
import { LedgerService } from "../src/ledger/service.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

function buildValidTycPayload(params: {
  id: string;
  titularUserId: string;
  hijoId: string;
  pais: "AR" | "BR" | "MX" | "CO";
  version?: string;
  nowIso?: string;
}): RegistroAceptacionTyc {
  const nowIso = params.nowIso ?? "2026-11-28T15:00:00.000Z";
  const baseBlocks = ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"];
  const bloquesRequeridos =
    params.pais === "BR"
      ? [...baseBlocks, "CHK_BR_ECA_6"]
      : params.pais === "CO"
        ? [...baseBlocks, "CHK_CO_COL_7"]
        : baseBlocks;

  return {
    id: params.id,
    titular_user_id: params.titularUserId,
    hijo_id: params.hijoId,
    pais: params.pais,
    version_documento: params.version ?? `v1.0.0-${params.pais}`,
    hash_documento_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    bloques_requeridos: bloquesRequeridos,
    bloques_aceptados: bloquesRequeridos.map((bloqueId) => ({
      bloque_id: bloqueId,
      aceptado: true,
      timestamp_utc: nowIso,
    })),
    fecha_hora_utc: nowIso,
    dispositivo: {
      ip_address: "192.0.2.1",
      user_agent: "BeloKidsTest/1.0",
      app_version: "1.0.0",
      platform: "web",
      locale: "es-AR",
    },
    metodo_aceptacion: "clickwrap_explicit_checkboxes",
    estado: "activo",
  };
}

test("Alta de Valen (8 años, plantilla 6_9): bloquea creación sin TyC, valida bloques por país (AR/MX 5, BR/CO 6) y exige re-aceptación si cambia versión", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const families = new FamiliesService({ db, contracts, repoRoot: REPO_ROOT });
    const ledger = new LedgerService({ db, contracts, families });
    const audit = new AuditChainService(db, contracts);

    const mamaSession = families.resolveActorSession("usr_mama_demo");

    // 1. Intentar crear la billetera de Valen (kid_valen) sin aceptación de TyC falla con 403 tyc_no_aceptados
    assert.throws(
      () =>
        ledger.crearBilleteraParaHijo(mamaSession, {
          billetera_id: "kid_valen",
          hijo_usuario_id: "kid_valen",
          plantilla_edad: "6_9",
          evento_auditoria_id: "aud_alta_valen_fail",
          correlacion_id: "corr_alta_valen_01",
          creada_en: "2026-11-28T15:01:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "tyc_no_aceptados" && err.httpStatus === 403
    );

    // 2. Intentar registrar TyC de Colombia (CO) con solo 5 bloques (faltando CHK_CO_COL_7) falla con 422 validacion_esquema
    const incompleteCoTyc: RegistroAceptacionTyc = {
      ...buildValidTycPayload({
        id: "550e8400-e29b-41d4-a716-446655440010",
        titularUserId: "usr_mama_demo",
        hijoId: "kid_valen",
        pais: "CO",
      }),
      bloques_requeridos: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"],
      bloques_aceptados: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"].map((id) => ({
        bloque_id: id,
        aceptado: true as const,
        timestamp_utc: "2026-11-28T15:00:00.000Z",
      })),
    };

    assert.throws(
      () => families.registrarAceptacionTyc(mamaSession, incompleteCoTyc),
      (err: unknown) => err instanceof DomainError && err.codigo === "validacion_esquema"
    );

    // 3. Registrar TyC válido para Valen (v1.0.0-CO con los 6 bloques) y luego cambiar versión a v1.1.0-CO exige aceptar de nuevo
    families.registrarAceptacionTyc(
      mamaSession,
      buildValidTycPayload({
        id: "550e8400-e29b-41d4-a716-446655440011",
        titularUserId: "usr_mama_demo",
        hijoId: "kid_valen",
        pais: "CO",
        version: "v1.0.0-CO",
      })
    );

    families.exigirNuevaVersionTyc(mamaSession, "v1.1.0-CO");

    assert.throws(
      () =>
        ledger.crearBilleteraParaHijo(mamaSession, {
          billetera_id: "kid_valen",
          hijo_usuario_id: "kid_valen",
          plantilla_edad: "6_9",
          evento_auditoria_id: "aud_alta_valen_old_tyc",
          correlacion_id: "corr_alta_valen_01",
          creada_en: "2026-11-28T15:02:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "tyc_version_superada"
    );

    // 4. Aceptar la versión vigente v1.1.0-CO permite crear la billetera de Valen con plantilla 6_9 y moneda explícita ARS
    families.registrarAceptacionTyc(
      mamaSession,
      buildValidTycPayload({
        id: "550e8400-e29b-41d4-a716-446655440012",
        titularUserId: "usr_mama_demo",
        hijoId: "kid_valen",
        pais: "CO",
        version: "v1.1.0-CO",
      })
    );

    const { saldo, politica } = ledger.crearBilleteraParaHijo(mamaSession, {
      billetera_id: "kid_valen",
      hijo_usuario_id: "kid_valen",
      plantilla_edad: "6_9",
      saldo_inicial_unidades_menores: 1500000,
      meta_inicial: {
        meta_id: "patines",
        nombre: "Patines",
        objetivo_unidades_menores: 4000000,
        acumulado_inicial_unidades_menores: 500000,
        porcentaje_mesada: 20,
      },
      evento_auditoria_id: "aud_alta_valen_ok",
      correlacion_id: "corr_alta_valen_01",
      creada_en: "2026-11-28T15:03:00.000Z",
    });

    assert.equal(saldo.billetera_id, "kid_valen");
    assert.equal(saldo.moneda, "ARS");
    assert.equal(saldo.exponente, 2);
    assert.equal(saldo.disponible, 1000000);
    assert.equal(saldo.ahorrado_en_metas, 500000);
    assert.equal(politica.plantilla_edad, "6_9");
    assert.equal(politica.version, 1);

    const chainCheck = audit.verifyFamilyAuditChain("fam_demo_01");
    assert.equal(chainCheck.valid, true);
  } finally {
    db.close();
  }
});

test("Aislamiento multi-familia y permisos RBAC: titular, cotutor (con/sin reglas.editar, OQ-7/OQ-8) e hijo, más extractos y reporte anual fiscal (BK-20)", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const families = new FamiliesService({ db, contracts, repoRoot: REPO_ROOT });
    const ledger = new LedgerService({ db, contracts, families });

    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const cotutorSession = families.resolveActorSession("usr_cotutor_demo");
    const santiSession = families.resolveActorSession("kid_santi");
    const valenSession = families.resolveActorSession("kid_valen");

    // 1. Creamos una segunda familia (Familia López) para probar aislamiento cruzado
    const otraFamiliaTitular = families.crearFamilia({
      familia_id: "fam_lopez_02",
      nombre: "Familia López",
      pais: "MX",
      zona_horaria: "America/Mexico_City",
      titular: { usuario_id: "usr_papa_lopez", nombre: "Pedro López" },
      creada_en: "2026-11-28T16:00:00.000Z",
    });

    // Cualquier rol de otra familia recibe 404 billetera_no_encontrada al intentar acceder a kid_santi
    assert.throws(
      () => ledger.obtenerSaldo(otraFamiliaTitular, "kid_santi"),
      (err: unknown) =>
        err instanceof DomainError &&
        err.codigo === "billetera_no_encontrada" &&
        err.httpStatus === 404
    );
    assert.throws(
      () => ledger.descargarReporteAnualFiscal(otraFamiliaTitular, "kid_santi", 2026),
      (err: unknown) =>
        err instanceof DomainError &&
        err.codigo === "billetera_no_encontrada" &&
        err.httpStatus === 404
    );

    // 2. OQ-7: No se permite agregar un segundo cotutor en fam_demo_01
    assert.throws(
      () =>
        families.agregarCotutor(mamaSession, {
          usuario_id: "usr_segundo_cotutor",
          nombre: "Tía Ana",
          creado_en: "2026-11-28T16:05:00.000Z",
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.codigo === "cotutor_limite_excedido" &&
        err.httpStatus === 409
    );

    // 3. El hijo (Santi) puede ver su saldo y movimientos, pero NO puede ver la billetera de otro hermano, ni editar reglas, ni descargar extractos o reporte fiscal
    const saldoSanti = ledger.obtenerSaldo(santiSession, "kid_santi");
    assert.equal(saldoSanti.disponible, 2000000);
    assert.equal(ledger.listarMovimientos(santiSession, "kid_santi").length, 4);

    assert.throws(
      () => ledger.obtenerSaldo(valenSession, "kid_santi"),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );
    assert.throws(
      () =>
        families.actualizarPolitica(santiSession, {
          billetera_id: "kid_santi",
          plantilla_edad: "14_17",
          evento_auditoria_id: "aud_santi_edit_fail",
          correlacion_id: "corr_rbac_01",
          actualizada_en: "2026-11-28T16:10:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );
    assert.throws(
      () => ledger.descargarExtractoMensual(santiSession, "kid_santi", "2026-11"),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );
    assert.throws(
      () => ledger.descargarReporteAnualFiscal(santiSession, "kid_santi", 2026),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );

    // 4. El cotutor puede ver movimientos y descargar extractos mensuales, pero NO el reporte anual fiscal (BK-20)
    const extractoCotutor = ledger.descargarExtractoMensual(cotutorSession, "kid_santi", "2026-11");
    assert.equal(extractoCotutor.movimientos.length, 4);
    assert.throws(
      () => ledger.descargarReporteAnualFiscal(cotutorSession, "kid_santi", 2026),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );

    // El titular sí descarga el reporte anual fiscal
    const reporteTitular = ledger.descargarReporteAnualFiscal(mamaSession, "kid_santi", 2026);
    assert.equal(reporteTitular.total_mesadas_unidades_menores, 10500000);
    assert.equal(reporteTitular.total_ahorrado_metas_unidades_menores, 6000000);
    assert.equal(reporteTitular.saldo_cierre_unidades_menores, 2000000);

    // 5. El cotutor puede congelar en emergencia, pero NO descongelar (OQ-8) ni editar reglas sin permiso reglas.editar
    const congeladaPorCotutor = ledger.congelarBilletera(cotutorSession, {
      billetera_id: "kid_santi",
      evento_auditoria_id: "aud_cotutor_freeze_01",
      correlacion_id: "corr_rbac_02",
      now_iso: "2026-11-28T16:12:00.000Z",
    });
    assert.equal(congeladaPorCotutor.estado_billetera, "congelada");

    assert.throws(
      () =>
        ledger.descongelarBilletera(cotutorSession, {
          billetera_id: "kid_santi",
          evento_auditoria_id: "aud_cotutor_unfreeze_fail",
          correlacion_id: "corr_rbac_02",
          now_iso: "2026-11-28T16:13:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso" && err.httpStatus === 403
    );

    const descongeladaPorMama = ledger.descongelarBilletera(mamaSession, {
      billetera_id: "kid_santi",
      evento_auditoria_id: "aud_mama_unfreeze_01",
      correlacion_id: "corr_rbac_02",
      now_iso: "2026-11-28T16:14:00.000Z",
    });
    assert.equal(descongeladaPorMama.estado_billetera, "activa");

    assert.throws(
      () =>
        families.actualizarPolitica(cotutorSession, {
          billetera_id: "kid_santi",
          plantilla_edad: "14_17",
          evento_auditoria_id: "aud_cotutor_policy_fail",
          correlacion_id: "corr_rbac_03",
          actualizada_en: "2026-11-28T16:15:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "sin_permiso"
    );

    // Cuando el titular le otorga permiso reglas.editar al cotutor, este sí puede guardar una nueva versión de la política
    const cotutorConPermiso = families.actualizarPermisosCotutor(
      mamaSession,
      "usr_cotutor_demo",
      ["aprobaciones.decidir", "billetera.congelar", "reglas.editar"]
    );
    const politicaEditada = families.actualizarPolitica(cotutorConPermiso, {
      billetera_id: "kid_santi",
      plantilla_edad: "14_17",
      evento_auditoria_id: "aud_cotutor_policy_ok",
      correlacion_id: "corr_rbac_03",
      actualizada_en: "2026-11-28T16:16:00.000Z",
    });
    assert.equal(politicaEditada.version, 4);
    assert.equal(politicaEditada.plantilla_edad, "14_17");
    assert.deepEqual(politicaEditada.editada_por, {
      tipo: "cotutor",
      id: "usr_cotutor_demo",
    });
  } finally {
    db.close();
  }
});

test("Libro mayor (mesada con 20% a meta, reserva, confirmación, liberación, concurrencia optimista CAS) + pasarela de lectura Pombo (BK-37) y cadena de auditoría SHA-256", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const families = new FamiliesService({ db, contracts, repoRoot: REPO_ROOT });
    const ledger = new LedgerService({ db, contracts, families });
    const audit = new AuditChainService(db, contracts);

    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const santiSession = families.resolveActorSession("kid_santi");

    // 1. Paso 2 de la demo: Mesada de $50.000 (5.000.000 unidades menores) -> separa 20% ($10.000) a meta "bici" y suma $40.000 a disponible (queda en $60.000 disponibles)
    const mesadaRes = ledger.acreditarMesada(mamaSession, {
      billetera_id: "kid_santi",
      propuesta_id: "prop_mesada_santi_01",
      unidades_menores: 5000000,
      movimiento_mesada_id: "mov_mesada_02",
      movimiento_ahorro_id: "mov_ahorro_bici_02",
      evento_auditoria_id: "aud_mesada_02",
      correlacion_id: "corr_mesada_02",
      now_iso: "2026-11-27T18:00:00.000Z",
    });
    assert.equal(mesadaRes.separado_a_meta_unidades_menores, 1000000);
    assert.equal(mesadaRes.disponible_agregado_unidades_menores, 4000000);
    assert.equal(mesadaRes.saldo.disponible, 6000000);
    assert.equal(mesadaRes.saldo.ahorrado_en_metas, 7000000);
    assert.equal(mesadaRes.saldo.total, 13000000);
    assert.equal(mesadaRes.saldo.version, 6);

    // 2. Concurrencia optimista: reservar con una versión desactualizada (version 5 en vez de 6) falla con 409 saldo_cambiado
    assert.throws(
      () =>
        ledger.reservarFondos({
          billetera_id: "kid_santi",
          propuesta_id: "prop_libro_santi_01",
          unidades_menores: 1200000,
          saldo_version_esperada: 5,
          evento_auditoria_id: "aud_reserva_stale",
          correlacion_id: "corr_libro_01",
          now_iso: "2026-11-27T18:30:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.codigo === "saldo_cambiado" && err.httpStatus === 409
    );

    // 3. Paso 3 de la demo: Reservar y confirmar compra de libro de $12.000 (1.200.000) -> quedan $48.000 disponibles
    const trasReservaLibro = ledger.reservarFondos({
      billetera_id: "kid_santi",
      propuesta_id: "prop_libro_santi_01",
      unidades_menores: 1200000,
      saldo_version_esperada: 6,
      evento_auditoria_id: "aud_reserva_libro_01",
      correlacion_id: "corr_libro_01",
      now_iso: "2026-11-27T18:30:00.500Z",
    });
    assert.equal(trasReservaLibro.reservado, 1200000);
    assert.equal(trasReservaLibro.disponible, 4800000);
    assert.equal(trasReservaLibro.version, 7);

    const trasConfirmarLibro = ledger.confirmarReservaComoDebito({
      billetera_id: "kid_santi",
      propuesta_id: "prop_libro_santi_01",
      movimiento_id: "mov_compra_libro_01",
      tipo_movimiento: "compra",
      etiqueta: "Libreria Demo - Libro escolar",
      referencia_proveedor: "sim_tx_libro_01",
      evento_auditoria_id: "aud_confirm_libro_01",
      correlacion_id: "corr_libro_01",
      now_iso: "2026-11-27T18:30:01.000Z",
    });
    assert.equal(trasConfirmarLibro.reservado, 0);
    assert.equal(trasConfirmarLibro.disponible, 4800000);
    assert.equal(trasConfirmarLibro.total, 11800000);
    assert.equal(trasConfirmarLibro.version, 8);

    // 4. Pasarela de lectura de una sola billetera para Pombo (BK-37)
    const contextoPombo = ledger.obtenerContextoLecturaPombo(santiSession, "kid_santi");
    assert.equal(contextoPombo.billetera_id, "kid_santi");
    assert.equal(contextoPombo.plantilla_edad, "10_13");
    assert.equal(contextoPombo.saldo_resumen.disponible, 4800000);
    assert.equal(contextoPombo.metas_activas[0]?.acumulado, 7000000);
    assert.equal(contextoPombo.ultimos_movimientos.length, 7);

    // 5. Verificación criptográfica de toda la cadena de auditoría de la familia
    const verificacionCadena = audit.verifyFamilyAuditChain("fam_demo_01");
    assert.equal(verificacionCadena.valid, true);
    assert.equal(verificacionCadena.totalEvents, 5);
  } finally {
    db.close();
  }
});
