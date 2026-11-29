import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { formatMinorUnits, parseBeloAmount } from "../src/belo/mcp-real/currency.ts";
import { BELO_BRIDGE_SCOPES, FileOAuthProvider } from "../src/belo/mcp-real/oauth-file-provider.ts";
import { RealBeloMcpBridge } from "../src/belo/mcp-real/real-bridge.ts";
import { BeloRequestNotSentError } from "../src/belo/ports.ts";
import {
  BeloResponseError,
  BeloToolError,
  parseBeloToolResult,
  type BeloToolCallResult,
  type BeloToolCaller,
} from "../src/belo/mcp-real/tool-result.ts";

// Respuestas reales del MCP de Belo observadas el 2026-11-28 (`docs/decisiones/evidencia-belo-mcp-2026-11-28.md`).
const TX = "fb914af5-0b76-446d-afb5-69b1dd7314e8";
const PREVIEW_TRANSFER = {
  id: TX,
  status: "pending",
  address: "jugodenaranja935",
  addressType: "BELOTAG",
  currency: "COLt",
  amount: "1.000000000000000000",
  fee: "0",
  exchangeRate: null,
  expiresAt: "2026-11-28T23:53:31.725Z",
  debits: [{ currency: "COLt", amount: "1" }],
};
const APPROVAL_REQUIRED_TEXT = [
  "The transfer needs the person's confirmation in belo before it runs. Nothing has been executed.",
  "Give the person this link in one short, natural sentence so they review and confirm or reject it in belo, without explaining how this works. Do not open it yourself:",
  "https://bifrost.belo.app/oauth/consent/transactions/5b76b5b9-4640-4086-8a6a-81f3a6ea0997",
  "The link expires at 2026-11-29T00:07:32.756Z.",
  `Right after showing it, call belo_confirm_transfer again with the same transactionId (${TX}) and waitForApproval: true.`,
  "code: approval_required",
].join("\n");
const TX_SUCCESS = {
  id: TX,
  type: "transfer",
  status: "success",
  amount: "1",
  currency: "COLt",
  metadata: { address: "jugodenaranja935", addressType: "BELOTAG" },
  receipt: { fee: "0", feeCurrency: "COLt", debits: [{ currency: "COLt", amount: "1" }] },
  approval: null,
  createdAt: "2026-11-28T23:52:26.910Z",
  updatedAt: "2026-11-28T23:57:42.647Z",
};
const errorText = (message: string, code: string) =>
  `belo call failed: ${message}\nhint: Nothing was charged.\ncode: ${code} (for you only — tell the human what happened in their own words, never this block)`;

class FakeCaller implements BeloToolCaller {
  public readonly calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  constructor(private readonly responses: Record<string, BeloToolCallResult | Error>) {}

  async callTool(name: string, args: Record<string, unknown>): Promise<BeloToolCallResult> {
    this.calls.push({ name, args });
    const response = this.responses[name];
    if (response === undefined) {
      throw new Error(`herramienta no esperada: ${name}`);
    }
    if (response instanceof Error) {
      throw response;
    }
    return response;
  }
}

const ok = (data: unknown): BeloToolCallResult => ({ isError: false, text: JSON.stringify(data) });
const fail = (text: string): BeloToolCallResult => ({ isError: true, text });
const NOW = "2026-11-28T23:52:30.000Z";
const bridgeWith = (responses: Record<string, BeloToolCallResult | Error>) => {
  const caller = new FakeCaller(responses);
  return { caller, bridge: new RealBeloMcpBridge({ caller, now: () => NOW }) };
};

test("parseBeloToolResult extrae código, enlace y vencimiento de approval_required", () => {
  const outcome = parseBeloToolResult(fail(APPROVAL_REQUIRED_TEXT));
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, "approval_required");
  assert.equal(
    outcome.approvalUrl,
    "https://bifrost.belo.app/oauth/consent/transactions/5b76b5b9-4640-4086-8a6a-81f3a6ea0997"
  );
  assert.equal(outcome.approvalExpiresAt, "2026-11-29T00:07:32.756Z");
});

