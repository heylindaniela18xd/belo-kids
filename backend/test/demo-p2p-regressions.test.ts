import assert from "node:assert/strict";
import { hashDemoOperatorPin } from "../src/demo/operator-pin.ts";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { ContractRegistry, canonicalJson, sha256Hex } from "../src/contracts/registry.ts";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { BeloRequestNotSentError } from "../src/belo/ports.ts";
import type { BeloMcpBridge, HolderTransferConfirmResult, HolderTransferPreviewQuote, HolderTransferReconcileResult } from "../src/belo/ports.ts";
import { RealBeloMcpBridge } from "../src/belo/mcp-real/real-bridge.ts";
import type { BeloToolCaller, BeloToolCallResult } from "../src/belo/mcp-real/tool-result.ts";
import type { CotizacionEjecucion, Monto, ResultadoEjecucion, SolicitudEjecucion } from "../src/contracts/types.ts";
import { DemoP2PAdapter } from "../src/orchestrator/demo-p2p-adapter.ts";
import { seedCopPaymentDemo } from "../src/demo/cop-seed.ts";
import { MockBeloAdapter } from "../src/belo/mock-adapter.ts";
import { createGuardedDemoP2PAdapter } from "../src/orchestrator/demo-p2p-runtime.ts";
import { ProposalOrchestrator } from "../src/orchestrator/proposal-orchestrator.ts";
import { buildServer } from "../src/server.ts";
import type { DemoBalanceCaller } from "../src/orchestrator/demo-balances.ts";

// Todo es simulado: cuentas ficticias, topes de prueba, SQLite temporal, sin red, OAuth ni configuración real.
const root = resolveRepoRootFromModuleDir(import.meta.dirname);
const contracts = new ContractRegistry(root);
const initial = new Date("2026-11-29T17:00:00.000Z");
const uuid = "11111111-1111-4111-8111-111111111111";
const refN = (n: number) => uuid.slice(0, -1) + String(n);
const cop = (n: number): Monto => ({ unidades_menores: n, exponente: 0, moneda: "COP" });
const never = () => new Promise<never>(() => {});
type Quote = HolderTransferPreviewQuote & { debits?: Monto[]; exchange_rate?: unknown };
type Outcome = HolderTransferConfirmResult["estado"];
type Lookup = HolderTransferReconcileResult["hallazgo"];

function request(id = "pago_demo_01", amount = 500): SolicitudEjecucion {
  return { schema_version: "1.1.0", tipo_mensaje: "solicitud_ejecucion", operacion: "transferir", fase: "cotizar", clave_idempotencia: `bk-exec-${id}`,
    referencia_externa: id, propuesta_id: id, billetera_id: "kid_santi", monto: cop(amount), contraparte: { contacto_id: "demo_shop", nombre: "Tienda de prueba" },
    intento: 1, plazo_ms: 5000, solicitada_en: initial.toISOString() };
}

function harness(file = ":memory:") {
  const db = openSqliteDatabase(file);
  const s = { now: new Date(initial), fee: 0, confirmFee: null as number | null, lookupFee: null as number | null, previews: 0, confirms: 0, lookups: 0, outcome: "confirmado" as Outcome,
    lookup: "encontrada_confirmada" as Lookup, hangPreview: false, hangConfirm: false, lastAmount: 500, shape: (q: Quote): Quote => q };
  const bridge: BeloMcpBridge = {
    consultarSaldoTitular: async () => ({ titular_id: "demo_origin", saldos: [], consultado_en: s.now.toISOString() }),
    cotizarTransferenciaTitular: async (input) => {
      s.previews++; s.lastAmount = input.monto.unidades_menores;
      if (s.hangPreview) return never();
      const quote: Quote = { referencia_proveedor: randomUUID(), belotag_destino: "demo_shop_tag", monto: input.monto, comision: cop(s.fee),
        debits: [cop(input.monto.unidades_menores + s.fee)], exchange_rate: null, expira_en: new Date(s.now.getTime() + 60000).toISOString(), recibido_en: s.now.toISOString() };
      return s.shape(quote);
    },
    confirmarTransferenciaTitular: async (ref) => {
      s.confirms++;
      if (s.hangConfirm) return never();
      await new Promise(r => setTimeout(r, 10));
      return { referencia_proveedor: ref, estado: s.outcome, comision: cop(s.confirmFee ?? s.fee), causa_pendiente: s.outcome === "pendiente_proveedor" ? "aprobacion_titular" : null,
        expira_en: null, motivo_rechazo: s.outcome === "rechazado" ? "aprobacion_proveedor_rechazada" : null, causa_incertidumbre: s.outcome === "incierto" ? "conexion_cortada" : null, recibido_en: s.now.toISOString() };
    },
    conciliarTransferenciaTitular: async (ref) => {
      s.lookups++;
      return { referencia_proveedor: ref, hallazgo: s.lookup, monto: cop(s.lastAmount), comision: cop(s.lookupFee ?? s.fee), expira_en: null, motivo_rechazo: null, consultado_en: s.now.toISOString() };
    },
  };
  const adapter = new DemoP2PAdapter({ db, contracts, bridge, origin: "demo_origin", shop: "demo_shop_tag", maxPayment: 1500, total: 1500, ready: () => true, clock: () => s.now });
  return { db, adapter, bridge, s, advance: (ms: number) => { s.now = new Date(s.now.getTime() + ms); } };
}
type Harness = ReturnType<typeof harness>;

const consulta = (confirm: SolicitudEjecucion) => ({ schema_version: "1.1.0" as const, tipo_mensaje: "consulta_referencia" as const, operacion: "consultar_operacion" as const,
  referencia_externa: confirm.propuesta_id, referencia_proveedor: confirm.referencia_proveedor, billetera_id: "kid_santi", desde: initial.toISOString(), plazo_ms: 5000 });

