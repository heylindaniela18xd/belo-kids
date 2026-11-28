import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  MockBeloAdapter,
  buildHolderDirectTransferAuditPayload,
  translateBeloProviderStatus,
  verifyQuoteMatchesExpectedAmount,
} from "../src/belo/mock-adapter.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import type {
  ConsultaReferencia,
  CotizacionEjecucion,
  ResultadoEjecucion,
  SolicitudEjecucion,
  SolicitudTarjeta,
} from "../src/contracts/types.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "contracts", "v1", "examples");

function loadExample<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), "utf8")) as T;
}

test("MockBeloAdapter expone saldo inicial de Santi ($20.000 ARS), actividad sintética y listado de supuestos documentados", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({ db, contracts });

    const saldoSimulado = adapter.obtenerSaldoSimulado("kid_santi");
    assert.ok(saldoSimulado);
    assert.equal(saldoSimulado.moneda, "ARS");
    assert.equal(saldoSimulado.exponente, 2);
    assert.equal(saldoSimulado.disponible, 2000000);
    assert.equal(saldoSimulado.estado_billetera, "activa");
    assert.equal(saldoSimulado.estado_tarjeta, "activa");

    const actividad = adapter.listarActividadSimulada("kid_santi");
    assert.equal(actividad.length, 4);

    const supuestos = adapter.getAssumptions();
    assert.ok(supuestos.some((s) => s.id === "OQ-17"));
    assert.ok(supuestos.some((s) => s.id === "OQ-18"));
    assert.ok(supuestos.some((s) => s.id === "D18"));
  } finally {
    db.close();
  }
});

