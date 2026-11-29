import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import {
  MockBeloAdapter,
  buildHolderDirectTransferAuditPayload,
  translateBeloProviderStatus,
} from "../src/belo/mock-adapter.ts";
import type { MockExecutionScenario } from "../src/belo/scenarios.ts";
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

/** Arma la solicitud de cotización equivalente a una solicitud de confirmación. */
function cotizarDesde(confirmar: SolicitudEjecucion, solicitadaEn: string): SolicitudEjecucion {
  const { referencia_proveedor: _omitida, ...resto } = confirmar;
  return { ...resto, fase: "cotizar", solicitada_en: solicitadaEn };
}

/** Arma la solicitud de confirmación de una cotización ya emitida. */
function confirmarDesde(
  cotizar: SolicitudEjecucion,
  referenciaProveedor: string,
  solicitadaEn: string = cotizar.solicitada_en
): SolicitudEjecucion {
  return {
    ...cotizar,
    fase: "confirmar",
    referencia_proveedor: referenciaProveedor,
    solicitada_en: solicitadaEn,
  };
}

function contarConfirmaciones(db: DatabaseSync, referenciaProveedor: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM ejecuciones_belo
       WHERE fase = 'confirmar' AND referencia_proveedor = ?`
    )
    .get(referenciaProveedor) as { total: number };
  return row.total;
}

function crearBaseTemporal(): { dbPath: string; limpiar: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk7-mock-belo-"));
  return {
    dbPath: path.join(dir, "demo.sqlite"),
    limpiar: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function esRechazo(resultado: CotizacionEjecucion | ResultadoEjecucion, motivo: string): void {
  assert.equal(resultado.tipo_mensaje, "resultado_ejecucion");
  const r = resultado as ResultadoEjecucion;
  assert.equal(r.resultado, "rechazado");
  assert.equal(r.motivo_rechazo, motivo);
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

test("MockBeloAdapter ejecuta pagar_comercio en dos fases (cotizar -> confirmar) y consultar_operacion con los vectores canónicos", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    let currentClock = new Date("2026-11-27T19:18:42.700Z");
    const adapter = new MockBeloAdapter({ db, contracts, clock: () => currentClock });

    const solicitudConfirmar = loadExample<SolicitudEjecucion>("ejecucion-solicitud.json");
    const solicitudCotizar = cotizarDesde(solicitudConfirmar, "2026-11-27T19:18:42.700Z");

    adapter.setExecutionScenario(`${solicitudCotizar.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      referencia_proveedor: "sim_tx_000123",
    });

    const cotizacion = (await adapter.ejecutar(solicitudCotizar)) as CotizacionEjecucion;
    assert.deepEqual(cotizacion, loadExample<CotizacionEjecucion>("ejecucion-cotizacion.json"));

    const consultaEjemplo = loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json");
    const antesDeConfirmar = await adapter.consultarOperacion(consultaEjemplo);
    assert.equal(antesDeConfirmar.hallazgo, "no_encontrada");

    currentClock = new Date("2026-11-27T19:18:43.400Z");
    const resultadoConfirmar = (await adapter.ejecutar(solicitudConfirmar)) as ResultadoEjecucion;
    assert.deepEqual(
      resultadoConfirmar,
      loadExample<ResultadoEjecucion>("ejecucion-resultado-confirmado.json")
    );

    currentClock = new Date("2026-11-27T19:19:05.100Z");
    const consultaPostConfirm = await adapter.consultarOperacion(consultaEjemplo);
    assert.deepEqual(consultaPostConfirm, loadExample("ejecucion-respuesta-consulta.json"));
  } finally {
    db.close();
  }
});

