import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import type { BeloToolCallResult } from "../src/belo/mcp-real/tool-result.ts";
import { BeloRequestNotSentError } from "../src/belo/ports.ts";
import { loadEnvConfig, resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { buildBeloRealRuntime } from "../src/orchestrator/belo-real-runtime.ts";
import type { HolderSessionAuth } from "../src/orchestrator/ports.ts";
import { buildServer } from "../src/server.ts";

const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);
const TX = "fb914af5-0b76-446d-afb5-69b1dd7314e8";
const APPROVAL_URL = "https://bifrost.belo.app/oauth/consent/transactions/5b76b5b9-4640-4086-8a6a-81f3a6ea0997";
const SESSION: HolderSessionAuth = {
  actorTipo: "padre",
  titularId: "usr_mama_demo",
  permisosOAuth: ["Consultar", "Operar"],
};

function realEnv(tokenDir: string): Record<string, string> {
  return {
    APP_ENV: "local",
    HOST: "127.0.0.1",
    PORT: "3999",
    BELO_PROVIDER: "real",
    BELO_REAL_ENABLED: "true",
    BELO_MCP_URL: "https://b2b.belo.app/mcp",
    BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3999/oauth/callback",
    BELO_TOKEN_PATH: path.join(tokenDir, "tokens.json"),
    BELO_ALLOWED_BELOTAGS: "jugodenaranja935",
    BELO_MAX_TRANSFER_MINOR_UNITS: "1",
  };
}

/** Cliente falso con las respuestas reales del 2026-11-28; `confirmResponses` se consume en orden. */
class ScriptedCaller {
  public readonly calls: string[] = [];
  public confirmResponses: Array<BeloToolCallResult | Error> = [];
  public transaction: Record<string, unknown> = {};

  async callTool(name: string): Promise<BeloToolCallResult> {
    this.calls.push(name);
    if (name === "belo_preview_transfer") {
      return {
        isError: false,
        text: JSON.stringify({
          id: TX,
          status: "pending",
          address: "jugodenaranja935",
          addressType: "BELOTAG",
          currency: "COLt",
          amount: "1.000000000000000000",
          fee: "0",
          expiresAt: "2026-11-28T23:53:31.725Z",
          debits: [{ currency: "COLt", amount: "1" }],
        }),
      };
    }
    if (name === "belo_confirm_transfer") {
      const next = this.confirmResponses.shift();
      if (!next) throw new Error("confirm no esperado");
      if (next instanceof Error) throw next;
      return next;
    }
    if (name === "belo_get_transaction") {
      return { isError: false, text: JSON.stringify(this.transaction) };
    }
    throw new Error(`herramienta no esperada: ${name}`);
  }

  async connect() {
    return { estado: "conectado" as const };
  }

  async finishAuthorization(): Promise<void> {}

  async close(): Promise<void> {}
}