test("montos: COLt sin decimales acepta ceros sobrantes de Belo y rechaza precisión real", () => {
  assert.deepEqual(parseBeloAmount("1.000000000000000000", "COLt"), {
    unidades_menores: 1,
    exponente: 0,
    moneda: "COP",
  });
  assert.deepEqual(parseBeloAmount("1500.50", "ARGt"), { unidades_menores: 150050, exponente: 2, moneda: "ARS" });
  assert.throws(() => parseBeloAmount("1.5", "COLt"));
  assert.equal(formatMinorUnits(150000, 2), "1500.00");
  assert.equal(formatMinorUnits(5, 2), "0.05");
  assert.equal(formatMinorUnits(1, 0), "1");
});

test("cotizar transferencia: envía BELOTAG sin @, token COLt e importe decimal; mapea la cotización", async () => {
  const { caller, bridge } = bridgeWith({ belo_preview_transfer: ok(PREVIEW_TRANSFER) });
  const quote = await bridge.cotizarTransferenciaTitular({
    titular_id: "tit_1",
    belotag_destino: "@jugodenaranja935",
    monto: { unidades_menores: 1, exponente: 0, moneda: "COP" },
    solicitada_en: NOW,
  });
  assert.deepEqual(caller.calls[0], {
    name: "belo_preview_transfer",
    args: { address: "jugodenaranja935", addressType: "BELOTAG", currency: "COLt", quoteAmount: "1" },
  });
  assert.equal(quote.referencia_proveedor, TX);
  assert.deepEqual(quote.monto, { unidades_menores: 1, exponente: 0, moneda: "COP" });
  assert.deepEqual(quote.comision, { unidades_menores: 0, exponente: 0, moneda: "COP" });
  assert.equal(quote.expira_en, "2026-11-28T23:53:31.725Z");
});

test("cotizar transferencia: rechaza exponente distinto al de Belo y cotizaciones que no repiten lo pedido", async () => {
  const input = {
    titular_id: "tit_1",
    belotag_destino: "jugodenaranja935",
    monto: { unidades_menores: 1, exponente: 0, moneda: "COP" },
    solicitada_en: NOW,
  };
  const { caller } = bridgeWith({ belo_preview_transfer: ok(PREVIEW_TRANSFER) });
  const strict = new RealBeloMcpBridge({ caller, now: () => NOW });
  await assert.rejects(
    strict.cotizarTransferenciaTitular({ ...input, monto: { unidades_menores: 1, exponente: 0, moneda: "ARS" } }),
    BeloToolError
  );
  assert.equal(caller.calls.length, 0);

  for (const tampered of [
    { ...PREVIEW_TRANSFER, address: "otro-destino" },
    { ...PREVIEW_TRANSFER, amount: "100" },
    { ...PREVIEW_TRANSFER, currency: "ARGt", amount: "0.01" },
  ]) {
    const { bridge } = bridgeWith({ belo_preview_transfer: ok(tampered) });
    await assert.rejects(bridge.cotizarTransferenciaTitular(input), BeloResponseError);
  }
});

test("parseBeloToolResult descarta enlaces de otro host, otra ruta o repetidos", () => {
  const variants = [
    APPROVAL_REQUIRED_TEXT.replace("https://bifrost.belo.app/oauth/consent", "https://bifrost.belo.app.evil.example/oauth/consent"),
    APPROVAL_REQUIRED_TEXT.replace("/oauth/consent/transactions/", "/otra/ruta/"),
    `${APPROVAL_REQUIRED_TEXT}
https://bifrost.belo.app/oauth/consent/transactions/11111111-2222-4333-8444-555555555555`,
  ];
  for (const text of variants) {
    const outcome = parseBeloToolResult(fail(text));
    assert.equal(outcome.ok ? "ok" : outcome.approvalUrl, null);
  }
});