test("MockBeloAdapter rechaza confirmar sin una cotización persistida, sea cual sea el escenario configurado", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-28T15:00:02.000Z"),
    });
    const base = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");

    const escenarios: MockExecutionScenario[] = [
      { outcome: "confirmado", referencia_proveedor: "sim_tx_sin_preview" },
      { outcome: "rechazado", motivo_rechazo: "limite_proveedor" },
      { outcome: "pendiente_proveedor", causa_pendiente: "aprobacion_titular" },
      { outcome: "incierto", causa_incertidumbre: "timeout" },
    ];

    for (const [indice, escenario] of escenarios.entries()) {
      const propuestaId = `prop_sin_preview_${indice}`;
      adapter.setExecutionScenario(propuestaId, escenario);
      const resultado = await adapter.ejecutar({
        ...base,
        fase: "confirmar",
        clave_idempotencia: `bk-exec-${propuestaId}`,
        propuesta_id: propuestaId,
        referencia_externa: propuestaId,
        referencia_proveedor: "sim_tx_sin_preview",
      });
      esRechazo(resultado, "operacion_invalida");
    }

    // Sin referencia_proveedor el propio contrato rechaza la solicitud de confirmación.
    await assert.rejects(() => adapter.ejecutar({ ...base, fase: "confirmar" }));
    assert.equal(contarConfirmaciones(db, "sim_tx_sin_preview"), 0);
  } finally {
    db.close();
  }
});

test("MockBeloAdapter solo cotiza o rechaza en la fase cotizar: incierto y pendiente inyectados al cotizar terminan en rechazado", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-28T15:00:00.000Z"),
    });
    const base = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");

    const escenarios: Array<[string, MockExecutionScenario]> = [
      ["incierto", { outcome: "incierto", causa_incertidumbre: "timeout", referencia_proveedor: "sim_tx_000777" }],
      ["pendiente", { outcome: "pendiente_proveedor", causa_pendiente: "aprobacion_titular", referencia_proveedor: "sim_tx_000778" }],
    ];
    for (const [nombre, escenario] of escenarios) {
      const propuestaId = `prop_cotizar_${nombre}_01`;
      const cotizar: SolicitudEjecucion = {
        ...base,
        clave_idempotencia: `bk-exec-${propuestaId}`,
        propuesta_id: propuestaId,
        referencia_externa: propuestaId,
      };
      adapter.setExecutionScenario(`${cotizar.clave_idempotencia}:cotizar`, escenario);

      const resultado = (await adapter.ejecutar(cotizar)) as ResultadoEjecucion;
      esRechazo(resultado, "operacion_invalida");
      assert.equal(resultado.referencia_proveedor, null, nombre);
      assert.equal(resultado.reintentable, false, nombre);
      // El reintento devuelve el mismo rechazo y nunca deja una operación confirmada o pendiente
      assert.deepEqual(await adapter.ejecutar(cotizar), resultado, nombre);

      const filas = db
        .prepare(
          `SELECT fase, estado_resultado FROM ejecuciones_belo WHERE propuesta_id = ? ORDER BY fase`
        )
        .all(propuestaId) as Array<{ fase: string; estado_resultado: string }>;
      assert.deepEqual(
        filas.map((f) => ({ fase: f.fase, estado_resultado: f.estado_resultado })),
        [{ fase: "cotizar", estado_resultado: "rechazado" }],
        nombre
      );

      // Sin cotización válida, tampoco se puede confirmar con la referencia del escenario
      esRechazo(
        await adapter.ejecutar(confirmarDesde(cotizar, escenario.referencia_proveedor as string)),
        "operacion_invalida"
      );
      const consulta = await adapter.consultarOperacion({
        schema_version: "1.1.0",
        tipo_mensaje: "consulta_referencia",
        operacion: "consultar_operacion",
        referencia_externa: propuestaId,
        billetera_id: base.billetera_id,
        desde: "2026-11-28T14:00:00.000Z",
        plazo_ms: 5000,
      });
      assert.ok(
        consulta.hallazgo !== "encontrada_confirmada" && consulta.hallazgo !== "encontrada_pendiente",
        nombre
      );
    }

    // Un rechazo inyectado al cotizar conserva su motivo
    const rechazoPropuesta = "prop_cotizar_rechazo_01";
    const cotizarRechazo: SolicitudEjecucion = {
      ...base,
      clave_idempotencia: `bk-exec-${rechazoPropuesta}`,
      propuesta_id: rechazoPropuesta,
      referencia_externa: rechazoPropuesta,
    };
    adapter.setExecutionScenario(`${cotizarRechazo.clave_idempotencia}:cotizar`, {
      outcome: "rechazado",
      motivo_rechazo: "limite_proveedor",
    });
    esRechazo(await adapter.ejecutar(cotizarRechazo), "limite_proveedor");
  } finally {
    db.close();
  }
});