async function quoteAndAccept(h: Harness, r = request()) {
  const quote = await h.adapter.ejecutar(r) as CotizacionEjecucion;
  assert.equal(quote.tipo_mensaje, "cotizacion");
  h.adapter.registrarAprobacionCotizacion(r.propuesta_id, quote.referencia_proveedor, sha256Hex(canonicalJson(quote)), "usr_mama_demo");
  return { quote, confirm: { ...r, fase: "confirmar" as const, referencia_proveedor: quote.referencia_proveedor } };
}
/** Una cotización inválida debe fallar (o rechazarse) sin entregar cotización utilizable y sin tocar confirm. */
async function assertNotQuoted(run: () => Promise<unknown>) {
  const outcome = await run().then(value => value, error => error) as { tipo_mensaje?: string; resultado?: string };
  assert.ok(outcome instanceof Error || (outcome.tipo_mensaje === "resultado_ejecucion" && outcome.resultado === "rechazado"), `se esperaba rechazo, llegó ${JSON.stringify(outcome)}`);
}
async function withHarnesses(file: string, body: (open: () => Harness) => Promise<void>) {
  const opened: Harness[] = [];
  try { await body(() => { const h = harness(file); opened.push(h); return h; }); }
  finally { for (const h of opened) { try { h.db.close(); } catch { /* ya cerrada para simular el crash */ } } }
}
function tempDb() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "demo-p2p-reg-"));
  return { file: path.join(dir, "state.sqlite"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------- Cotización: el débito debe venir del proveedor, único, en COP y igual a monto + fee ----------

test("cotización válida: un único débito COP del proveedor igual a monto + fee, sin tipo de cambio", async () => {
  const h = harness();
  try {
    h.s.fee = 50;
    const quote = await h.adapter.ejecutar(request("pago_ok", 500)) as CotizacionEjecucion & { debits?: Monto[] };
    assert.equal(quote.tipo_mensaje, "cotizacion");
    assert.deepEqual(quote.debits, [cop(550)]);
    assert.equal(h.adapter.budget().reserved, 550);
    assert.equal(h.s.confirms, 0);
  } finally { h.db.close(); }
});

const BAD_QUOTES: Array<[string, number, (q: Quote) => Quote]> = [
  ["sin debits", 0, q => ({ ...q, debits: undefined })],
  ["debits vacíos", 0, q => ({ ...q, debits: [] })],
  ["débito en otra moneda", 0, q => ({ ...q, debits: [{ unidades_menores: 500, exponente: 2, moneda: "ARS" }] })],
  ["conversión con dos débitos", 0, q => ({ ...q, debits: [cop(300), { unidades_menores: 200, exponente: 2, moneda: "USD" }] })],
  ["débito distinto de monto + fee", 50, q => ({ ...q, debits: [cop(551)] })],
  ["débito menor que monto + fee", 50, q => ({ ...q, debits: [cop(500)] })],
  ["tipo de cambio informado", 0, q => ({ ...q, exchange_rate: "4000" })],
  ["fee desconocida", 0, q => ({ ...q, comision: null })],
  ["fee en otra moneda", 0, q => ({ ...q, comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" } })],
  ["fee negativa", 0, q => ({ ...q, comision: cop(-1), debits: [cop(499)] })],
  ["monto cotizado distinto", 0, q => ({ ...q, monto: cop(499), debits: [cop(499)] })],
  ["destino cotizado distinto", 0, q => ({ ...q, belotag_destino: "otro_destino" })],
  ["cotización ya vencida", 0, q => ({ ...q, expira_en: initial.toISOString() })],
];
for (const [name, fee, shape] of BAD_QUOTES) {
  test(`cotización rechazada antes de confirm: ${name}`, async () => {
    const h = harness();
    try {
      h.s.fee = fee; h.s.shape = shape;
      const r = request("pago_malo", 500);
      await assertNotQuoted(() => h.adapter.ejecutar(r));
      assert.equal(h.adapter.detail(r.propuesta_id)?.quote_hash ?? null, null);
      assert.equal(h.adapter.budget().committed, 0);
      assert.equal(h.adapter.budget().available, 1500, "una cotización inválida no puede dejar reserva");
      // Aunque alguien conozca la referencia, no hay aprobación ni confirm posible.
      assert.throws(() => h.adapter.registrarAprobacionCotizacion(r.propuesta_id, refN(1), sha256Hex("x"), "usr_mama_demo"));
      await assertNotQuoted(() => h.adapter.ejecutar({ ...r, fase: "confirmar", referencia_proveedor: refN(1) }));
      assert.equal(h.s.confirms, 0);
    } finally { h.db.close(); }
  });
}

test("débito que supera el tope por pago (monto + fee) se rechaza sin reservar ni confirmar", async () => {
  const h = harness();
  try {
    h.s.fee = 50;
    await assertNotQuoted(() => h.adapter.ejecutar(request("pago_tope", 1500)));
    assert.equal(h.adapter.budget().available, 1500);
    assert.equal(h.s.confirms, 0);
  } finally { h.db.close(); }
});

// Mismo caso con el puente real y un llamador simulado: los débitos salen de belo_preview_transfer.
class PreviewCaller implements BeloToolCaller {
  confirmReceipt: unknown = {fee:"0",feeCurrency:"COLt"};
  confirms = 0; calls: string[] = []; override: Record<string, unknown> = {}; amount = "500";
  async callTool(name: string, args: Record<string, unknown>): Promise<BeloToolCallResult> {
    this.calls.push(name);
    if (name === "belo_preview_transfer") {
      this.amount = String(args.quoteAmount);
      return { isError: false, text: JSON.stringify({ id: uuid, status: "pending", addressType: "BELOTAG", address: args.address, currency: "COLt", amount: this.amount, fee: "0",
        exchangeRate: null, expiresAt: new Date(initial.getTime() + 60000).toISOString(), debits: [{ currency: "COLt", amount: this.amount }], ...this.override }) };
    }
    if (name === "belo_confirm_transfer") { this.confirms++; return { isError: false, text: JSON.stringify({ id: uuid, status: "success", receipt: this.confirmReceipt, approval: null }) }; }
    throw new Error(`herramienta no esperada: ${name}`);
  }
}
const REAL_BAD_PREVIEWS: Array<[string, Record<string, unknown>]> = [
  ["sin debits", { debits: undefined }],
  ["débito en otra moneda", { debits: [{ currency: "ARGt", amount: "500" }] }],
  ["conversión (dos débitos)", { debits: [{ currency: "COLt", amount: "300" }, { currency: "ARGt", amount: "200" }] }],
  ["tipo de cambio no nulo", { exchangeRate: "0.00025" }],
  ["débito mayor que monto + fee", { debits: [{ currency: "COLt", amount: "501" }] }],
  ["fee desconocida", { fee: undefined }],
];
for (const [name, override] of REAL_BAD_PREVIEWS) {
  test(`puente real: preview no aceptable no llega a confirm (${name})`, async () => {
    const caller = new PreviewCaller(); caller.override = override;
    const h = harness();
    try {
      const adapter = new DemoP2PAdapter({ db: h.db, contracts, bridge: new RealBeloMcpBridge({ caller, now: () => initial.toISOString() }), origin: "demo_origin", shop: "demo_shop_tag",
        maxPayment: 1500, total: 1500, ready: () => true, clock: () => initial });
      const r = request("pago_real_malo", 500);
      await assertNotQuoted(() => adapter.ejecutar(r));
      assert.equal(adapter.budget().available, 1500);
      await assertNotQuoted(() => adapter.ejecutar({ ...r, fase: "confirmar", referencia_proveedor: uuid }));
      assert.equal(caller.confirms, 0);
      assert.ok(!caller.calls.includes("belo_confirm_transfer"));
    } finally { h.db.close(); }
  });
}

// ---------- Misma clave con otro destino/monto/propuesta no ejecuta ----------

test("misma clave con monto, destino, billetera o propuesta distintos no cotiza ni confirma", async () => {
  const h = harness();
  try {
    const { confirm } = await quoteAndAccept(h, request("pago_clave", 500));
    const previews = h.s.previews;
    const variants: Array<[string, (r: SolicitudEjecucion) => SolicitudEjecucion]> = [
      ["monto", r => ({ ...r, monto: cop(1000) })],
      ["nombre de contraparte", r => ({ ...r, contraparte: { contacto_id: "demo_shop", nombre: "Otra tienda" } })],
      ["contacto destino", r => ({ ...r, contraparte: { contacto_id: "otro_contacto", nombre: "Tienda de prueba" } })],
      ["propuesta", r => ({ ...r, propuesta_id: "pago_otro", referencia_externa: "pago_otro" })],
    ];
    for (const [label, change] of variants) {
      const { referencia_proveedor: _omit, ...base } = confirm;
      const cotizar = await h.adapter.ejecutar(change({ ...base, fase: "cotizar" })).then(v => v, e => e);
      assert.ok(cotizar instanceof Error || (cotizar as ResultadoEjecucion).resultado === "rechazado", `cotizar con ${label} cambiado`);
      const confirmar = await h.adapter.ejecutar(change(confirm)).then(v => v, e => e);
      assert.ok(confirmar instanceof Error || (confirmar as ResultadoEjecucion).resultado === "rechazado", `confirmar con ${label} cambiado`);
    }
    assert.equal(h.s.confirms, 0);
    assert.equal(h.s.previews, previews);
    assert.equal(h.adapter.budget().committed, 0);
    // La solicitud original sigue intacta y confirma exactamente una vez.
    const ok = await h.adapter.ejecutar(confirm) as ResultadoEjecucion;
    assert.equal(ok.resultado, "confirmado");
    assert.equal(h.s.confirms, 1);
  } finally { h.db.close(); }
});

test("aprobación de una cotización que no es la guardada no habilita el confirm", async () => {
  const h = harness();
  try {
    const r = request("pago_hash", 500);
    const quote = await h.adapter.ejecutar(r) as CotizacionEjecucion;
    assert.throws(() => h.adapter.registrarAprobacionCotizacion(r.propuesta_id, quote.referencia_proveedor, sha256Hex(canonicalJson({ ...quote, monto: cop(1) })), "usr_mama_demo"));
    assert.throws(() => h.adapter.registrarAprobacionCotizacion(r.propuesta_id, refN(9), sha256Hex(canonicalJson(quote)), "usr_mama_demo"));
    await assertNotQuoted(() => h.adapter.ejecutar({ ...r, fase: "confirmar", referencia_proveedor: quote.referencia_proveedor }));
    assert.equal(h.s.confirms, 0);
  } finally { h.db.close(); }
});

// ---------- Fee real distinta bloquea la revisión ----------

test("fee del confirm distinta de la cotizada no se reporta como confirmado limpio", async () => {
  const h = harness();
  try {
    const { confirm } = await quoteAndAccept(h, request("pago_fee", 500));
    h.s.confirmFee = 50; // la cotización decía 0
    const result = await h.adapter.ejecutar(confirm) as ResultadoEjecucion;
    assert.notEqual(result.resultado, "confirmado");
    assert.equal(h.adapter.budget().committed >= 500, true);
    await h.adapter.ejecutar(confirm);
    assert.equal(h.s.confirms, 1, "nunca se reenvía");
  } finally { h.db.close(); }
});

test("conciliación con fee distinta de la cotizada no confirma la operación", async () => {
  const h = harness();
  try {
    const { confirm } = await quoteAndAccept(h, request("pago_fee_lookup", 500));
    await h.adapter.ejecutar(confirm);
    h.s.lookupFee = 50;
    const found = await h.adapter.consultarOperacion(consulta(confirm));
    assert.notEqual(found.hallazgo, "encontrada_confirmada");
    assert.equal(h.s.confirms, 1);
  } finally { h.db.close(); }
});

// ---------- Crash, reinicio y presupuesto conservador ----------

test("crash con confirm en vuelo y sin respuesta: tras reiniciar no reenvía y se puede conciliar", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const first = open();
      const { confirm } = await quoteAndAccept(first, request("pago_crash", 500));
      first.s.hangConfirm = true;
      const inFlight = first.adapter.ejecutar(confirm); inFlight.catch(() => undefined);
      await new Promise(r => setTimeout(r, 20));
      assert.equal(first.s.confirms, 1);
      first.db.close(); // el proceso muere sin respuesta del proveedor

      const second = open();
      assert.equal(second.adapter.confirmacionRealEnviada("pago_crash"), true);
      assert.equal(second.adapter.budget().committed, 500);
      const again = await second.adapter.ejecutar(confirm) as ResultadoEjecucion;
      assert.equal(again.resultado, "incierto");
      assert.equal(second.s.confirms, 0, "una fila comprometida sin respuesta nunca reenvía");
      // La fila comprometida no queda atascada: se resuelve consultando al proveedor, sin confirm.
      const found = await second.adapter.consultarOperacion(consulta(confirm));
      assert.equal(found.hallazgo, "encontrada_confirmada");
      assert.equal(second.s.lookups, 1);
      await second.adapter.ejecutar(confirm);
      assert.equal(second.s.confirms, 0);
    });
  } finally { cleanup(); }
});

test("crash con fila comprometida y proveedor sin rastro (not_found): consulta fallida y jamás reenvía", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const first = open();
      const { confirm } = await quoteAndAccept(first, request("pago_crash_nf", 700));
      first.s.hangConfirm = true;
      first.adapter.ejecutar(confirm).catch(() => undefined);
      await new Promise(r => setTimeout(r, 20));
      first.db.close();
      const second = open(); second.s.lookup = "no_encontrada";
      assert.equal((await second.adapter.consultarOperacion(consulta(confirm))).hallazgo, "consulta_fallida");
      second.advance(7 * 86400000);
      await second.adapter.ejecutar(confirm);
      assert.equal(second.s.confirms, 0);
      assert.equal(second.adapter.budget().available, 800, "el presupuesto comprometido no se libera por not_found ni por tiempo");
    });
  } finally { cleanup(); }
});