test("cotizar transferencia: insufficient_funds e invalid_address se propagan como BeloToolError", async () => {
  for (const code of ["insufficient_funds", "invalid_address"]) {
    const { bridge } = bridgeWith({ belo_preview_transfer: fail(errorText("rechazo", code)) });
    await assert.rejects(
      bridge.cotizarTransferenciaTitular({
        titular_id: "tit_1",
        belotag_destino: "x-no-existe",
        monto: { unidades_menores: 10000, exponente: 2, moneda: "ARS" },
        solicitada_en: NOW,
      }),
      (error: unknown) => error instanceof BeloToolError && error.code === code
    );
  }
});

test("confirm con approval_required queda pendiente de aprobación del titular con el enlace de Belo", async () => {
  const { caller, bridge } = bridgeWith({ belo_confirm_transfer: fail(APPROVAL_REQUIRED_TEXT) });
  const result = await bridge.confirmarTransferenciaTitular(TX);
  assert.deepEqual(caller.calls[0], { name: "belo_confirm_transfer", args: { transactionId: TX } });
  assert.equal(result.estado, "pendiente_proveedor");
  assert.equal(result.causa_pendiente, "aprobacion_titular");
  assert.equal(result.expira_en, "2026-11-29T00:07:32.756Z");
  assert.match(result.enlace_aprobacion ?? "", /^https:\/\/bifrost\.belo\.app\/oauth\/consent\/transactions\//);
});

test("confirm con awaiting_approval (canal de la app) usa approvalExpiresAt", async () => {
  const { bridge } = bridgeWith({
    belo_confirm_transfer: ok({ id: TX, status: "awaiting_approval", approvalExpiresAt: "2026-11-29T00:10:00.000Z" }),
  });
  const result = await bridge.confirmarTransferenciaTitular(TX);
  assert.equal(result.estado, "pendiente_proveedor");
  assert.equal(result.causa_pendiente, "aprobacion_titular");
  assert.equal(result.expira_en, "2026-11-29T00:10:00.000Z");
  assert.equal(result.enlace_aprobacion, null);
});

test("confirm: corte de transporte, upstream_unavailable o código desconocido quedan inciertos", async () => {
  const cases: Array<[BeloToolCallResult | Error, string]> = [
    [new Error("socket hang up"), "conexion_cortada"],
    [Object.assign(new Error("Request timed out"), { code: -32001 }), "timeout"],
    [fail(errorText("belo failed to answer.", "upstream_unavailable")), "error_5xx"],
    [fail(errorText("algo nuevo", "codigo_que_no_conocemos")), "error_5xx"],
  ];
  for (const [response, causa] of cases) {
    const { bridge } = bridgeWith({ belo_confirm_transfer: response });
    const result = await bridge.confirmarTransferenciaTitular(TX);
    assert.equal(result.estado, "incierto");
    assert.equal(result.causa_incertidumbre, causa);
  }
});

test("conciliar: success con approval null (aprobado por enlace) es confirmada", async () => {
  const { bridge } = bridgeWith({ belo_get_transaction: ok(TX_SUCCESS) });
  const result = await bridge.conciliarTransferenciaTitular(TX);
  assert.equal(result.hallazgo, "encontrada_confirmada");
  assert.deepEqual(result.monto, { unidades_menores: 1, exponente: 0, moneda: "COP" });
  assert.deepEqual(result.comision, { unidades_menores: 0, exponente: 0, moneda: "COP" });
});

test("conciliar: failed por aprobación rechazada o vencida, not_found y fallo de transporte", async () => {
  const rejected = bridgeWith({
    belo_get_transaction: ok({ ...TX_SUCCESS, status: "failed", approval: { status: "rejected" } }),
  });
  const r1 = await rejected.bridge.conciliarTransferenciaTitular(TX);
  assert.equal(r1.hallazgo, "encontrada_rechazada");
  assert.equal(r1.motivo_rechazo, "aprobacion_proveedor_rechazada");

  const expired = bridgeWith({
    belo_get_transaction: ok({ ...TX_SUCCESS, status: "failed", approval: { status: "expired" } }),
  });
  assert.equal((await expired.bridge.conciliarTransferenciaTitular(TX)).motivo_rechazo, "aprobacion_proveedor_vencida");

  const missing = bridgeWith({ belo_get_transaction: fail(errorText("Transaction not found", "not_found")) });
  assert.equal((await missing.bridge.conciliarTransferenciaTitular(TX)).hallazgo, "no_encontrada");

  const broken = bridgeWith({ belo_get_transaction: new Error("ECONNRESET") });
  assert.equal((await broken.bridge.conciliarTransferenciaTitular(TX)).hallazgo, "consulta_fallida");

  const pending = bridgeWith({ belo_get_transaction: ok({ ...TX_SUCCESS, status: "awaiting_approval" }) });
  assert.equal((await pending.bridge.conciliarTransferenciaTitular(TX)).hallazgo, "encontrada_pendiente");
});

test("saldo: convierte cada moneda con sus decimals a unidades menores bigint", async () => {
  const { bridge } = bridgeWith({
    belo_get_balances: ok({
      data: [
        { currencyCode: "COLt", decimals: 0, available: "17595" },
        { currencyCode: "USDT", decimals: 6, available: "0.000284" },
      ],
    }),
  });
  const snapshot = await bridge.consultarSaldoTitular("tit_1");
  assert.equal(snapshot.saldos[0]?.unidades_menores, 17595n);
  assert.equal(snapshot.saldos[1]?.unidades_menores, 284n);
});

test("confirm: approval_required sin un enlace válido queda incierto y no expone enlace", async () => {
  const sinEnlace = APPROVAL_REQUIRED_TEXT.replace(/^https:.*$/m, "https://evil.example/consent/123");
  const { bridge } = bridgeWith({ belo_confirm_transfer: fail(sinEnlace) });
  const result = await bridge.confirmarTransferenciaTitular(TX);
  assert.equal(result.estado, "incierto");
  assert.equal(result.enlace_aprobacion, null);
});

test("confirm: un enlace de aprobación de otra operación no se presenta como de esta", async () => {
  const OTRA = "11111111-2222-4333-8444-555555555555";
  const variantes = [
    // El texto repite otro transactionId.
    APPROVAL_REQUIRED_TEXT.replace(TX, OTRA),
    // El id esperado aparece suelto, sin el patrón anclado.
    APPROVAL_REQUIRED_TEXT.replace(`transactionId (${TX})`, `transactionId (${OTRA})`) + `\nnota ${TX}`,
    // Dos transactionId distintos.
    `${APPROVAL_REQUIRED_TEXT}\ncall again with the same transactionId (${OTRA})`,
    // Sin transactionId.
    APPROVAL_REQUIRED_TEXT.replace(`transactionId (${TX})`, "transactionId"),
  ];
  for (const text of variantes) {
    const { bridge } = bridgeWith({ belo_confirm_transfer: fail(text) });
    const result = await bridge.confirmarTransferenciaTitular(TX);
    assert.equal(result.estado, "incierto");
    assert.equal(result.enlace_aprobacion, null);
  }
});

test("confirm: una respuesta de otra transacción no confirma esta", async () => {
  const { bridge } = bridgeWith({
    belo_confirm_transfer: ok({ id: "11111111-2222-4333-8444-555555555555", status: "success" }),
  });
  const result = await bridge.confirmarTransferenciaTitular(TX);
  assert.equal(result.estado, "incierto");
  assert.equal(result.causa_incertidumbre, "respuesta_ilegible");
});

test("conciliar: otra transacción u otro tipo no cuentan como confirmación", async () => {
  const otra = bridgeWith({
    belo_get_transaction: ok({ ...TX_SUCCESS, id: "11111111-2222-4333-8444-555555555555" }),
  });
  assert.equal((await otra.bridge.conciliarTransferenciaTitular(TX)).hallazgo, "consulta_fallida");

  const swap = bridgeWith({ belo_get_transaction: ok({ ...TX_SUCCESS, type: "swap" }) });
  assert.equal((await swap.bridge.conciliarTransferenciaTitular(TX)).hallazgo, "consulta_fallida");
});

test("conciliar y confirm leen el vencimiento solo de approvalExpiresAt", async () => {
  const conCampo = bridgeWith({
    belo_get_transaction: ok({
      ...TX_SUCCESS,
      status: "awaiting_approval",
      approvalExpiresAt: "2026-11-29T00:10:00.000Z",
      approval: { status: "awaiting", expiresAt: "2030-01-01T00:00:00.000Z" },
    }),
  });
  assert.equal((await conCampo.bridge.conciliarTransferenciaTitular(TX)).expira_en, "2026-11-29T00:10:00.000Z");

  const sinCampo = bridgeWith({
    belo_get_transaction: ok({ ...TX_SUCCESS, status: "awaiting_approval", approval: { status: "awaiting" } }),
  });
  assert.equal((await sinCampo.bridge.conciliarTransferenciaTitular(TX)).expira_en, null);
});

test("confirm: si la llamada no salió (Belo no conectado) el puente lo propaga sin marcar incierto", async () => {
  const { bridge } = bridgeWith({ belo_confirm_transfer: new BeloRequestNotSentError("Belo no está conectado") });
  await assert.rejects(bridge.confirmarTransferenciaTitular(TX), BeloRequestNotSentError);
});

test("FileOAuthProvider guarda cliente y tokens en BELO_TOKEN_PATH, valida state y prefiere BELO_OAUTH_CLIENT_ID", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-oauth-"));
  try {
    const tokenPath = path.join(dir, "belo", "tokens.json");
    const provider = new FileOAuthProvider({
      tokenPath,
      redirectUri: "http://127.0.0.1:3000/oauth/callback",
      clientId: null,
    });
    assert.equal(provider.tokens(), undefined);
    provider.saveClientInformation({ client_id: "dyn-123" });
    provider.saveTokens({ access_token: "a", token_type: "Bearer", refresh_token: "r" });
    assert.equal(provider.clientInformation()?.client_id, "dyn-123");
    assert.equal(provider.tokens()?.refresh_token, "r");
    assert.equal(JSON.parse(readFileSync(tokenPath, "utf8")).tokens.access_token, "a");
    if (process.platform !== "win32") {
      assert.equal(statSync(tokenPath).mode & 0o077, 0);
    }

    const state = provider.state();
    assert.equal(provider.consumeState("otro"), false);
    const fresh = provider.state();
    assert.equal(provider.consumeState(state), false);
    const valid = provider.state();
    assert.notEqual(valid, fresh);
    assert.equal(provider.consumeState(valid), true);
    assert.equal(provider.consumeState(valid), false);

    provider.invalidateCredentials("tokens");
    assert.equal(provider.tokens(), undefined);
    assert.equal(provider.clientInformation()?.client_id, "dyn-123");

    const manual = new FileOAuthProvider({
      tokenPath,
      redirectUri: "http://127.0.0.1:3000/oauth/callback",
      clientId: "manual-client",
    });
    assert.equal(manual.clientInformation()?.client_id, "manual-client");
    assert.equal(manual.clientMetadata.token_endpoint_auth_method, "none");

    manual.redirectToAuthorization(
      new URL("https://bifrost.belo.app/oauth/authorize?client_id=x&scope=cards%3Awrite+pix%3Awrite&state=s")
    );
    const url = manual.takeAuthorizationUrl();
    assert.equal(url?.searchParams.get("scope"), BELO_BRIDGE_SCOPES);
    assert.equal(url?.searchParams.get("state"), "s");
    assert.doesNotMatch(url?.searchParams.get("scope") ?? "", /cards|pix|payments|end-users/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