test("MockBeloAdapter mide el vencimiento de la cotización con su propio reloj, aunque haya escenario y una fecha de solicitud antigua", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    let currentClock = new Date("2026-11-28T15:00:00.000Z");
    const adapter = new MockBeloAdapter({ db, contracts, clock: () => currentClock });

    const cotizar = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");
    const cotizacion = (await adapter.ejecutar(cotizar)) as CotizacionEjecucion;
    assert.equal(cotizacion.expira_en, "2026-11-28T15:05:00.000Z");

    adapter.setExecutionScenario(cotizar.propuesta_id, {
      outcome: "confirmado",
      referencia_proveedor: cotizacion.referencia_proveedor,
    });

    // Seis minutos después, con una solicitada_en anterior al vencimiento: igual se rechaza.
    currentClock = new Date("2026-11-28T15:06:00.000Z");
    const vencida = await adapter.ejecutar(
      confirmarDesde(cotizar, cotizacion.referencia_proveedor, "2026-11-28T15:00:01.000Z")
    );
    esRechazo(vencida, "aprobacion_proveedor_vencida");
  } finally {
    db.close();
  }
});

test("MockBeloAdapter ata el confirm a una única cotización y a sus términos exactos, y conserva la comisión cotizada (OQ-17)", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-28T15:00:00.000Z"),
    });

    const cotizar = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");
    adapter.setExecutionScenario(`${cotizar.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      comision_unidades_menores: 1500,
    });
    const cotizacion = (await adapter.ejecutar(cotizar)) as CotizacionEjecucion;
    assert.equal(cotizacion.comision?.unidades_menores, 1500);
    const ref = cotizacion.referencia_proveedor;
    const confirmar = confirmarDesde(cotizar, ref);

    // Cualquier término distinto del cotizado se rechaza.
    const variantes: Array<Partial<SolicitudEjecucion>> = [
      { contraparte: { contacto_id: "contacto_otro", nombre: "Otro" } },
      { monto: { unidades_menores: 400000, exponente: 2, moneda: "ARS" } },
      { billetera_id: "kid_valen" },
      { propuesta_id: "prop_ajena_01", referencia_externa: "prop_ajena_01" },
      { clave_idempotencia: "bk-exec-prop_ajena_01" },
    ];
    for (const variante of variantes) {
      esRechazo(await adapter.ejecutar({ ...confirmar, ...variante }), "operacion_invalida");
    }
    const { contraparte: _sinContraparte, ...confirmarSinContraparte } = confirmar;
    esRechazo(
      await adapter.ejecutar({
        ...confirmarSinContraparte,
        operacion: "pagar_comercio",
        comercio: { id: "mch_juego_demo", nombre: "Juego Demo" },
      }),
      "operacion_invalida"
    );
    assert.equal(contarConfirmaciones(db, ref), 0);

    // Con los términos exactos se confirma y se conserva la comisión cotizada.
    const confirmado = (await adapter.ejecutar(confirmar)) as ResultadoEjecucion;
    assert.equal(confirmado.resultado, "confirmado");
    assert.deepEqual(confirmado.comision, cotizacion.comision);

    // La cotización ya usada no se puede confirmar con otra clave.
    esRechazo(
      await adapter.ejecutar({ ...confirmar, clave_idempotencia: "bk-exec-prop_reuso_01" }),
      "operacion_invalida"
    );
    assert.equal(contarConfirmaciones(db, ref), 1);

    // Un escenario de confirmación con otra referencia no cambia el transactionId cotizado.
    for (const escenario of [
      { outcome: "confirmado", referencia_proveedor: "sim_tx_other_999" },
      { outcome: "incierto", causa_incertidumbre: "timeout", referencia_proveedor: "sim_tx_other_999" },
    ] as MockExecutionScenario[]) {
      const propuestaId = `prop_p2p_escenario_${escenario.outcome}`;
      const cotizarOtra: SolicitudEjecucion = {
        ...cotizar,
        clave_idempotencia: `bk-exec-${propuestaId}`,
        propuesta_id: propuestaId,
        referencia_externa: propuestaId,
      };
      adapter.setExecutionScenario(propuestaId, escenario);
      const cot = (await adapter.ejecutar(cotizarOtra)) as CotizacionEjecucion;
      const res = (await adapter.ejecutar(confirmarDesde(cotizarOtra, cot.referencia_proveedor))) as ResultadoEjecucion;
      assert.equal(res.referencia_proveedor, cot.referencia_proveedor, escenario.outcome);
    }

    // Si el proveedor cotiza otro monto, el confirm con el monto de la propuesta se rechaza.
    const cotizarAlterada: SolicitudEjecucion = {
      ...cotizar,
      clave_idempotencia: "bk-exec-prop_p2p_alterada_01",
      propuesta_id: "prop_p2p_alterada_01",
      referencia_externa: "prop_p2p_alterada_01",
    };
    adapter.setExecutionScenario(`${cotizarAlterada.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      monto_cotizado_override: { unidades_menores: 550000, exponente: 2, moneda: "ARS" },
    });
    const cotizacionAlterada = (await adapter.ejecutar(cotizarAlterada)) as CotizacionEjecucion;
    assert.equal(cotizacionAlterada.monto.unidades_menores, 550000);
    esRechazo(
      await adapter.ejecutar(confirmarDesde(cotizarAlterada, cotizacionAlterada.referencia_proveedor)),
      "operacion_invalida"
    );
    esRechazo(
      await adapter.ejecutar({
        ...confirmarDesde(cotizarAlterada, cotizacionAlterada.referencia_proveedor),
        monto: cotizacionAlterada.monto,
      }),
      "operacion_invalida"
    );
  } finally {
    db.close();
  }
});