test("rechazo definitivo del proveedor libera el presupuesto comprometido, también tras reiniciar", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const first = open(); first.s.outcome = "rechazado";
      const { confirm } = await quoteAndAccept(first, request("pago_rechazado", 1000));
      const result = await first.adapter.ejecutar(confirm) as ResultadoEjecucion;
      assert.equal(result.resultado, "rechazado");
      assert.equal(first.adapter.budget().committed, 0);
      assert.equal(first.adapter.detail("pago_rechazado")?.committed, false);
      first.db.close();

      const second = open();
      assert.deepEqual(second.adapter.budget(), { total: 1500, committed: 0, reserved: 0, available: 1500, currency: "COP" });

      // También si inicialmente quedó incierto y luego conciliación confirma rechazo definitivo:
      second.s.outcome = "incierto";
      const { confirm: confirm2 } = await quoteAndAccept(second, request("pago_incierto_luego_rechazado", 1000));
      const res2 = await second.adapter.ejecutar(confirm2) as ResultadoEjecucion;
      assert.equal(res2.resultado, "incierto");
      assert.equal(second.adapter.budget().committed, 1000);
      second.s.lookup = "encontrada_rechazada"; second.s.lastAmount = 1000;
      const lookup = await second.adapter.consultarOperacion(consulta(confirm2));
      assert.equal(lookup.hallazgo, "encontrada_rechazada");
      assert.equal(second.adapter.budget().committed, 0);
      assert.equal(second.adapter.budget().available, 1500);
    });
  } finally { cleanup(); }
});

test("recotizar con la misma clave tras vencimiento lanza BeloRequestNotSentError en lugar de limite_proveedor", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const h = open();
      await h.adapter.ejecutar(request("pago_vencido_recotizar", 500));
      h.advance(120_000);
      h.adapter.budget();
      await assert.rejects(
        () => h.adapter.ejecutar(request("pago_vencido_recotizar", 500)),
        (err: unknown) => err instanceof BeloRequestNotSentError,
      );
    });
  } finally { cleanup(); }
});

test("falta de consentimiento en runtime lanza BeloRequestNotSentError y no marca incierto ni consume presupuesto", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const h = open();
      const { quote, confirm } = await quoteAndAccept(h, request("pago_sin_consentimiento_carrera", 700));
      // Simular limpieza de aprobación entre el chequeo del adapter y el bridge del runtime:
      const origPrepare = h.db.prepare.bind(h.db);
      let cleared = false;
      const wrappedDb = new Proxy(h.db, {
        get(target, prop) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (!cleared && sql.includes("WHERE referencia=? AND aceptada_hash IS NOT NULL")) {
                cleared = true;
                origPrepare("UPDATE demo_p2p_pagos SET aceptada_hash=NULL WHERE referencia=?").run(quote.referencia_proveedor);
              }
              return origPrepare(sql);
            };
          }
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
      const raceGuarded = createGuardedDemoP2PAdapter({
        db: wrappedDb, contracts, bridge: h.bridge,
        origin: "demo_origin", shop: "demo_shop_tag", maxPayment: 1500, total: 1500, ready: () => true, clock: () => h.s.now,
      });
      await assert.rejects(() => raceGuarded.ejecutar(confirm), (err: unknown) => err instanceof BeloRequestNotSentError);
      assert.equal(raceGuarded.budget().committed, 0);
      assert.equal(h.s.confirms, 0);
    });
  } finally { cleanup(); }
});