test("MockBeloAdapter ejecuta pagar_comercio y transferir en dos fases (cotizar -> confirmar) y consultar_operacion", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    let currentClock = new Date("2026-11-27T19:18:42.700Z");
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => currentClock,
    });

    const solicitudConfirmar = loadExample<SolicitudEjecucion>("ejecucion-solicitud.json");
    const solicitudCotizar: SolicitudEjecucion = {
      schema_version: "1.1.0",
      tipo_mensaje: "solicitud_ejecucion",
      operacion: "pagar_comercio",
      fase: "cotizar",
      clave_idempotencia: solicitudConfirmar.clave_idempotencia,
      referencia_externa: solicitudConfirmar.referencia_externa,
      propuesta_id: solicitudConfirmar.propuesta_id,
      billetera_id: solicitudConfirmar.billetera_id,
      monto: solicitudConfirmar.monto,
      comercio: solicitudConfirmar.comercio,
      intento: 1,
      plazo_ms: 10000,
      solicitada_en: "2026-11-27T19:18:42.700Z",
    };

    adapter.setExecutionScenario(`${solicitudCotizar.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      referencia_proveedor: "sim_tx_000123",
    });

    const cotizacion = (await adapter.ejecutar(solicitudCotizar)) as CotizacionEjecucion;
    const expectedCotizacion = loadExample<CotizacionEjecucion>("ejecucion-cotizacion.json");
    assert.deepEqual(cotizacion, expectedCotizacion);

    const consultaEjemplo = loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json");
    const antesDeConfirmar = await adapter.consultarOperacion(consultaEjemplo);
    assert.equal(antesDeConfirmar.hallazgo, "no_encontrada");

    currentClock = new Date("2026-11-27T19:18:43.400Z");
    const resultadoConfirmar = (await adapter.ejecutar(solicitudConfirmar)) as ResultadoEjecucion;
    const expectedConfirmado = loadExample<ResultadoEjecucion>(
      "ejecucion-resultado-confirmado.json"
    );
    assert.deepEqual(resultadoConfirmar, expectedConfirmado);

    currentClock = new Date("2026-11-27T19:19:05.100Z");
    const consultaPostConfirm = await adapter.consultarOperacion(consultaEjemplo);
    assert.deepEqual(consultaPostConfirm, loadExample("ejecucion-respuesta-consulta.json"));
  } finally {
    db.close();
  }
});

test("MockBeloAdapter garantiza idempotencia por (clave_idempotencia, operacion, fase) y rechaza si cambia el monto cotizado (OQ-17)", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    let currentClock = new Date("2026-11-28T15:00:00.000Z");
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => currentClock,
    });

    const solicitudP2PCotizar = loadExample<SolicitudEjecucion>(
      "ejecucion-solicitud-transferir.json"
    );

    const quote1 = (await adapter.ejecutar(solicitudP2PCotizar)) as CotizacionEjecucion;
    assert.equal(quote1.tipo_mensaje, "cotizacion");

    currentClock = new Date("2026-11-28T15:00:10.000Z");
    const quote2 = (await adapter.ejecutar(solicitudP2PCotizar)) as CotizacionEjecucion;
    assert.deepEqual(quote2, quote1);

    const conflicto = (await adapter.ejecutar({
      ...solicitudP2PCotizar,
      monto: { unidades_menores: 999999, exponente: 2, moneda: "ARS" },
    })) as ResultadoEjecucion;
    assert.equal(conflicto.tipo_mensaje, "resultado_ejecucion");
    assert.equal(conflicto.resultado, "rechazado");
    assert.equal(conflicto.motivo_rechazo, "operacion_invalida");

    // OQ-17: si la cotización del proveedor trajo un monto distinto del de la propuesta, no se confirma
    const checkDiff = verifyQuoteMatchesExpectedAmount(solicitudP2PCotizar.monto, {
      unidades_menores: 550000,
      exponente: 2,
      moneda: "ARS",
    });
    assert.equal(checkDiff.matches, false);
  } finally {
    db.close();
  }
});

test("MockBeloAdapter simula todos los modos de fallo, traducción OQ-18 (approval: null) y auditoría de transferencia directa del titular (D18)", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const currentClock = new Date("2026-11-28T15:00:02.000Z");
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => currentClock,
    });

    const baseTransfer = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");

    adapter.setExecutionScenario("prop_p2p_abuela_01", {
      outcome: "pendiente_proveedor",
      causa_pendiente: "aprobacion_titular",
      referencia_proveedor: "belo_tx_7f3a",
    });

    const resPendiente = (await adapter.ejecutar({
      ...baseTransfer,
      fase: "confirmar",
      referencia_proveedor: "belo_tx_7f3a",
    })) as ResultadoEjecucion;

    assert.deepEqual(
      resPendiente,
      loadExample<ResultadoEjecucion>("ejecucion-resultado-pendiente.json")
    );

    const adapterIncierto = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-27T19:18:52.900Z"),
    });
    adapterIncierto.setExecutionScenario("prop_pase_santi_01", {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      referencia_proveedor: "sim_tx_000123",
      final_lookup_hallazgo: "encontrada_confirmada",
    });

    const solicitudConfirmar = loadExample<SolicitudEjecucion>("ejecucion-solicitud.json");
    const resIncierto = (await adapterIncierto.ejecutar(
      solicitudConfirmar
    )) as ResultadoEjecucion;
    assert.deepEqual(
      resIncierto,
      loadExample<ResultadoEjecucion>("ejecucion-resultado-incierto.json")
    );

    adapterIncierto.setLookupScenario("sim_tx_000123", {
      hallazgo: "consulta_fallida",
    });
    const consultaFallida = await adapterIncierto.consultarOperacion(
      loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json")
    );
    assert.equal(consultaFallida.hallazgo, "consulta_fallida");

    const consultaReconciliada = await adapterIncierto.consultarOperacion(
      loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json")
    );
    assert.equal(consultaReconciliada.hallazgo, "encontrada_confirmada");

    // OQ-18: approval: null sigue directamente a status sin afirmar segundo paso en la app
    const statusSuccessNoApproval = translateBeloProviderStatus({
      status: "success",
      approval: null,
    });
    assert.equal(statusSuccessNoApproval.resultado, "confirmado");
    assert.equal(statusSuccessNoApproval.requiere_paso_app_titular, false);

    const statusPendingNoApproval = translateBeloProviderStatus({
      status: "pending",
      approval: null,
    });
    assert.equal(statusPendingNoApproval.resultado, "pendiente_proveedor");
    assert.equal(statusPendingNoApproval.causa_pendiente, "liquidacion");
    assert.equal(statusPendingNoApproval.requiere_paso_app_titular, false);

    // D18: registro de auditoría de transferencia directa del titular sin propuesta_id infantil
    const holderAudit = buildHolderDirectTransferAuditPayload({
      titular_id: "usr_mama_demo",
      cotizacion: {
        referencia_proveedor: "belo_tx_holder_01",
        belotag_destino: "@abuela.demo",
        monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
        comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
        expira_en: "2026-11-28T15:05:00.000Z",
        recibido_en: "2026-11-28T15:00:00.000Z",
      },
      fase: "ejecucion_confirmada",
    });
    assert.equal(holderAudit.propuesta_id, null);
    assert.equal(holderAudit.payload.operacion_titular_directa, true);
  } finally {
    db.close();
  }
});

test("MockBeloAdapter gestiona tarjeta virtual (emitir_virtual, congelar, descongelar) con idempotencia bk-card-*", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-27T20:03:11.300Z"),
    });

    const solicitudCongelar = loadExample<SolicitudTarjeta>("ejecucion-solicitud-congelar.json");
    const resCongelar = await adapter.gestionarTarjeta(solicitudCongelar);
    assert.deepEqual(resCongelar, loadExample("ejecucion-resultado-tarjeta.json"));
    assert.equal(adapter.obtenerSaldoSimulado("kid_santi")?.estado_tarjeta, "congelada");

    const resRetry = await adapter.gestionarTarjeta(solicitudCongelar);
    assert.deepEqual(resRetry, resCongelar);

    const resYaCongelada = await adapter.gestionarTarjeta({
      ...solicitudCongelar,
      clave_idempotencia: "bk-card-kid_santi-evt_riesgo_06",
    });
    assert.equal(resYaCongelada.resultado, "ya_aplicado");
    assert.equal(resYaCongelada.estado_tarjeta, "congelada");

    const resDescongelar = await adapter.gestionarTarjeta({
      ...solicitudCongelar,
      clave_idempotencia: "bk-card-kid_santi-evt_descongelar_01",
      accion: "descongelar",
      motivo: "pedido_titular",
    });
    assert.equal(resDescongelar.resultado, "aplicado");
    assert.equal(resDescongelar.estado_tarjeta, "activa");
  } finally {
    db.close();
  }
});
