import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { AuditChainService } from "../src/audit/service.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { DomainError } from "../src/families/authorization.ts";
import {
  FamiliesService,
  type DocumentoTyc,
  type RegistroAceptacionTyc,
} from "../src/families/service.ts";
import { computePeriodBounds } from "../src/ledger/periods.ts";
import { LedgerService } from "../src/ledger/service.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

const TYC_AR_V110: DocumentoTyc = {
  pais: "AR",
  version_documento: "v1.1.0-AR",
  hash_documento_sha256: "a".repeat(64),
};

function buildTycPayload(params: {
  id: string;
  titularUserId: string;
  hijoId: string;
  documento: DocumentoTyc;
  nowIso?: string;
}): RegistroAceptacionTyc {
  const nowIso = params.nowIso ?? "2026-11-28T15:00:00.000Z";
  const baseBlocks = ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"];
  const pais = params.documento.pais;
  const bloquesRequeridos =
    pais === "BR"
      ? [...baseBlocks, "CHK_BR_ECA_6"]
      : pais === "CO"
        ? [...baseBlocks, "CHK_CO_COL_7"]
        : baseBlocks;

  return {
    id: params.id,
    titular_user_id: params.titularUserId,
    hijo_id: params.hijoId,
    pais,
    version_documento: params.documento.version_documento,
    hash_documento_sha256: params.documento.hash_documento_sha256,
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

function setup() {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  seedDemoDatabase(db, contracts);
  const families = new FamiliesService({
    db,
    contracts,
    repoRoot: REPO_ROOT,
    documentosTycAdicionales: [TYC_AR_V110],
  });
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

test("TyC: el servidor fija país, versión y hash del documento vigente; bloquea la billetera sin TyC y exige re-aceptar al cambiar la versión", () => {
  const { db, families, ledger, audit } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const vigente = families.obtenerDocumentoTycVigente("fam_demo_01");
    assert.equal(vigente.pais, "AR");
    assert.equal(vigente.version_documento, "v1.0.0-AR");
    assert.match(vigente.hash_documento_sha256, /^[0-9a-f]{64}$/);
    assert.notEqual(
      vigente.hash_documento_sha256,
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );

    const altaValen = (evento: string, creadaEn: string) =>
      ledger.crearBilleteraParaHijo(mamaSession, {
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
        evento_auditoria_id: evento,
        correlacion_id: "corr_alta_valen_01",
        creada_en: creadaEn,
      });

    // 1. Sin aceptación no se crea la billetera
    assert.throws(() => altaValen("aud_alta_valen_fail", "2026-11-28T15:01:00.000Z"), esError("tyc_no_aceptados", 403));

    // 2. Aceptaciones que no corresponden al documento vigente de la familia AR se rechazan
    const rechazadas: Array<[string, RegistroAceptacionTyc]> = [
      [
        "país ajeno (CO para una familia AR)",
        buildTycPayload({
          id: "550e8400-e29b-41d4-a716-446655440010",
          titularUserId: "usr_mama_demo",
          hijoId: "kid_valen",
          documento: { ...vigente, pais: "CO", version_documento: "v1.0.0-CO" },
        }),
      ],
      [
        "hash del texto vacío",
        buildTycPayload({
          id: "550e8400-e29b-41d4-a716-446655440011",
          titularUserId: "usr_mama_demo",
          hijoId: "kid_valen",
          documento: {
            ...vigente,
            hash_documento_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        }),
      ],
      [
        "versión no exigida",
        buildTycPayload({
          id: "550e8400-e29b-41d4-a716-446655440012",
          titularUserId: "usr_mama_demo",
          hijoId: "kid_valen",
          documento: TYC_AR_V110,
        }),
      ],
      [
        "faltan bloques obligatorios",
        {
          ...buildTycPayload({
            id: "550e8400-e29b-41d4-a716-446655440013",
            titularUserId: "usr_mama_demo",
            hijoId: "kid_valen",
            documento: vigente,
          }),
          bloques_requeridos: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4"],
          bloques_aceptados: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4"].map((id) => ({
            bloque_id: id,
            aceptado: true as const,
            timestamp_utc: "2026-11-28T15:00:00.000Z",
          })),
        },
      ],
    ];
    for (const [caso, registro] of rechazadas) {
      assert.throws(
        () => families.registrarAceptacionTyc(mamaSession, registro),
        esError("validacion_esquema", 422),
        caso
      );
    }

    // Un hijo que no es de la familia tampoco se acepta
    assert.throws(
      () =>
        families.registrarAceptacionTyc(
          mamaSession,
          buildTycPayload({
            id: "550e8400-e29b-41d4-a716-446655440014",
            titularUserId: "usr_mama_demo",
            hijoId: "kid_ajeno",
            documento: vigente,
          })
        ),
      esError("billetera_no_encontrada", 404)
    );

    // 3. Aceptar el documento vigente no cambia la versión exigida
    families.registrarAceptacionTyc(
      mamaSession,
      buildTycPayload({
        id: "550e8400-e29b-41d4-a716-446655440015",
        titularUserId: "usr_mama_demo",
        hijoId: "kid_valen",
        documento: vigente,
      })
    );
    assert.equal(families.obtenerDocumentoTycVigente("fam_demo_01").version_documento, "v1.0.0-AR");

    // 4. Solo se puede exigir una versión publicada para el país; al exigirla, la aceptación anterior caduca
    assert.throws(() => families.exigirNuevaVersionTyc(mamaSession, "v9.9.9-AR"), esError("validacion_esquema", 422));
    families.exigirNuevaVersionTyc(mamaSession, "v1.1.0-AR");
    assert.throws(() => altaValen("aud_alta_valen_old_tyc", "2026-11-28T15:02:00.000Z"), esError("tyc_version_superada"));

    // 5. Aceptar la nueva versión permite crear la billetera de Valen
    families.registrarAceptacionTyc(
      mamaSession,
      buildTycPayload({
        id: "550e8400-e29b-41d4-a716-446655440016",
        titularUserId: "usr_mama_demo",
        hijoId: "kid_valen",
        documento: TYC_AR_V110,
      })
    );
    const { saldo, politica } = altaValen("aud_alta_valen_ok", "2026-11-28T15:03:00.000Z");
    assert.equal(saldo.moneda, "ARS");
    assert.equal(saldo.disponible, 1000000);
    assert.equal(saldo.ahorrado_en_metas, 500000);
    assert.equal(politica.plantilla_edad, "6_9");
    // Períodos calculados en la zona de la familia para la fecha de alta, con el límite semanal de 6_9
    const semana = saldo.periodos.find((p) => p.tipo === "semana");
    assert.equal(semana?.desde, "2026-11-23T03:00:00.000Z");
    assert.equal(semana?.hasta, "2026-11-30T03:00:00.000Z");
    assert.equal(semana?.limite, 3000000);

    assert.equal(audit.verifyFamilyAuditChain("fam_demo_01").valid, true);
  } finally {
    db.close();
  }
});