test("crash durante la cotización: la reserva huérfana expira y libera presupuesto", async () => {
  const { file, cleanup } = tempDb();
  try {
    await withHarnesses(file, async open => {
      const first = open(); first.s.hangPreview = true;
      first.adapter.ejecutar(request("pago_huerfano", 1500)).catch(() => undefined);
      await new Promise(r => setTimeout(r, 20));
      assert.equal(first.adapter.budget().reserved, 1500);
      first.db.close();

      const second = open();
      second.advance(86400000);
      assert.equal(second.adapter.budget().available, 1500, "una cotización que nunca llegó al proveedor no puede retener presupuesto para siempre");
      assert.equal(second.adapter.budget().committed, 0);
      assert.equal(second.s.confirms, 0);
    });
  } finally { cleanup(); }
});

test("cotización aceptada pero nunca confirmada vence y libera; luego no se puede confirmar", async () => {
  const h = harness();
  try {
    const { confirm } = await quoteAndAccept(h, request("pago_vence", 1500));
    assert.equal(h.adapter.budget().available, 0);
    h.advance(61000);
    assert.equal(h.adapter.budget().available, 1500);
    await assertNotQuoted(() => h.adapter.ejecutar(confirm));
    assert.equal(h.s.confirms, 0);
    assert.equal(h.adapter.confirmacionRealEnviada("pago_vence"), false);
  } finally { h.db.close(); }
});

// ---------- Integración con el servidor: actor titular, política, congelación y rutas bloqueadas ----------

class DemoCaller implements DemoBalanceCaller {
  confirms = 0; previews = 0; amount = "500"; failBalances = false; omitFee = false; quoteLifetime = 60000;
  async connect() { return { estado: "conectado" as const }; }
  async finishAuthorization() {}
  async close() {}
  async callTool(name: string, args: Record<string, unknown>) {
    if (name === "belo_get_balances" && this.failBalances) throw Error("temporary network failure");
    if (name === "belo_get_balances") return { isError: false, text: JSON.stringify({ data: [{ currencyCode: "COLt", available: "5000", decimals: 0 }] }) };
    if (name === "belo_preview_transfer") {
      this.previews++; this.amount = String(args.quoteAmount);
      return { isError: false, text: JSON.stringify({ id: uuid, status: "pending", addressType: "BELOTAG", address: args.address, currency: "COLt", amount: this.amount, fee: "0", exchangeRate: null,
        debits: [{ currency: "COLt", amount: this.amount }], expiresAt: new Date(Math.max(Date.now(), initial.getTime()) + this.quoteLifetime).toISOString() }) };
    }
    if (name === "belo_confirm_transfer") { this.confirms++; return { isError: false, text: JSON.stringify({ id: uuid, status: "success", receipt: this.omitFee ? undefined : {fee:"0",feeCurrency:"COLt"}, approval: null }) }; }
    if (name === "belo_get_transaction") return { isError: false, text: JSON.stringify({ id: uuid, type: "transfer", status: "success", amount: this.amount, currency: "COLt", receipt: this.omitFee ? undefined : { fee: "0", feeCurrency: "COLt" } }) };
    throw new Error("Herramienta inesperada");
  }
}

/** Niño pide, titular aprueba la regla y queda una cotización exacta esperando la aprobación del titular. */
async function startQuotedPayment(approvalTtlSeconds = 120) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "demo-p2p-reg-int-"));
  const callers = { origen: new DemoCaller(), tienda: new DemoCaller() };
  if(approvalTtlSeconds === 60)callers.origen.quoteLifetime=180000;
  let now = new Date(initial);
  const runtime = buildServer({ approvalTtlSeconds, rawEnv: { APP_ENV: "local", HOST: "127.0.0.1", PORT: "34198", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true", BELO_DEMO_BALANCES_ENABLED: "true",
    DEMO_RESET_ENABLED: "true", BELO_DEMO_EXECUTION_ENABLED: "true", BELO_DEMO_OPERATOR_PIN_HASH: hashDemoOperatorPin("123456"), BELO_DEMO_ORIGIN_BELOTAG: "demo_origin", BELO_DEMO_SHOP_BELOTAG: "demo_shop_tag", BELO_DEMO_ORIGIN_TOKEN_PATH: path.join(dir, "origin.json"),
    BELO_DEMO_SHOP_TOKEN_PATH: path.join(dir, "shop.json"), BELO_DEMO_MAX_PAYMENT_COP: "1500", BELO_DEMO_TOTAL_COP: "1500" }, sqlitePathOverride: ":memory:", clock: () => new Date(now), demoBalanceCallers: callers });
  const titular = { "x-actor-id": "usr_mama_demo", "x-belo-demo": "1" };
  seedCopPaymentDemo(runtime.db, runtime.contracts, 1500, initial.toISOString());
  runtime.db.prepare("INSERT INTO config_familia(familia_id,ttl_aprobacion_segundos) VALUES(?,?)").run("fam_demo_01",approvalTtlSeconds);
  for (const account of ["origen", "tienda"]) assert.equal((await runtime.app.inject({ method: "POST", url: `/api/v1/demo/belo/cuentas/${account}/conectar`, headers: titular })).statusCode, 200);
  await runtime.app.inject({url:"/api/v1/demo/belo/estado",headers:titular});
  assert.equal((await runtime.app.inject({ method: "POST", url: "/api/v1/demo/belo/confirmar-cuentas", headers: titular, payload: { origin: "demo_origin", shop: "demo_shop_tag", identity_ack: true } })).statusCode, 200);
  const child = runtime.families.resolveActorSession("kid_santi"), adult = runtime.families.resolveActorSession("usr_mama_demo");
  let view = await runtime.orchestrator.procesarSolicitud(child, { billetera_id: "kid_santi", idempotency_key: "demo_p2p_regresion_01", tipo: "transferencia_p2p", monto: cop(500), categoria: "otros",
    contraparte: { contacto_id: "demo_shop", nombre: "Tienda de prueba" } });
  assert.equal(view.estado, "pendiente_aprobacion");
  view = await runtime.orchestrator.decidirAprobacion(adult, { aprobacion_id: view.aprobacion!.aprobacion_id, resultado: "aprobar", hash_propuesta: view.hash_propuesta, idempotency_key: "demo_aprobacion_regresion_01" });
  assert.equal(view.estado, "ejecutando");
  assert.equal(callers.origen.confirms, 0);
  const proposal = view.propuesta.propuesta_id;
  return { runtime, callers, titular, adult, proposal, view,
    url: `/api/v1/demo/belo/propuestas/${proposal}/confirmar`,
    payload: { pin: "123456", reference: view.cotizacion!.referencia_proveedor, hash: sha256Hex(canonicalJson(view.cotizacion)) },
    setNow: (value: Date) => { now = value; },
    final: () => runtime.orchestrator.obtenerVistaPropuesta(adult, proposal),
    cleanup: async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("solo el titular confirma la cotización real: hijo y cotutor reciben 403 y no se envía nada", async () => {
  const d = await startQuotedPayment();
  try {
    for (const actor of ["kid_santi", "usr_cotutor_demo"]) {
      const reply = await d.runtime.app.inject({ method: "POST", url: d.url, headers: { "x-actor-id": actor, "x-belo-demo": "1" }, payload: d.payload });
      assert.equal(reply.statusCode, 403, `actor ${actor}`);
    }
    assert.equal(d.callers.origen.confirms, 0);
    assert.equal(d.final().estado, "ejecutando");
    assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as { n: number }).n, 0, "ningún rechazo deja una aprobación registrada");
    // El titular sigue pudiendo confirmar esa misma cotización, una sola vez.
    const ok = await d.runtime.app.inject({ method: "POST", url: d.url, headers: d.titular, payload: d.payload });
    assert.equal(ok.statusCode, 200);
    assert.equal(d.callers.origen.confirms, 1);
  } finally { await d.cleanup(); }
});