test("modo real: la pasarela usa la lista y el tope de la config, revierte un confirm no enviado y concilia el enlace aprobado", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-real-"));
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  const app = Fastify({ logger: false });
  try {
    seedDemoDatabase(db, contracts);
    const config = loadEnvConfig(realEnv(dir), REPO_ROOT);
    const caller = new ScriptedCaller();
    const runtime = buildBeloRealRuntime(app, config, {
      db,
      contracts,
      callerOverride: caller,
      connectionKeyOverride: "clave-de-prueba",
    });
    const monto = { unidades_menores: 1, exponente: 0, moneda: "COP" };
    const pedido = {
      titular_id: SESSION.titularId,
      belotag_destino: "jugodenaranja935",
      monto,
      solicitada_en: "2026-11-28T23:52:20.000Z",
    };

    // Lista permitida y tope vienen de BELO_ALLOWED_BELOTAGS y BELO_MAX_TRANSFER_MINOR_UNITS.
    await assert.rejects(
      runtime.gateway.cotizarTransferenciaTitular(SESSION, { ...pedido, belotag_destino: "otro" })
    );
    await assert.rejects(
      runtime.gateway.cotizarTransferenciaTitular(SESSION, { ...pedido, monto: { ...monto, unidades_menores: 2 } })
    );
    assert.deepEqual(caller.calls, []);

    const quote = await runtime.gateway.cotizarTransferenciaTitular(SESSION, pedido);
    const aprobacion = {
      titular_id: SESSION.titularId,
      referencia_proveedor: quote.referencia_proveedor,
      belotag_destino: quote.belotag_destino,
      monto: quote.monto,
      comision: quote.comision,
      aprobada_en: "2026-11-28T23:52:30.000Z",
    };
    const estado = () =>
      (db
        .prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?")
        .get(TX) as { estado: string }).estado;

    // Belo no conectado: la llamada no salió, la cotización vuelve a `cotizada` y no queda bloqueada.
    caller.confirmResponses.push(new BeloRequestNotSentError("Belo no está conectado"));
    await assert.rejects(
      runtime.gateway.confirmarTransferenciaTitular(SESSION, aprobacion, "2026-11-28T23:52:40.000Z"),
      BeloRequestNotSentError
    );
    assert.equal(estado(), "cotizada");

    // Segundo intento: Belo pide aprobación por enlace.
    caller.confirmResponses.push({
      isError: true,
      text: `The transfer needs the person's confirmation in belo before it runs. Nothing has been executed.\n${APPROVAL_URL}\nThe link expires at 2026-11-29T00:07:32.756Z.\nRight after showing it, call belo_confirm_transfer again with the same transactionId (${TX}) and waitForApproval: true.\ncode: approval_required`,
    });
    const confirm = await runtime.gateway.confirmarTransferenciaTitular(SESSION, aprobacion, "2026-11-28T23:52:45.000Z");
    assert.equal(confirm.estado, "pendiente_proveedor");
    assert.equal(confirm.causa_pendiente, "aprobacion_titular");
    assert.equal(confirm.enlace_aprobacion, APPROVAL_URL);
    assert.equal(estado(), "pendiente_proveedor");

    // El titular aprobó en Belo: la conciliación encuentra `success` con `approval: null`.
    caller.transaction = {
      id: TX,
      type: "transfer",
      status: "success",
      amount: "1",
      currency: "COLt",
      receipt: { fee: "0", feeCurrency: "COLt" },
      approval: null,
    };
    const conciliacion = await runtime.gateway.conciliarTransferenciaIncierto(SESSION, TX, "2026-11-28T23:58:00.000Z");
    assert.equal(conciliacion.hallazgo, "encontrada_confirmada");
    assert.equal(estado(), "confirmada");
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("modo real: /belo/conexion exige la clave del arranque y el callback rechaza un login sin código", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-real-"));
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  const app = Fastify({ logger: false });
  try {
    const config = loadEnvConfig(realEnv(dir), REPO_ROOT);
    const runtime = buildBeloRealRuntime(app, config, {
      db,
      contracts,
      callerOverride: new ScriptedCaller(),
      connectionKeyOverride: "clave-de-prueba",
    });
    assert.equal(runtime.connectionPath, "/belo/conexion?clave=clave-de-prueba");

    assert.equal((await app.inject({ url: "/belo/conexion" })).statusCode, 401);
    assert.equal((await app.inject({ url: "/belo/conexion?clave=otra-clave-de-pru" })).statusCode, 401);
    const okResponse = await app.inject({ url: "/belo/conexion?clave=clave-de-prueba" });
    assert.equal(okResponse.statusCode, 200);
    assert.deepEqual(okResponse.json(), { estado: "conectado" });

    assert.equal((await app.inject({ url: "/oauth/callback?error=access_denied" })).statusCode, 400);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("modo real: buildServer arranca con la config real, arma la pasarela y una clave aleatoria", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-real-"));
  const runtime = buildServer({
    rawEnv: { ...realEnv(dir), DEMO_DB_PATH: path.join(dir, "demo.sqlite") },
    repoRoot: REPO_ROOT,
    sqlitePathOverride: ":memory:",
  });
  try {
    assert.ok(runtime.beloReal);
    assert.match(runtime.beloReal.connectionPath, /^\/belo\/conexion\?clave=[0-9a-f]{48}$/);
    assert.equal((await runtime.app.inject({ url: "/belo/conexion" })).statusCode, 401);
  } finally {
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