test("Aislamiento multi-familia y permisos RBAC: titular, cotutor (con/sin reglas.editar, OQ-7/OQ-8) e hijo, más extractos y reporte anual fiscal (BK-20)", () => {
  const { db, families, ledger } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const cotutorSession = families.resolveActorSession("usr_cotutor_demo");
    const santiSession = families.resolveActorSession("kid_santi");
    const valenSession = families.resolveActorSession("kid_valen");

    const otraFamiliaTitular = families.crearFamilia({
      familia_id: "fam_lopez_02",
      nombre: "Familia López",
      pais: "MX",
      zona_horaria: "America/Mexico_City",
      titular: { usuario_id: "usr_papa_lopez", nombre: "Pedro López" },
      creada_en: "2026-11-28T16:00:00.000Z",
    });

    assert.throws(() => ledger.obtenerSaldo(otraFamiliaTitular, "kid_santi"), esError("billetera_no_encontrada", 404));
    assert.throws(
      () => ledger.descargarReporteAnualFiscal(otraFamiliaTitular, "kid_santi", 2026),
      esError("billetera_no_encontrada", 404)
    );

    assert.throws(
      () =>
        families.agregarCotutor(mamaSession, {
          usuario_id: "usr_segundo_cotutor",
          nombre: "Tía Ana",
          creado_en: "2026-11-28T16:05:00.000Z",
        }),
      esError("cotutor_limite_excedido", 409)
    );

    const saldoSanti = ledger.obtenerSaldo(santiSession, "kid_santi");
    assert.equal(saldoSanti.disponible, 2000000);
    assert.equal(ledger.listarMovimientos(santiSession, "kid_santi").length, 4);

    assert.throws(() => ledger.obtenerSaldo(valenSession, "kid_santi"), esError("sin_permiso", 403));
    assert.throws(
      () =>
        families.actualizarPolitica(santiSession, {
          billetera_id: "kid_santi",
          plantilla_edad: "14_17",
          evento_auditoria_id: "aud_santi_edit_fail",
          correlacion_id: "corr_rbac_01",
          actualizada_en: "2026-11-28T16:10:00.000Z",
        }),
      esError("sin_permiso", 403)
    );
    assert.throws(() => ledger.descargarExtractoMensual(santiSession, "kid_santi", "2026-11"), esError("sin_permiso", 403));
    assert.throws(() => ledger.descargarReporteAnualFiscal(santiSession, "kid_santi", 2026), esError("sin_permiso", 403));

    const extractoCotutor = ledger.descargarExtractoMensual(cotutorSession, "kid_santi", "2026-11");
    assert.equal(extractoCotutor.movimientos.length, 4);
    assert.throws(() => ledger.descargarReporteAnualFiscal(cotutorSession, "kid_santi", 2026), esError("sin_permiso", 403));
    assert.throws(
      () => ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-13"),
      esError("validacion_esquema", 422)
    );

    const reporteTitular = ledger.descargarReporteAnualFiscal(mamaSession, "kid_santi", 2026);
    assert.equal(reporteTitular.total_mesadas_unidades_menores, 10500000);
    assert.equal(reporteTitular.total_ahorrado_metas_unidades_menores, 6000000);
    assert.equal(reporteTitular.saldo_cierre_unidades_menores, 2000000);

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
      esError("sin_permiso", 403)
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
      esError("sin_permiso")
    );

    const cotutorConPermiso = families.actualizarPermisosCotutor(mamaSession, "usr_cotutor_demo", [
      "aprobaciones.decidir",
      "billetera.congelar",
      "reglas.editar",
    ]);
    const politicaEditada = families.actualizarPolitica(cotutorConPermiso, {
      billetera_id: "kid_santi",
      plantilla_edad: "14_17",
      evento_auditoria_id: "aud_cotutor_policy_ok",
      correlacion_id: "corr_rbac_03",
      actualizada_en: "2026-11-28T16:16:00.000Z",
    });
    assert.equal(politicaEditada.version, 4);
    assert.equal(politicaEditada.plantilla_edad, "14_17");
    assert.deepEqual(politicaEditada.editada_por, { tipo: "cotutor", id: "usr_cotutor_demo" });

    // El límite semanal del saldo se actualiza con la política nueva (14_17: $200.000)
    const saldoTrasPolitica = ledger.obtenerSaldo(mamaSession, "kid_santi");
    assert.equal(saldoTrasPolitica.periodos.find((p) => p.tipo === "semana")?.limite, 20000000);
    assert.equal(saldoTrasPolitica.version, descongeladaPorMama.version + 1);
  } finally {
    db.close();
  }
});

