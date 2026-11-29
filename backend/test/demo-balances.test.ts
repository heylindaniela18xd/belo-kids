import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../src/server.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { FileOAuthProvider, BELO_BALANCE_SCOPES } from "../src/belo/mcp-real/oauth-file-provider.ts";
import type { DemoBalanceCaller } from "../src/orchestrator/demo-balances.ts";

class Caller implements DemoBalanceCaller {
  authorized = false; fail = false; calls: string[] = [];
  async connect() { return this.authorized ? { estado: "conectado" as const } : { estado: "requiere_autorizacion" as const, url_autorizacion: "https://example.org/oauth" }; }
  async finishAuthorization(code: string, state: string | undefined) { if (code !== "code" || state !== "valid") throw new Error("Invalid state"); this.authorized = true; }
  async callTool(name: string) {
    assert.equal(name, "belo_get_balances"); this.calls.push(name);
    if (this.fail) throw new Error("Provider unavailable");
    return { isError: false, text: JSON.stringify({ data: [{ currencyCode: "COLt", available: "1500", decimals: 0 }] }) };
  }
  async close() {}
}
function fixture(extra: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "belo-panel-test-"));
  const callers = { origen: new Caller(), tienda: new Caller() };
  const raw = { APP_ENV: "local", HOST: "127.0.0.1", PORT: "34199", POMBO_PROVIDER: "mock", POMBO_FORCE_MOCK: "true",
    BELO_DEMO_BALANCES_ENABLED: "true", BELO_DEMO_ORIGIN_BELOTAG: "demo_origin", BELO_DEMO_SHOP_BELOTAG: "demo_shop",
    BELO_DEMO_ORIGIN_TOKEN_PATH: path.join(dir, "origin.json"), BELO_DEMO_SHOP_TOKEN_PATH: path.join(dir, "shop.json"),
    BELO_DEMO_MAX_PAYMENT_COP: "1500", BELO_DEMO_TOTAL_COP: "1500", ...extra };
  let runtime: ReturnType<typeof buildServer>;
  try { runtime = buildServer({ rawEnv: raw, sqlitePathOverride: ":memory:", demoBalanceCallers: callers }); }
  catch (error) { rmSync(dir, { recursive: true, force: true }); throw error; }
  seedDemoDatabase(runtime.db, runtime.contracts);
  return { runtime, callers, raw, close: async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const headers = { "x-actor-id": "usr_mama_demo", "x-belo-demo": "1" };

test("Panel Belo: desactivado por defecto, solo titular local y no tiene rutas de pago", async () => {
  const off = fixture({ BELO_DEMO_BALANCES_ENABLED: "false" });
  try { assert.deepEqual((await off.runtime.app.inject({ url: "/api/v1/demo/belo/estado" })).json(), { enabled: false }); }
  finally { await off.close(); }
  const f = fixture();
  try {
    for (const actor of ["kid_santi", "usr_cotutor_demo", "no_sesion"]) assert.equal((await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers: { "x-actor-id": actor } })).statusCode, 403);
    assert.equal((await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers: { ...headers, origin: "https://example.org" } })).statusCode, 403);
    assert.equal((await f.runtime.app.inject({ method: "POST", url: "/api/v1/demo/belo/cuentas/origen/conectar", headers: { "x-actor-id": "usr_mama_demo" } })).statusCode, 403);
    assert.equal((await f.runtime.app.inject({ method: "POST", url: "/api/v1/demo/belo/pagar", headers })).statusCode, 404);
    const state = (await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers })).json();
    assert.equal(state.execution_enabled, false); assert.equal(state.accounts[0].balances.length, 0);
    assert.equal(f.callers.origen.calls.length + f.callers.tienda.calls.length, 0);
  } finally { await f.close(); }
});

test("Panel Belo: OAuth independiente, lectura acotada y caché sin inventar identidad ni saldos", async () => {
  const f = fixture();
  try {
    const login = await f.runtime.app.inject({ method: "POST", url: "/api/v1/demo/belo/cuentas/origen/conectar", headers });
    assert.equal(login.json().estado, "requiere_autorizacion");
    assert.equal((await f.runtime.app.inject({ url: "/belo/demo/callback/origen?code=code&state=bad" })).statusCode, 400);
    assert.equal((await f.runtime.app.inject({ url: "/belo/demo/callback/origen?code=code&state=valid" })).statusCode, 200);
    const state = (await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers })).json();
    assert.equal(state.accounts[0].balances[0].amount, "1500");
    assert.equal(state.accounts[0].identity_verified, false);
    assert.equal(state.accounts[1].connected, false); assert.deepEqual(state.accounts[1].balances, []);
    assert.equal(state.currency, "COP"); assert.equal(state.total_limit, 1500);
    await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers });
    assert.deepEqual(f.callers.origen.calls, ["belo_get_balances"]); assert.deepEqual(f.callers.tienda.calls, []);
    await f.runtime.app.inject({ url: "/belo/demo/callback/tienda?code=code&state=valid" });
    const both = (await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers })).json();
    assert.equal(both.accounts[1].connected, true); assert.equal(f.callers.tienda.calls.length, 1);
    assert.equal(both.execution_enabled, false);
    assert.ok(!JSON.stringify(both).includes("tokens"));
  } finally { await f.close(); }
});

test("Panel Belo: fallo de lectura limpia el saldo en vez de presentarlo como vigente", async () => {
  const f = fixture();
  try {
    await f.runtime.app.inject({ url: "/belo/demo/callback/origen?code=code&state=valid" });
    f.callers.origen.fail = true;
    const state = (await f.runtime.app.inject({ url: "/api/v1/demo/belo/estado", headers })).json();
    assert.equal(state.accounts[0].error, true); assert.equal(state.accounts[0].connected, false);
    assert.deepEqual(state.accounts[0].balances, []); assert.equal(state.accounts[0].updated, null);
  } finally { await f.close(); }
});

test("Panel Belo: configuración falla cerrado ante entorno remoto, presupuesto inválido o cuentas duplicadas", () => {
  for (const extra of [{ APP_ENV: "production" }, { HOST: "0.0.0.0" }, { BELO_DEMO_MAX_PAYMENT_COP: "1501" },
    { BELO_DEMO_TOTAL_COP: "0" }, { BELO_DEMO_SHOP_BELOTAG: "demo_origin" }]) assert.throws(() => fixture(extra));
});

test("OAuth de consulta: origen y tienda no solicitan permiso de transferir", () => {
  const provider = new FileOAuthProvider({ tokenPath: "/tmp/unused-panel-token.json", redirectUri: "http://127.0.0.1:34199/callback", clientId: null, readOnly: true });
  assert.equal(provider.clientMetadata.scope, BELO_BALANCE_SCOPES);
  provider.redirectToAuthorization(new URL("https://example.org/oauth?scope=transfers:initiate"));
  assert.equal(provider.takeAuthorizationUrl()!.searchParams.get("scope"), "account:read offline_access");
  assert.ok(!String(provider.clientMetadata.scope).includes("transfers:initiate"));
});