test("congelar la billetera después de la cotización impide que se envíe el confirm", async () => {
  const d = await startQuotedPayment();
  try {
    const frozen = await d.runtime.app.inject({ method: "POST", url: "/api/v1/billeteras/kid_santi/congelar", headers: d.titular, payload: {} });
    assert.equal(frozen.statusCode, 200);
    await d.runtime.app.inject({ method: "POST", url: d.url, headers: d.titular, payload: d.payload });
    assert.equal(d.callers.origen.confirms, 0);
    assert.notEqual(d.final().estado, "ejecutada");
  } finally { await d.cleanup(); }
});

test("cambiar la política entre la cotización y la aceptación impide el confirm", async () => {
  const d = await startQuotedPayment();
  try {
    const policy = d.runtime.families.obtenerPoliticaVigente(d.adult, "kid_santi");
    const reglas = policy.reglas.map(rule => rule.regla_id === "demo_tope_semana" ? { ...rule, max: cop(400) } : rule);
    const changed = await d.runtime.app.inject({ method: "PUT", url: "/api/v1/billeteras/kid_santi/politica", headers: d.titular, payload: { reglas } });
    assert.equal(changed.statusCode, 200);
    const reply = await d.runtime.app.inject({ method: "POST", url: d.url, headers: d.titular, payload: d.payload });
    assert.notEqual(reply.statusCode, 200);
    assert.equal(d.callers.origen.confirms, 0);
    assert.notEqual(d.final().estado, "ejecutada");
  } finally { await d.cleanup(); }
});

test("cotización real vencida sin confirm no se envía y devuelve la reserva del ledger", async () => {
  const d = await startQuotedPayment();
  try {
    assert.equal(d.final().saldo.reservado, 500);
    d.setNow(new Date(Math.max(Date.now(), initial.getTime()) + 3600000));
    await d.runtime.app.inject({ method: "POST", url: d.url, headers: d.titular, payload: d.payload });
    assert.equal(d.callers.origen.confirms, 0);
    const view = d.final();
    assert.notEqual(view.estado, "ejecutada");
    assert.equal(view.saldo.reservado, 0, "la reserva del ledger de una cotización nunca enviada no puede quedar retenida");
    assert.equal(view.saldo.disponible, 1500);
  } finally { await d.cleanup(); }
});

test("en modo real no existen reinicio, mesada ni resolución manual de pagos", async () => {
  const d = await startQuotedPayment();
  try {
    const before = d.runtime.db.prepare("SELECT total,disponible,reservado FROM billeteras WHERE billetera_id='kid_santi'").get();
    for (const prefix of ["/api/v1", "/v1"]) {
      for (const resolucion of ["confirmar", "liberar"]) {
        const manual = await d.runtime.app.inject({ method: "POST", url: `${prefix}/propuestas/${d.proposal}/revision-manual`, headers: d.titular, payload: { resolucion } });
        assert.equal(manual.statusCode, 403, `${prefix} revision-manual ${resolucion}`);
      }
      const allowance = await d.runtime.app.inject({ method: "POST", url: `${prefix}/billeteras/kid_santi/mesadas`, headers: d.titular, payload: {} });
      assert.equal(allowance.statusCode, 403, `${prefix} mesadas`);
    }
    const reset = await d.runtime.app.inject({ method: "POST", url: "/api/v1/demo/reset", headers: d.titular, payload: {} });
    assert.equal(reset.statusCode, 403);
    assert.deepEqual(d.runtime.db.prepare("SELECT total,disponible,reservado FROM billeteras WHERE billetera_id='kid_santi'").get(), before);
    assert.equal(d.final().estado, "ejecutando");
    assert.equal(d.callers.origen.confirms, 0);
  } finally { await d.cleanup(); }
});


test("aprobación vencida con cotización vigente: no envía ni retiene reservas", async () => {
  const d = await startQuotedPayment(60);
  try {
    d.setNow(new Date(initial.getTime() + 61000));
    const reply = await d.runtime.app.inject({method: "POST", url:d.url, headers:d.titular, payload:d.payload});
    assert.equal(reply.statusCode,200);
    assert.equal(d.callers.origen.confirms,0);
    assert.equal(d.final().estado,"fallida");
    assert.equal(d.final().saldo.reservado,0);
    assert.equal(d.final().saldo.disponible,1500);
    assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as {n:number}).n,0);
    await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
    assert.equal(d.callers.origen.confirms,0);
  } finally {await d.cleanup();}
});

test("barrido libera aprobación vencida sin esperar otro clic del titular", async () => {
  const d=await startQuotedPayment(60);
  try {
    d.setNow(new Date(initial.getTime()+61000));
    d.runtime.orchestrator.vencerCotizacionesReales(d.adult,"kid_santi");
    assert.equal(d.final().estado,"fallida");
    assert.equal(d.final().saldo.reservado,0);
    assert.equal(d.callers.origen.confirms,0);
  } finally {await d.cleanup();}
});

test("elegir rol Padre no autoriza pagos sin PIN privado", async () => {
  const d=await startQuotedPayment();
  try {
    for(const pin of [undefined,"000000"]){
      const reply=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:{...d.payload,pin}});
      assert.equal(reply.statusCode,403);
    }
    assert.equal(d.callers.origen.confirms,0);
    assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as {n:number}).n,0);
    assert.equal((await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload})).statusCode,200);
    assert.equal(d.callers.origen.confirms,1);
  } finally {await d.cleanup();}
});


for(const [label,receipt] of [["sin recibo",undefined],["comisión distinta",{fee:"50",feeCurrency:"COLt"}]] as const){
  test(`puente real: éxito ${label} no prueba un débito aprobado`,async()=>{
    const caller=new PreviewCaller();caller.confirmReceipt=receipt;
    const h=harness();
    try{
      const adapter=new DemoP2PAdapter({db:h.db,contracts,bridge:new RealBeloMcpBridge({caller,now:()=>initial.toISOString()}),origin:"demo_origin",shop:"demo_shop_tag",maxPayment:1500,total:1500,ready:()=>true,clock:()=>initial});
      const r=request("pago_recibo_invalido",500);
      const quote=await adapter.ejecutar(r) as CotizacionEjecucion;
      adapter.registrarAprobacionCotizacion(r.propuesta_id,quote.referencia_proveedor,sha256Hex(canonicalJson(quote)),"usr_mama_demo");
      const confirm={...r,fase:"confirmar" as const,referencia_proveedor:quote.referencia_proveedor};
      assert.equal((await adapter.ejecutar(confirm) as ResultadoEjecucion).resultado,"incierto");
      await adapter.ejecutar(confirm);
      assert.equal(caller.confirms,1);
      assert.ok(adapter.budget().committed>=500);
    }finally{h.db.close();}
  });
}

test("cambiar solo la voz conserva el pago aprobado y su historial de política",async()=>{
  const d=await startQuotedPayment();
  try{
    const old=d.runtime.families.obtenerPoliticaVigente(d.adult,"kid_santi");
    for(const voice of [true,false]){
      const reply=await d.runtime.app.inject({method:"PUT",url:"/api/v1/billeteras/kid_santi/politica",headers:d.titular,payload:{voz_pombo_habilitada:voice}});
      assert.equal(reply.statusCode,200);
    }
    assert.equal(d.runtime.families.obtenerPoliticaVigente(d.adult,"kid_santi").version,old.version+2);
    assert.equal((await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload})).statusCode,200);
    assert.equal(d.callers.origen.confirms,1);assert.equal(d.final().estado,"ejecutada");
  }finally{await d.cleanup();}
});