test("Libro mayor: mesada con 20% a meta, reserva, confirmación y liberación con concurrencia optimista, pasarela Pombo (BK-37) y cadena de auditoría", () => {
  const { db, families, ledger, audit } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const santiSession = families.resolveActorSession("kid_santi");

    const mesadaRes = ledger.acreditarMesada(mamaSession, {
      billetera_id: "kid_santi",
      clave_idempotencia: "mesada-2026-11-27",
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
      esError("saldo_cambiado", 409)
    );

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

    // Liberar una reserva devuelve el importe a disponible y a los acumulados del período
    const trasReservaPase = ledger.reservarFondos({
      billetera_id: "kid_santi",
      propuesta_id: "prop_pase_santi_01",
      unidades_menores: 3000000,
      saldo_version_esperada: 8,
      evento_auditoria_id: "aud_reserva_pase_01",
      correlacion_id: "corr_pase_01",
      now_iso: "2026-11-27T19:00:00.000Z",
    });
    assert.equal(trasReservaPase.disponible, 1800000);
    assert.equal(trasReservaPase.periodos.find((p) => p.tipo === "dia")?.reservado, 3000000);

    const trasLiberar = ledger.liberarReserva({
      billetera_id: "kid_santi",
      propuesta_id: "prop_pase_santi_01",
      evento_auditoria_id: "aud_liberar_pase_01",
      correlacion_id: "corr_pase_01",
      now_iso: "2026-11-27T19:05:00.000Z",
    });
    assert.equal(trasLiberar.reservado, 0);
    assert.equal(trasLiberar.disponible, 4800000);
    assert.deepEqual(trasLiberar.reservas_activas, []);
    assert.equal(trasLiberar.periodos.find((p) => p.tipo === "dia")?.reservado, 0);
    assert.equal(trasLiberar.periodos.find((p) => p.tipo === "dia")?.gastado, 1200000);
    assert.equal(trasLiberar.version, 10);

    const contextoPombo = ledger.obtenerContextoLecturaPombo(santiSession, "kid_santi");
    assert.equal(contextoPombo.billetera_id, "kid_santi");
    assert.equal(contextoPombo.plantilla_edad, "10_13");
    assert.equal(contextoPombo.saldo_resumen.disponible, 4800000);
    assert.equal(contextoPombo.metas_activas[0]?.acumulado, 7000000);
    assert.equal(contextoPombo.ultimos_movimientos.length, 7);

    const verificacionCadena = audit.verifyFamilyAuditChain("fam_demo_01");
    assert.equal(verificacionCadena.valid, true);
    assert.equal(verificacionCadena.totalEvents, 7);
  } finally {
    db.close();
  }
});