test("MockBeloAdapter simula los modos de fallo con preview previa, la traducción OQ-18 (approval: null) y la auditoría directa del titular (D18)", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-28T15:00:02.000Z"),
    });

    const cotizarTransfer = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");
    adapter.setExecutionScenario(`${cotizarTransfer.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      referencia_proveedor: "belo_tx_7f3a",
    });
    await adapter.ejecutar(cotizarTransfer);

    adapter.setExecutionScenario("prop_p2p_abuela_01", {
      outcome: "pendiente_proveedor",
      causa_pendiente: "aprobacion_titular",
      referencia_proveedor: "belo_tx_7f3a",
    });
    const resPendiente = (await adapter.ejecutar(
      confirmarDesde(cotizarTransfer, "belo_tx_7f3a")
    )) as ResultadoEjecucion;
    assert.deepEqual(
      resPendiente,
      loadExample<ResultadoEjecucion>("ejecucion-resultado-pendiente.json")
    );

    const adapterIncierto = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-27T19:18:52.900Z"),
    });
    const solicitudConfirmar = loadExample<SolicitudEjecucion>("ejecucion-solicitud.json");
    const cotizarPase = cotizarDesde(solicitudConfirmar, "2026-11-27T19:18:42.700Z");
    adapterIncierto.setExecutionScenario(`${cotizarPase.clave_idempotencia}:cotizar`, {
      outcome: "confirmado",
      referencia_proveedor: "sim_tx_000123",
    });
    await adapterIncierto.ejecutar(cotizarPase);

    adapterIncierto.setExecutionScenario("prop_pase_santi_01", {
      outcome: "incierto",
      causa_incertidumbre: "timeout",
      referencia_proveedor: "sim_tx_000123",
      final_lookup_hallazgo: "encontrada_confirmada",
    });
    const resIncierto = (await adapterIncierto.ejecutar(solicitudConfirmar)) as ResultadoEjecucion;
    assert.deepEqual(
      resIncierto,
      loadExample<ResultadoEjecucion>("ejecucion-resultado-incierto.json")
    );

    adapterIncierto.setLookupScenario("sim_tx_000123", { hallazgo: "consulta_fallida" });
    const consultaFallida = await adapterIncierto.consultarOperacion(
      loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json")
    );
    assert.equal(consultaFallida.hallazgo, "consulta_fallida");

    const consultaReconciliada = await adapterIncierto.consultarOperacion(
      loadExample<ConsultaReferencia>("ejecucion-consulta-referencia.json")
    );
    assert.equal(consultaReconciliada.hallazgo, "encontrada_confirmada");

    // OQ-18: approval: null sigue directamente a status sin afirmar segundo paso en la app
    const statusSuccessNoApproval = translateBeloProviderStatus({ status: "success", approval: null });
    assert.equal(statusSuccessNoApproval.resultado, "confirmado");
    assert.equal(statusSuccessNoApproval.requiere_paso_app_titular, false);

    const statusPendingNoApproval = translateBeloProviderStatus({ status: "pending", approval: null });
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

test("MockBeloAdapter lleva pendiente_proveedor a confirmado, rechazado o vencido y lo conserva tras reabrir SQLite", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const { dbPath, limpiar } = crearBaseTemporal();
  let currentClock = new Date("2026-11-28T15:00:00.000Z");
  const clock = () => currentClock;
  try {
    let db = openSqliteDatabase(dbPath);
    seedDemoDatabase(db, contracts);
    let adapter = new MockBeloAdapter({ db, contracts, clock });
    const base = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");

    const crearPendiente = async (sufijo: string) => {
      const propuestaId = `prop_pend_${sufijo}`;
      const cotizar: SolicitudEjecucion = {
        ...base,
        clave_idempotencia: `bk-exec-${propuestaId}`,
        propuesta_id: propuestaId,
        referencia_externa: propuestaId,
        solicitada_en: currentClock.toISOString(),
      };
      const cotizacion = (await adapter.ejecutar(cotizar)) as CotizacionEjecucion;
      adapter.setExecutionScenario(propuestaId, {
        outcome: "pendiente_proveedor",
        causa_pendiente: "aprobacion_titular",
      });
      const pendiente = (await adapter.ejecutar(
        confirmarDesde(cotizar, cotizacion.referencia_proveedor)
      )) as ResultadoEjecucion;
      assert.equal(pendiente.resultado, "pendiente_proveedor");
      return { propuestaId, ref: cotizacion.referencia_proveedor };
    };
    const consultar = (op: { propuestaId: string; ref: string }) =>
      adapter.consultarOperacion({
        schema_version: "1.1.0",
        tipo_mensaje: "consulta_referencia",
        operacion: "consultar_operacion",
        referencia_externa: op.propuestaId,
        referencia_proveedor: op.ref,
        billetera_id: "kid_santi",
        desde: "2026-11-28T14:00:00.000Z",
        plazo_ms: 5000,
      });

    const aprobada = await crearPendiente("aprobada");
    const rechazada = await crearPendiente("rechazada");
    const vencida = await crearPendiente("vencida");

    const tardiaResolverPrimero = await crearPendiente("tardia_resolver");
    const tardiaConsultarPrimero = await crearPendiente("tardia_consultar");

    adapter.resolverPendienteSimulado(aprobada.ref, "confirmado");
    adapter.resolverPendienteSimulado(rechazada.ref, "rechazado");
    assert.throws(() => adapter.resolverPendienteSimulado(aprobada.ref, "rechazado"));

    // Pasado el plazo de 15 minutos, la consulta lo registra como vencido.
    currentClock = new Date("2026-11-28T15:16:00.000Z");
    const consultaVencida = await consultar(vencida);
    assert.equal(consultaVencida.hallazgo, "encontrada_rechazada");
    assert.equal(consultaVencida.motivo_rechazo, "aprobacion_proveedor_vencida");

    // Aprobación tardía, en los dos órdenes: resolver antes de consultar o consultar antes de resolver.
    // En ambos casos queda rechazada por vencimiento, nunca confirmada.
    assert.throws(() => adapter.resolverPendienteSimulado(tardiaResolverPrimero.ref, "confirmado"), /venció/);
    const trasResolverTarde = await consultar(tardiaResolverPrimero);
    assert.equal(trasResolverTarde.hallazgo, "encontrada_rechazada");
    assert.equal(trasResolverTarde.motivo_rechazo, "aprobacion_proveedor_vencida");

    assert.equal((await consultar(tardiaConsultarPrimero)).motivo_rechazo, "aprobacion_proveedor_vencida");
    assert.throws(() => adapter.resolverPendienteSimulado(tardiaConsultarPrimero.ref, "confirmado"));
    assert.equal((await consultar(tardiaConsultarPrimero)).hallazgo, "encontrada_rechazada");

    // Reinicio: se cierra y se reabre la base; los tres desenlaces siguen ahí.
    db.close();
    db = openSqliteDatabase(dbPath);
    adapter = new MockBeloAdapter({ db, contracts, clock });
    try {
      assert.equal((await consultar(aprobada)).hallazgo, "encontrada_confirmada");
      const trasReinicioRechazada = await consultar(rechazada);
      assert.equal(trasReinicioRechazada.hallazgo, "encontrada_rechazada");
      assert.equal(trasReinicioRechazada.motivo_rechazo, "aprobacion_proveedor_rechazada");
      const trasReinicioVencida = await consultar(vencida);
      assert.equal(trasReinicioVencida.hallazgo, "encontrada_rechazada");
      assert.equal(trasReinicioVencida.motivo_rechazo, "aprobacion_proveedor_vencida");
    } finally {
      db.close();
    }
  } finally {
    limpiar();
  }
});

test("MockBeloAdapter no reutiliza referencias del proveedor al recrear el adaptador sobre la misma base", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const { dbPath, limpiar } = crearBaseTemporal();
  const clock = () => new Date("2026-11-28T15:00:00.000Z");
  try {
    const base = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");
    const cotizarPara = (propuestaId: string): SolicitudEjecucion => ({
      ...base,
      clave_idempotencia: `bk-exec-${propuestaId}`,
      propuesta_id: propuestaId,
      referencia_externa: propuestaId,
    });

    let db = openSqliteDatabase(dbPath);
    seedDemoDatabase(db, contracts);
    const primera = (await new MockBeloAdapter({ db, contracts, clock }).ejecutar(
      cotizarPara("prop_ref_01")
    )) as CotizacionEjecucion;
    db.close();

    db = openSqliteDatabase(dbPath);
    try {
      const segunda = (await new MockBeloAdapter({ db, contracts, clock }).ejecutar(
        cotizarPara("prop_ref_02")
      )) as CotizacionEjecucion;
      assert.equal(primera.referencia_proveedor, "sim_tx_000101");
      assert.equal(segunda.referencia_proveedor, "sim_tx_000102");
    } finally {
      db.close();
    }
  } finally {
    limpiar();
  }
});

test("MockBeloAdapter consulta solo por referencia_proveedor cuando llega, sin devolver otra operación con la misma referencia_externa", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-28T15:00:00.000Z"),
    });
    const base = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");

    // Operación A confirmada y operación B solo cotizada, ambas con la misma referencia_externa.
    const cotizarA = base;
    const cotizacionA = (await adapter.ejecutar(cotizarA)) as CotizacionEjecucion;
    await adapter.ejecutar(confirmarDesde(cotizarA, cotizacionA.referencia_proveedor));
    const cotizarB: SolicitudEjecucion = { ...base, clave_idempotencia: "bk-exec-prop_p2p_abuela_01-otra" };
    const cotizacionB = (await adapter.ejecutar(cotizarB)) as CotizacionEjecucion;
    assert.notEqual(cotizacionA.referencia_proveedor, cotizacionB.referencia_proveedor);

    const consulta: ConsultaReferencia = {
      schema_version: "1.1.0",
      tipo_mensaje: "consulta_referencia",
      operacion: "consultar_operacion",
      referencia_externa: base.referencia_externa,
      referencia_proveedor: cotizacionB.referencia_proveedor,
      billetera_id: base.billetera_id,
      desde: "2026-11-28T14:00:00.000Z",
      plazo_ms: 5000,
    };
    const porReferenciaB = await adapter.consultarOperacion(consulta);
    assert.equal(porReferenciaB.hallazgo, "no_encontrada");
    assert.equal(porReferenciaB.referencia_proveedor, cotizacionB.referencia_proveedor);

    const porReferenciaA = await adapter.consultarOperacion({
      ...consulta,
      referencia_proveedor: cotizacionA.referencia_proveedor,
    });
    assert.equal(porReferenciaA.hallazgo, "encontrada_confirmada");
  } finally {
    db.close();
  }
});

test("MockBeloAdapter rechaza cotizar y confirmar pagar_comercio con la tarjeta congelada y lo permite tras descongelar", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);
    const adapter = new MockBeloAdapter({
      db,
      contracts,
      clock: () => new Date("2026-11-27T19:18:43.000Z"),
    });
    const confirmarPago = loadExample<SolicitudEjecucion>("ejecucion-solicitud.json");
    const cotizarPago = cotizarDesde(confirmarPago, "2026-11-27T19:18:42.700Z");
    const congelar = loadExample<SolicitudTarjeta>("ejecucion-solicitud-congelar.json");

    // Cotizado antes de congelar: el confirm se rechaza mientras la tarjeta está congelada.
    const cotizacion = (await adapter.ejecutar(cotizarPago)) as CotizacionEjecucion;
    await adapter.gestionarTarjeta(congelar);
    const confirmarConCotizacion = confirmarDesde(cotizarPago, cotizacion.referencia_proveedor);
    esRechazo(await adapter.ejecutar(confirmarConCotizacion), "cuenta_bloqueada_proveedor");

    // Un pago nuevo tampoco se cotiza; la transferencia, que no usa tarjeta, sí.
    esRechazo(
      await adapter.ejecutar({
        ...cotizarPago,
        clave_idempotencia: "bk-exec-prop_pago_nuevo_01",
        propuesta_id: "prop_pago_nuevo_01",
        referencia_externa: "prop_pago_nuevo_01",
      }),
      "cuenta_bloqueada_proveedor"
    );
    const transferencia = await adapter.ejecutar({
      ...loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json"),
      solicitada_en: "2026-11-27T19:18:43.000Z",
    });
    assert.equal(transferencia.tipo_mensaje, "cotizacion");

    // Tras descongelar, la misma clave confirma (el rechazo anterior no quedó persistido).
    await adapter.gestionarTarjeta({
      ...congelar,
      clave_idempotencia: "bk-card-kid_santi-evt_descongelar_01",
      accion: "descongelar",
      motivo: "pedido_titular",
    });
    const confirmado = (await adapter.ejecutar(confirmarConCotizacion)) as ResultadoEjecucion;
    assert.equal(confirmado.resultado, "confirmado");
  } finally {
    db.close();
  }
});

test("MockBeloAdapter repite transferir (cotizar y confirmar) con la misma clave: un solo movimiento y resultado original tras reabrir SQLite", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const { dbPath, limpiar } = crearBaseTemporal();
  let currentClock = new Date("2026-11-28T15:00:00.000Z");
  const clock = () => currentClock;
  try {
    let db = openSqliteDatabase(dbPath);
    seedDemoDatabase(db, contracts);
    let adapter = new MockBeloAdapter({ db, contracts, clock });

    const cotizar = loadExample<SolicitudEjecucion>("ejecucion-solicitud-transferir.json");
    const cotizacion = (await adapter.ejecutar(cotizar)) as CotizacionEjecucion;
    currentClock = new Date("2026-11-28T15:00:10.000Z");
    assert.deepEqual(await adapter.ejecutar(cotizar), cotizacion);

    // Un cambio de monto con la misma clave es un conflicto de idempotencia.
    esRechazo(
      await adapter.ejecutar({
        ...cotizar,
        monto: { unidades_menores: 999999, exponente: 2, moneda: "ARS" },
      }),
      "operacion_invalida"
    );

    const confirmar = confirmarDesde(cotizar, cotizacion.referencia_proveedor);
    const primero = (await adapter.ejecutar(confirmar)) as ResultadoEjecucion;
    assert.equal(primero.resultado, "confirmado");
    currentClock = new Date("2026-11-28T15:00:20.000Z");
    assert.deepEqual(await adapter.ejecutar(confirmar), primero);
    assert.equal(contarConfirmaciones(db, cotizacion.referencia_proveedor), 1);

    // Interrupción: se cierra la base y se recrea el adaptador.
    db.close();
    db = openSqliteDatabase(dbPath);
    adapter = new MockBeloAdapter({ db, contracts, clock });
    try {
      assert.deepEqual(await adapter.ejecutar(confirmar), primero);
      assert.equal(contarConfirmaciones(db, cotizacion.referencia_proveedor), 1);

      const consulta = await adapter.consultarOperacion({
        schema_version: "1.1.0",
        tipo_mensaje: "consulta_referencia",
        operacion: "consultar_operacion",
        referencia_externa: cotizar.referencia_externa,
        referencia_proveedor: cotizacion.referencia_proveedor,
        billetera_id: cotizar.billetera_id,
        desde: "2026-11-28T14:00:00.000Z",
        plazo_ms: 5000,
      });
      assert.equal(consulta.hallazgo, "encontrada_confirmada");
      assert.deepEqual(consulta.monto, cotizar.monto);
    } finally {
      db.close();
    }
  } finally {
    limpiar();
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