test("voz no oculta un cambio financiero aunque luego se revierta",async()=>{
  const d=await startQuotedPayment();
  try{
    const old=d.runtime.families.obtenerPoliticaVigente(d.adult,"kid_santi");
    const changed=old.reglas.map(rule=>rule.regla_id==="demo_tope_semana"?{...rule,max:cop(400)}:rule);
    for(const reglas of [changed,old.reglas])assert.equal((await d.runtime.app.inject({method:"PUT",url:"/api/v1/billeteras/kid_santi/politica",headers:d.titular,payload:{reglas,voz_pombo_habilitada:true}})).statusCode,200);
    assert.equal((await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload})).statusCode,409);
    assert.equal(d.callers.origen.confirms,0);
  }finally{await d.cleanup();}
});

for(const expiry of [false,true])test(`no reutiliza cotización ${expiry?"vencida sin barrer":"cancelada"}`,async()=>{
  const h=harness();
  try{
    const r=request("pago_no_reutilizable",500);
    const quote=await h.adapter.ejecutar(r) as CotizacionEjecucion;
    if(expiry)h.s.now=new Date(initial.getTime()+61000);else h.adapter.cancelarCotizacionNoEnviada(r.propuesta_id);
    await assertNotQuoted(()=>h.adapter.ejecutar(r));
    assert.equal(h.s.previews,1);
    await assertNotQuoted(()=>h.adapter.ejecutar({...r,fase:"confirmar",referencia_proveedor:quote.referencia_proveedor}));
    assert.equal(h.s.confirms,0);
  }finally{h.db.close();}
});

test("puente real normaliza exchangeRate omitido sin permitir conversión",async()=>{
  const caller=new PreviewCaller();caller.override={exchangeRate:undefined};
  const quote=await new RealBeloMcpBridge({caller,now:()=>initial.toISOString()}).cotizarTransferenciaTitular({titular_id:"demo_origin",belotag_destino:"demo_shop_tag",monto:cop(500),solicitada_en:initial.toISOString()});
  assert.equal(quote.exchange_rate,null);assert.deepEqual(quote.debits,[cop(500)]);
});

test("éxito conciliado sin fee usa la cotizada sin reenviar ni cambiar presupuesto",async()=>{
  const h=harness();
  try{
    const r=request("pago_sin_fee",500);
    const {confirm}=await quoteAndAccept(h,r);
    h.bridge.confirmarTransferenciaTitular=async ref=>({referencia_proveedor:ref,estado:"confirmado",comision:null,causa_pendiente:null,expira_en:null,motivo_rechazo:null,causa_incertidumbre:null,recibido_en:initial.toISOString()});
    h.bridge.conciliarTransferenciaTitular=async ref=>({referencia_proveedor:ref,hallazgo:"encontrada_confirmada",monto:cop(500),comision:null,expira_en:null,motivo_rechazo:null,consultado_en:initial.toISOString()});
    assert.equal((await h.adapter.ejecutar(confirm) as ResultadoEjecucion).resultado,"incierto");
    const found=await h.adapter.consultarOperacion(consulta(confirm));
    assert.equal(found.hallazgo,"encontrada_confirmada");assert.deepEqual(found.comision,cop(0));
    assert.equal(h.adapter.budget().committed,500);
    assert.equal(h.adapter.budget().available,1000);
  }finally{h.db.close();}
});


test("servidor concilia éxito sin fee, debita una vez y libera reserva",async()=>{
  const d=await startQuotedPayment();
  try{
    d.callers.origen.omitFee=true;
    await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
    assert.equal(d.final().estado,"incierta");assert.equal(d.final().saldo.reservado,500);
    for(let i=0;i<2;i++)await d.runtime.orchestrator.conciliarPropuesta(d.adult,{propuesta_id:d.proposal});
    assert.equal(d.final().estado,"ejecutada");assert.equal(d.final().saldo.reservado,0);assert.equal(d.final().saldo.disponible,1000);
    assert.equal(d.callers.origen.confirms,1);
  }finally{await d.cleanup();}
});

test("límite incluye comisión: explica la falta y no confirma",async()=>{
  const h=harness();
  try{
    h.s.fee=1;const r=request("pago_limite_mensaje",1500);
    await assert.rejects(h.adapter.ejecutar(r),/importe más la comisión/);
    assert.match(h.adapter.detail(r.propuesta_id)!.failure!,/importe menor/);
    assert.equal(h.s.confirms,0);assert.equal(h.adapter.budget().available,1500);
  }finally{h.db.close();}
});


test("cotización caduca antes que aprobación: libera sin registrar consentimiento ni dar 500",async()=>{
  const d=await startQuotedPayment(86400);
  try{
    const expired=new Date(Date.parse(d.view.cotizacion!.expira_en)+1);
    assert.ok(Date.parse(d.view.aprobacion!.expira_en)>expired.getTime());
    d.setNow(expired);
    const response=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
    assert.equal(response.statusCode,200);assert.equal(d.callers.origen.confirms,0);
    assert.equal(d.final().estado,"fallida");assert.equal(d.final().saldo.reservado,0);
    assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as {n:number}).n,0);
  }finally{await d.cleanup();}
});


test("confirm sin cuentas listas:409 no enviado, sin consentimiento ni lock incierto",async()=>{
 const d=await startQuotedPayment();
 try{
  await d.runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/cuentas/origen/conectar",headers:d.titular});
  const reply=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
  assert.equal(reply.statusCode,409);assert.match(reply.json().error.mensaje,/No se envió/);
  assert.equal(reply.json().error.detalle.confirmacion_enviada,false);assert.equal(d.callers.origen.confirms,0);
  assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as {n:number}).n,0);
  await d.runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/confirmar-cuentas",headers:d.titular,payload:{origin:"demo_origin",shop:"demo_shop_tag",identity_ack:true}});
  assert.equal((await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload})).statusCode,200);
  assert.equal(d.callers.origen.confirms,1);
 }finally{await d.cleanup();}
});

test("rechazo al aceptar cotización cancelada devuelve409 antes de enviar",async()=>{
 const d=await startQuotedPayment();
 try{
  d.runtime.db.prepare("UPDATE demo_p2p_pagos SET estado='cancelada' WHERE propuesta=?").run(d.proposal);
  const reply=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
  assert.equal(reply.statusCode,409);assert.match(reply.json().error.mensaje,/No se envió/);
  assert.equal(d.callers.origen.confirms,0);
  assert.equal((d.runtime.db.prepare("SELECT COUNT(*) AS n FROM demo_p2p_pagos WHERE aceptada_hash IS NOT NULL").get() as {n:number}).n,0);
 }finally{await d.cleanup();}
});

for(const offset of ["2026-11-29T12:01:00-05:00","2026-11-29T20:01:00+03:00"]){
 test(`presupuesto compara tiempo real con offset ${offset}`,async()=>{
  const h=harness();
  try{
   h.s.shape=q=>({...q,expira_en:offset});
   const r=request("pago_offset",500),q=await h.adapter.ejecutar(r) as CotizacionEjecucion;
   assert.equal(q.expira_en,"2026-11-29T17:01:00.000Z");
   // Simula una fila anterior a la normalización.
   h.db.prepare("UPDATE demo_p2p_pagos SET expira=?").run(offset);
   assert.equal(h.adapter.budget().reserved,500);
   h.advance(61000);assert.equal(h.adapter.budget().reserved,0);
  }finally{h.db.close();}
 });
}
for(const rate of [1,"1","1.000"]){
 test(`COP sin conversión acepta tasa unidad ${rate} con débito exacto`,async()=>{
  const h=harness();
  try{h.s.shape=q=>({...q,exchange_rate:rate});assert.equal((await h.adapter.ejecutar(request("pago_unidad",500))).tipo_mensaje,"cotizacion");}
  finally{h.db.close();}
 });
}