test("Idempotencia del libro mayor: la mesada, la reserva y la confirmación repetidas devuelven el resultado original sin duplicar", () => {
  const { db, families, ledger } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const mesada = (movimiento: string, unidades = 5000000) =>
      ledger.acreditarMesada(mamaSession, {
        billetera_id: "kid_santi",
        clave_idempotencia: "mesada-2026-11-27",
        propuesta_id: `prop_${movimiento}`,
        unidades_menores: unidades,
        movimiento_mesada_id: movimiento,
        evento_auditoria_id: `aud_${movimiento}`,
        correlacion_id: "corr_mesada_retry",
        now_iso: "2026-11-27T18:00:00.000Z",
      });

    const primera = mesada("mov_mesada_a");
    // Reintento con identificadores nuevos: no acredita dos veces
    assert.deepEqual(mesada("mov_mesada_b"), primera);
    assert.equal(ledger.obtenerSaldo(mamaSession, "kid_santi").total, primera.saldo.total);
    assert.throws(() => mesada("mov_mesada_c", 6000000), esError("idempotency_key_reuse", 422));

    // El titular de otra familia que repite la misma clave no recibe el resultado guardado de Santi
    const otraFamilia = families.crearFamilia({
      familia_id: "fam_otra_03",
      nombre: "Familia Otra",
      pais: "AR",
      zona_horaria: "America/Argentina/Buenos_Aires",
      titular: { usuario_id: "usr_otro_titular", nombre: "Otro" },
      creada_en: "2026-11-27T17:00:00.000Z",
    });
    assert.throws(
      () =>
        ledger.acreditarMesada(otraFamilia, {
          billetera_id: "kid_santi",
          clave_idempotencia: "mesada-2026-11-27",
          propuesta_id: "prop_ajena",
          unidades_menores: 5000000,
          movimiento_mesada_id: "mov_ajeno",
          evento_auditoria_id: "aud_ajeno",
          correlacion_id: "corr_ajeno",
          now_iso: "2026-11-27T18:00:00.000Z",
        }),
      esError("billetera_no_encontrada", 404)
    );
    assert.throws(
      () =>
        ledger.acreditarMesada(mamaSession, {
          billetera_id: "kid_santi",
          clave_idempotencia: " ",
          propuesta_id: "prop_x",
          unidades_menores: 100,
          movimiento_mesada_id: "mov_x",
          evento_auditoria_id: "aud_x",
          correlacion_id: "corr_x",
          now_iso: "2026-11-27T18:00:00.000Z",
        }),
      esError("idempotency_key_requerida", 400)
    );

    const reservar = (unidades: number, version: number) =>
      ledger.reservarFondos({
        billetera_id: "kid_santi",
        propuesta_id: "prop_libro_retry_01",
        unidades_menores: unidades,
        saldo_version_esperada: version,
        evento_auditoria_id: `aud_reserva_retry_${version}_${unidades}`,
        correlacion_id: "corr_reserva_retry",
        now_iso: "2026-11-27T18:30:00.000Z",
      });
    const reserva = reservar(1200000, primera.saldo.version);
    // El reintento llega con la versión esperada original (ya desactualizada) y devuelve el mismo resultado
    assert.deepEqual(reservar(1200000, primera.saldo.version), reserva);
    assert.equal(ledger.obtenerSaldo(mamaSession, "kid_santi").reservas_activas.length, 1);
    assert.throws(() => reservar(1500000, reserva.version), esError("idempotency_key_reuse", 422));

    const confirmar = (movimiento: string) =>
      ledger.confirmarReservaComoDebito({
        billetera_id: "kid_santi",
        propuesta_id: "prop_libro_retry_01",
        movimiento_id: movimiento,
        tipo_movimiento: "compra",
        etiqueta: "Libro",
        referencia_proveedor: "sim_tx_retry_01",
        evento_auditoria_id: `aud_${movimiento}`,
        correlacion_id: "corr_reserva_retry",
        now_iso: "2026-11-27T18:31:00.000Z",
      });
    const confirmada = confirmar("mov_libro_a");
    assert.deepEqual(confirmar("mov_libro_b"), confirmada);
    const compras = ledger
      .listarMovimientos(mamaSession, "kid_santi")
      .filter((m) => m.movimiento_id.startsWith("mov_libro_"));
    assert.equal(compras.length, 1);
  } finally {
    db.close();
  }
});

test("Períodos en la zona IANA de la familia: rotan al cruzar día, semana y mes y los extractos usan el cierre histórico", () => {
  const { db, families, ledger } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");

    // Bordes: el instante `hasta` ya pertenece al período siguiente; semana de lunes a lunes
    assert.deepEqual(computePeriodBounds("dia", "2026-11-28T02:59:59.999Z", "America/Argentina/Buenos_Aires"), {
      desde: "2026-11-27T03:00:00.000Z",
      hasta: "2026-11-28T03:00:00.000Z",
    });
    assert.equal(
      computePeriodBounds("dia", "2026-11-28T03:00:00.000Z", "America/Argentina/Buenos_Aires").desde,
      "2026-11-28T03:00:00.000Z"
    );
    assert.deepEqual(computePeriodBounds("semana", "2026-11-30T03:00:00.000Z", "America/Argentina/Buenos_Aires"), {
      desde: "2026-11-30T03:00:00.000Z",
      hasta: "2026-12-07T03:00:00.000Z",
    });
    assert.deepEqual(computePeriodBounds("mes", "2026-12-31T12:00:00.000Z", "America/Mexico_City"), {
      desde: "2026-12-01T06:00:00.000Z",
      hasta: "2027-01-01T06:00:00.000Z",
    });

    const inicial = ledger.obtenerSaldo(mamaSession, "kid_santi");

    // Lunes 30/11 09:00 local: rota día y semana; el mes de noviembre sigue vigente
    const reservaLunes = ledger.reservarFondos({
      billetera_id: "kid_santi",
      propuesta_id: "prop_lunes_01",
      unidades_menores: 500000,
      saldo_version_esperada: inicial.version,
      evento_auditoria_id: "aud_reserva_lunes_01",
      correlacion_id: "corr_periodos",
      now_iso: "2026-11-30T12:00:00.000Z",
    });
    const dia = reservaLunes.periodos.find((p) => p.tipo === "dia");
    const semana = reservaLunes.periodos.find((p) => p.tipo === "semana");
    const mes = reservaLunes.periodos.find((p) => p.tipo === "mes");
    assert.equal(dia?.desde, "2026-11-30T03:00:00.000Z");
    assert.equal(semana?.desde, "2026-11-30T03:00:00.000Z");
    assert.equal(semana?.gastado, 0);
    assert.equal(semana?.reservado, 500000);
    assert.equal(mes?.desde, inicial.periodos.find((p) => p.tipo === "mes")?.desde);
    assert.equal(mes?.reservado, (inicial.periodos.find((p) => p.tipo === "mes")?.reservado ?? 0) + 500000);

    // 1/12 01:00 local: la confirmación suma al día, la semana y el mes de diciembre
    const confirmadaDiciembre = ledger.confirmarReservaComoDebito({
      billetera_id: "kid_santi",
      propuesta_id: "prop_lunes_01",
      movimiento_id: "mov_compra_lunes_01",
      tipo_movimiento: "compra",
      etiqueta: "Compra de diciembre",
      referencia_proveedor: "sim_tx_lunes_01",
      evento_auditoria_id: "aud_confirm_lunes_01",
      correlacion_id: "corr_periodos",
      now_iso: "2026-12-01T04:00:00.000Z",
    });
    for (const tipo of ["dia", "semana", "mes"] as const) {
      const periodo = confirmadaDiciembre.periodos.find((p) => p.tipo === tipo);
      assert.equal(periodo?.reservado, 0, tipo);
    }
    assert.equal(confirmadaDiciembre.periodos.find((p) => p.tipo === "dia")?.gastado, 500000);
    assert.equal(confirmadaDiciembre.periodos.find((p) => p.tipo === "mes")?.desde, "2026-12-01T03:00:00.000Z");
    assert.equal(confirmadaDiciembre.periodos.find((p) => p.tipo === "mes")?.gastado, 500000);

    // La lectura con fecha devuelve los períodos rotados sin acumulados viejos
    // Una operación con hora anterior al período vigente no borra los acumulados actuales
    const lecturaAtrasada = ledger.obtenerSaldo(mamaSession, "kid_santi", "2026-11-29T12:00:00.000Z");
    assert.deepEqual(lecturaAtrasada.periodos, confirmadaDiciembre.periodos);

    const lecturaEnero = ledger.obtenerSaldo(mamaSession, "kid_santi", "2027-01-15T15:00:00.000Z");
    assert.ok(lecturaEnero.periodos.every((p) => p.gastado === 0 && p.reservado === 0));
    assert.equal(lecturaEnero.version, confirmadaDiciembre.version);

    // Extractos: el cierre de noviembre es el saldo de noviembre, no el actual
    const noviembre = ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-11");
    assert.equal(noviembre.disponible_cierre, reservaLunes.disponible);
    assert.equal(noviembre.movimientos.length, 4);
    const diciembre = ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-12");
    assert.equal(diciembre.disponible_cierre, confirmadaDiciembre.disponible);
    assert.equal(diciembre.movimientos.length, 1);
    const octubre = ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-10");
    assert.equal(octubre.disponible_cierre, 0);
  } finally {
    db.close();
  }
});