for(const other of [0,400])test(`preview lento conserva principal reservado al validar comisión (otra reserva ${other})`,async()=>{
 const h=harness();
 try{
  h.s.shape=q=>({...q,expira_en:new Date(h.s.now.getTime()+600000).toISOString()});
  if(other)await h.adapter.ejecutar(request("pago_reserva_previa",other));
  h.s.fee=200;h.s.shape=q=>{h.advance(121000);return {...q,expira_en:new Date(h.s.now.getTime()+60000).toISOString()};};
  const attempt=h.adapter.ejecutar(request("pago_lento",1000));
  if(other)await assert.rejects(attempt,/comisión/);else assert.equal((await attempt).tipo_mensaje,"cotizacion");
  const b=h.adapter.budget();assert.ok(b.reserved+b.committed<=b.total);assert.equal(b.reserved,other?400:1200);
 }finally{h.db.close();}
});

for(const debits of [[{currency:"USDT",amount:"0.001"}],[{currency:"COLt",amount:"bad"}],[{currency:"BTC"}]] as const){
 test(`bridge compartido tolera débitos no soportados sin habilitarlos en demo: ${JSON.stringify(debits)}`,async()=>{
  const caller=new PreviewCaller();caller.override={debits};
  const bridge=new RealBeloMcpBridge({caller,now:()=>initial.toISOString()});
  const quote=await bridge.cotizarTransferenciaTitular({titular_id:"demo_origin",belotag_destino:"demo_shop_tag",monto:cop(500),solicitada_en:initial.toISOString()});
  assert.equal(quote.debits,undefined);assert.deepEqual(quote.monto,cop(500));
  const h=harness();
  try{
   const adapter=new DemoP2PAdapter({db:h.db,contracts,bridge,origin:"demo_origin",shop:"demo_shop_tag",maxPayment:1500,total:1500,ready:()=>true,clock:()=>initial});
   await assertNotQuoted(()=>adapter.ejecutar(request("pago_debito_no_soportado",500)));assert.equal(caller.confirms,0);
  }finally{h.db.close();}
 });
}

test("no enviado tiene contrapartida de auditoría y no retiene consentimiento",async()=>{
 const d=await startQuotedPayment();
 try{
  await d.runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/cuentas/origen/conectar",headers:d.titular});
  const reply=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});assert.equal(reply.statusCode,409);
  const events=d.runtime.db.prepare("SELECT payload_json FROM eventos_auditoria WHERE propuesta_id=? ORDER BY secuencia").all(d.proposal) as Array<{payload_json:string}>;
  const entries=events.map(e=>JSON.parse(e.payload_json));
  assert.ok(entries.some(e=>e.accion==="ejecucion_rechazada"&&e.payload.confirmacion_enviada===false));
  assert.equal(d.callers.origen.confirms,0);assert.ok(d.runtime.audit.verifyFamilyAuditChain("fam_demo_01").valid);
  assert.equal(d.runtime.db.prepare("SELECT name FROM sqlite_master WHERE name='demo_quote_approvals'").get(),undefined);
 }finally{await d.cleanup();}
});


test("fallo temporal de saldo conserva cuentas y confirmación; una lectura buena recupera ready",async()=>{
 const d=await startQuotedPayment();const realNow=Date.now;
 try{
  Date.now=()=>realNow()+20000;d.callers.origen.failBalances=true;
  let response=(await d.runtime.app.inject({url:"/api/v1/demo/belo/estado",headers:d.titular})).json();
  assert.equal(response.ready,false);assert.equal(response.account_binding_confirmed,true);
  assert.equal(response.accounts[0].connected,true);assert.deepEqual(response.accounts[0].balances,[]);
  d.callers.origen.failBalances=false;
  response=(await d.runtime.app.inject({url:"/api/v1/demo/belo/estado",headers:d.titular})).json();
  assert.equal(response.ready,true);assert.equal(response.account_binding_confirmed,true);
  assert.equal(d.callers.origen.confirms,0);
 }finally{Date.now=realNow;await d.cleanup();}
});

test("la demo usa la guardia del titular y bloquea previews con transferencias inciertas",async()=>{
 const d=await startQuotedPayment();
 try{
  const existing=d.runtime.db.prepare("SELECT titular_id,estado FROM transferencias_titular_belo").get() as {titular_id:string;estado:string};
  assert.equal(existing.titular_id,"usr_mama_demo");assert.equal(existing.estado,"cotizada");
  d.runtime.db.prepare("UPDATE transferencias_titular_belo SET estado='incierta'").run();
  const child=d.runtime.families.resolveActorSession("kid_santi");
  let view=await d.runtime.orchestrator.procesarSolicitud(child,{billetera_id:"kid_santi",idempotency_key:"guard_blocked_01",tipo:"transferencia_p2p",monto:cop(100),categoria:"otros",contraparte:{contacto_id:"demo_shop",nombre:"Tienda de prueba"}});
  view=await d.runtime.orchestrator.decidirAprobacion(d.adult,{aprobacion_id:view.aprobacion!.aprobacion_id,resultado:"aprobar",hash_propuesta:view.hash_propuesta,idempotency_key:"guard_blocked_02"});
  assert.equal(view.estado,"fallida");assert.equal(d.callers.origen.previews,1);assert.equal(d.callers.origen.confirms,0);
 }finally{await d.cleanup();}
});