test("Cierre histórico del saldo sembrado tras operar en un mes posterior, y liberación que llega antes que la reserva", () => {
  const { db, families, ledger } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    assert.equal(ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-11").disponible_cierre, 2000000);

    // Primera operación en diciembre: el cierre de noviembre sigue siendo el saldo sembrado
    const diciembre = ledger.acreditarMesada(mamaSession, {
      billetera_id: "kid_santi",
      clave_idempotencia: "mesada-2026-12-01",
      propuesta_id: "prop_mesada_dic_01",
      unidades_menores: 10000,
      movimiento_mesada_id: "mov_mesada_dic_01",
      evento_auditoria_id: "aud_mesada_dic_01",
      correlacion_id: "corr_mesada_dic",
      now_iso: "2026-12-01T12:00:00.000Z",
    });
    const noviembre = ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-11");
    assert.equal(noviembre.disponible_cierre, 2000000);
    assert.equal(noviembre.movimientos.length, 4);
    assert.equal(
      ledger.descargarExtractoMensual(mamaSession, "kid_santi", "2026-12").disponible_cierre,
      diciembre.saldo.disponible
    );

    // Liberar antes de reservar falla y no queda cacheado: la liberación real posterior sí libera
    const liberar = () =>
      ledger.liberarReserva({
        billetera_id: "kid_santi",
        propuesta_id: "prop_out_of_order_01",
        evento_auditoria_id: "aud_liberar_ooo",
        correlacion_id: "corr_ooo",
        now_iso: "2026-12-01T12:05:00.000Z",
      });
    assert.throws(liberar, esError("saldo_cambiado", 409));
    const reservado = ledger.reservarFondos({
      billetera_id: "kid_santi",
      propuesta_id: "prop_out_of_order_01",
      unidades_menores: 10000,
      saldo_version_esperada: diciembre.saldo.version,
      evento_auditoria_id: "aud_reserva_ooo",
      correlacion_id: "corr_ooo",
      now_iso: "2026-12-01T12:06:00.000Z",
    });
    assert.equal(reservado.reservado, 10000);
    const liberado = liberar();
    assert.equal(liberado.reservado, 0);
    assert.deepEqual(ledger.obtenerSaldo(mamaSession, "kid_santi").reservas_activas, []);
    // El reintento de la liberación ya hecha devuelve el mismo resultado
    assert.deepEqual(liberar(), liberado);
  } finally {
    db.close();
  }
});