test("otro adapter real sin capacidad de aprobación no hereda tablas ni pausa de demo",async()=>{
 const runtime=buildServer({rawEnv:{APP_ENV:"test",POMBO_PROVIDER:"mock",POMBO_FORCE_MOCK:"true"},sqlitePathOverride:":memory:",clock:()=>initial});
 try{
  seedCopPaymentDemo(runtime.db,runtime.contracts,1500,initial.toISOString());
  const mock=new MockBeloAdapter({db:runtime.db,contracts:runtime.contracts,clock:()=>initial});
  const belo={mode:"real" as const,ejecutar:mock.ejecutar.bind(mock),consultarOperacion:mock.consultarOperacion.bind(mock),gestionarTarjeta:mock.gestionarTarjeta.bind(mock)};
  const o=new ProposalOrchestrator({db:runtime.db,contracts:runtime.contracts,audit:runtime.audit,families:runtime.families,ledger:runtime.ledger,approvals:runtime.approvals,belo,clock:()=>initial});
  assert.equal(runtime.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'demo_quote_%' OR name='demo_p2p_pagos'").get(),undefined);
  const child=runtime.families.resolveActorSession("kid_santi"),adult=runtime.families.resolveActorSession("usr_mama_demo");
  let view=await o.procesarSolicitud(child,{billetera_id:"kid_santi",idempotency_key:"generic_real_001",tipo:"transferencia_p2p",monto:cop(100),categoria:"otros",contraparte:{contacto_id:"demo_shop",nombre:"Tienda"}});
  view=await o.decidirAprobacion(adult,{aprobacion_id:view.aprobacion!.aprobacion_id,resultado:"aprobar",hash_propuesta:view.hash_propuesta,idempotency_key:"generic_real_002"});
  assert.equal(view.estado,"ejecutada");
 }finally{await runtime.close();}
});


test("pasarela protegida conserva incertidumbre tras reinicio y concilia sin reenviar",async()=>{
 const h=harness();
 try{
  seedCopPaymentDemo(h.db,contracts,1500,initial.toISOString());h.s.outcome="incierto";
  const options={db:h.db,contracts,bridge:h.bridge,origin:"demo_origin",shop:"demo_shop_tag",maxPayment:1500,total:1500,ready:()=>true,clock:()=>h.s.now};
  const first=createGuardedDemoP2PAdapter(options),r=request("pago_guard_restart",500);
  const quote=await first.ejecutar(r) as CotizacionEjecucion;
  first.registrarAprobacionCotizacion(r.propuesta_id,quote.referencia_proveedor,sha256Hex(canonicalJson(quote)),"usr_mama_demo");
  const confirm={...r,fase:"confirmar" as const,referencia_proveedor:quote.referencia_proveedor};
  assert.equal((await first.ejecutar(confirm) as ResultadoEjecucion).resultado,"incierto");
  const second=createGuardedDemoP2PAdapter(options);
  assert.equal((await second.ejecutar(confirm) as ResultadoEjecucion).resultado,"incierto");
  assert.equal((await second.consultarOperacion(consulta(confirm))).hallazgo,"encontrada_confirmada");
  assert.equal(h.s.confirms,1);assert.equal(second.budget().committed,500);
 }finally{h.db.close();}
});

test("conciliar una aprobación registrada pero no enviada no consume intentos ni llega a requiere_revision",async()=>{
 const d=await startQuotedPayment();
 try{
  // Ventana entre registrar el consentimiento y reclamar el envío: hay aprobación, nada comprometido.
  d.runtime.db.prepare("UPDATE demo_p2p_pagos SET aceptada_hash='consentimiento_en_vuelo' WHERE propuesta=?").run(d.proposal);
  for(let i=0;i<6;i++)await d.runtime.orchestrator.conciliarPropuesta(d.adult,{propuesta_id:d.proposal});
  const row=d.runtime.db.prepare("SELECT estado,intentos_conciliacion FROM propuestas WHERE propuesta_id=?").get(d.proposal) as {estado:string;intentos_conciliacion:number};
  assert.equal(row.estado,"ejecutando");assert.equal(row.intentos_conciliacion,0);
  assert.equal(d.callers.origen.confirms,0);
 }finally{await d.cleanup();}
});

test("confirm bloqueado por otra transferencia incierta es no enviado: 409, sin comprometer presupuesto",async()=>{
 const d=await startQuotedPayment();
 try{
  const cols=(d.runtime.db.prepare("PRAGMA table_info(transferencias_titular_belo)").all() as Array<{name:string}>).map(c=>c.name);
  const list=cols.join(","),values=cols.map(c=>c==="referencia_proveedor"?"'otra_transferencia_incierta'":c==="estado"?"'incierta'":c).join(",");
  d.runtime.db.prepare(`INSERT INTO transferencias_titular_belo(${list}) SELECT ${values} FROM transferencias_titular_belo LIMIT 1`).run();
  const reply=await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
  assert.equal(reply.statusCode,409);assert.match(reply.json().error.mensaje,/No se envió/);
  assert.equal(d.callers.origen.confirms,0);
  const row=d.runtime.db.prepare("SELECT comprometido FROM demo_p2p_pagos WHERE propuesta=?").get(d.proposal) as {comprometido:number};
  assert.equal(row.comprometido,0);
  assert.notEqual(d.final().estado,"incierta");
 }finally{await d.cleanup();}
});

test("conciliación que la guardia o el transporte rechazan devuelve consulta_fallida sin lanzar",async()=>{
 const h=harness();
 try{
  const {confirm}=await quoteAndAccept(h);
  h.s.outcome="incierto";
  assert.equal((await h.adapter.ejecutar(confirm) as ResultadoEjecucion).resultado,"incierto");
  h.bridge.conciliarTransferenciaTitular=async()=>{throw new Error("HOLDER_RECONCILE_CONFIRM_IN_PROGRESS");};
  assert.equal((await h.adapter.consultarOperacion(consulta(confirm))).hallazgo,"consulta_fallida");
  assert.equal(h.adapter.budget().committed,500);
 }finally{h.db.close();}
});

test("el barrido periódico vence cotizaciones reales sin clics ni lecturas",async(t)=>{
 t.mock.timers.enable({apis:["setInterval"]});
 const d=await startQuotedPayment();
 try{
  d.setNow(new Date(Date.parse(d.view.cotizacion!.expira_en)+1));
  t.mock.timers.tick(15_000);
  assert.equal(d.final().estado,"fallida");assert.equal(d.final().saldo.reservado,0);
  assert.equal(d.callers.origen.confirms,0);
 }finally{await d.cleanup();}
});

test("el servidor refresca los saldos solo: ready sigue vigente sin el panel abierto",async(t)=>{
 t.mock.timers.enable({apis:["setInterval","Date"],now:Date.now()});
 const d=await startQuotedPayment();
 try{
  const ready=async()=>(await d.runtime.app.inject({url:"/api/v1/billeteras/kid_santi/estado",headers:d.titular})).json().demo_real.ready;
  assert.equal(await ready(),true);
  for(let i=0;i<6;i++){t.mock.timers.tick(20_000);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));}
  assert.equal(await ready(),true);
 }finally{await d.cleanup();}
});

test("la confirmación de cuentas vence a los 30 minutos aunque el servidor refresque saldos",async(t)=>{
 t.mock.timers.enable({apis:["setInterval","Date"],now:Date.now()});
 const d=await startQuotedPayment();
 try{
  const ready=async()=>(await d.runtime.app.inject({url:"/api/v1/billeteras/kid_santi/estado",headers:d.titular})).json().demo_real.ready;
  assert.equal(await ready(),true);
  for(let i=0;i<91;i++){t.mock.timers.tick(20_000);await new Promise(r=>setImmediate(r));}
  assert.equal(await ready(),false);
  const panel=(await d.runtime.app.inject({url:"/api/v1/demo/belo/estado",headers:d.titular})).json();
  assert.equal(panel.account_binding_confirmed,false);
  assert.equal((await d.runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/confirmar-cuentas",headers:d.titular,payload:{origin:"demo_origin",shop:"demo_shop_tag",identity_ack:true}})).statusCode,200);
  assert.equal(await ready(),true);
 }finally{await d.cleanup();}
});

test("reconciliar desde requiere_revision sin evidencia no repite auditoría ni reenvía",async()=>{
 const d=await startQuotedPayment();
 try{
  d.callers.origen.omitFee=true;
  await d.runtime.app.inject({method:"POST",url:d.url,headers:d.titular,payload:d.payload});
  assert.equal(d.final().estado,"incierta");
  const original=d.callers.origen.callTool.bind(d.callers.origen);
  d.callers.origen.callTool=async(name,args)=>{if(name==="belo_get_transaction")throw new Error("Belo no responde");return original(name,args);};
  for(let i=0;i<12;i++)await d.runtime.orchestrator.conciliarPropuesta(d.adult,{propuesta_id:d.proposal});
  assert.equal(d.final().estado,"requiere_revision");
  const agotadas=(d.runtime.db.prepare("SELECT COUNT(*) AS n FROM eventos_auditoria WHERE propuesta_id=? AND accion='conciliacion_agotada'").get(d.proposal) as {n:number}).n;
  assert.equal(agotadas,1);assert.equal(d.callers.origen.confirms,1);
  d.callers.origen.callTool=original;
  await d.runtime.orchestrator.conciliarPropuesta(d.adult,{propuesta_id:d.proposal});
  assert.equal(d.final().estado,"ejecutada");assert.equal(d.callers.origen.confirms,1);
 }finally{await d.cleanup();}
});