test("Auditoría: alterar una columna SQL duplicada (accion, ts, hash, billetera_id) invalida la cadena", () => {
  for (const [columna, valor] of [
    ["accion", "billetera_congelada"],
    ["ts", "2020-01-01T00:00:00.000Z"],
    ["hash", "f".repeat(64)],
    ["billetera_id", "kid_valen"],
  ] as const) {
    const { db, audit } = setup();
    try {
      assert.equal(audit.verifyFamilyAuditChain("fam_demo_01").valid, true);
      db.prepare(`UPDATE eventos_auditoria SET ${columna} = ? WHERE familia_id = ? AND secuencia = 1`).run(
        valor,
        "fam_demo_01"
      );
      const resultado = audit.verifyFamilyAuditChain("fam_demo_01");
      assert.equal(resultado.valid, false, columna);
      assert.equal(resultado.brokenAtSecuencia, 1, columna);
    } finally {
      db.close();
    }
  }
});

test("Borrador de Pombo (OQ-15): se confirma una sola vez, el reintento devuelve la misma política y se rechaza si la política cambió", () => {
  const { db, families } = setup();
  try {
    const mamaSession = families.resolveActorSession("usr_mama_demo");
    const vigente = families.obtenerPoliticaVigente(mamaSession, "kid_santi");
    const reglas = vigente.reglas;

    families.prepararBorradorPoliticaPombo({
      borrador_id: "borr_01",
      familia_id: "fam_demo_01",
      billetera_id: "kid_santi",
      instruccion_natural: "Mantener las reglas",
      reglas_propuestas: reglas,
      creado_en: "2026-11-28T17:00:00.000Z",
    });
    const confirmar = (evento: string) =>
      families.confirmarBorradorPoliticaPombo(mamaSession, {
        borrador_id: "borr_01",
        evento_auditoria_id: evento,
        correlacion_id: "corr_borr_01",
        confirmado_en: "2026-11-28T17:01:00.000Z",
      });
    const primera = confirmar("aud_borr_01_a");
    assert.equal(primera.version, vigente.version + 1);
    assert.deepEqual(confirmar("aud_borr_01_b"), primera);
    assert.equal(families.obtenerPoliticaVigente(mamaSession, "kid_santi").version, primera.version);

    families.prepararBorradorPoliticaPombo({
      borrador_id: "borr_02",
      familia_id: "fam_demo_01",
      billetera_id: "kid_santi",
      instruccion_natural: "Otra sugerencia",
      reglas_propuestas: reglas,
      creado_en: "2026-11-28T17:02:00.000Z",
    });
    families.actualizarPolitica(mamaSession, {
      billetera_id: "kid_santi",
      plantilla_edad: "14_17",
      evento_auditoria_id: "aud_edicion_manual",
      correlacion_id: "corr_borr_02",
      actualizada_en: "2026-11-28T17:03:00.000Z",
    });
    assert.throws(
      () =>
        families.confirmarBorradorPoliticaPombo(mamaSession, {
          borrador_id: "borr_02",
          evento_auditoria_id: "aud_borr_02",
          correlacion_id: "corr_borr_02",
          confirmado_en: "2026-11-28T17:04:00.000Z",
        }),
      esError("hash_no_coincide", 409)
    );
  } finally {
    db.close();
  }
});

for(const financialChange of [false,true])test(`borrador de reglas tras cambio de voz${financialChange?" y cambio financiero":" solamente"}`,()=>{
 const {db,families}=setup();
 try{
  const actor=families.resolveActorSession("usr_mama_demo"),current=families.obtenerPoliticaVigente(actor,"kid_santi");
  families.prepararBorradorPoliticaPombo({borrador_id:"borr_audio",familia_id:actor.familia_id,billetera_id:"kid_santi",instruccion_natural:"Mantener",reglas_propuestas:current.reglas,creado_en:"2026-11-29T17:00:00Z"});
  families.actualizarPolitica(actor,{billetera_id:"kid_santi",voz_pombo_habilitada:true,...(financialChange?{plantilla_edad:"14_17" as const}:{}),evento_auditoria_id:"aud_audio_01",correlacion_id:"corr_audio_01",actualizada_en:"2026-11-29T17:00:10Z"});
  const confirm=()=>families.confirmarBorradorPoliticaPombo(actor,{borrador_id:"borr_audio",evento_auditoria_id:"aud_audio_02",correlacion_id:"corr_audio_02",confirmado_en:"2026-11-29T17:00:20Z"});
  if(financialChange)assert.throws(confirm,esError("hash_no_coincide",409));
  else{const result=confirm();assert.equal(result.voz_pombo_habilitada,true);assert.deepEqual(result.reglas,current.reglas);}
 }finally{db.close();}
});

test("PUT parcial conserva reglas solo para voz; PUT vacío restaura plantilla",()=>{
 const {db,families}=setup();
 try{
  const actor=families.resolveActorSession("usr_mama_demo"),current=families.obtenerPoliticaVigente(actor,"kid_santi");
  const change=(params:Parameters<typeof families.actualizarPolitica>[1])=>families.actualizarPolitica(actor,params);
  const common={billetera_id:"kid_santi",correlacion_id:"corr_partial",actualizada_en:"2026-11-29T17:00:00Z"};
  change({...common,reglas:[],evento_auditoria_id:"aud_partial_1"});
  assert.deepEqual(change({...common,voz_pombo_habilitada:true,evento_auditoria_id:"aud_partial_2"}).reglas,[]);
  assert.ok(change({...common,evento_auditoria_id:"aud_partial_3"}).reglas.length>0);
  assert.equal(families.obtenerPoliticaVigente(actor,"kid_santi").plantilla_edad,current.plantilla_edad);
 }finally{db.close();}
});
