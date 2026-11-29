import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { FileOAuthProvider } from "../src/belo/mcp-real/oauth-file-provider.ts";
import { SdkBeloToolCaller } from "../src/belo/mcp-real/sdk-tool-caller.ts";
import { BeloRequestNotSentError } from "../src/belo/ports.ts";

/** Servidor MCP local sin autenticación, sin estado, con una herramienta que imita `belo_get_balances`. */
async function startMcpServer(port = 0): Promise<{ server: Server; url: string; initializeCount: () => number }> {
  let initializes = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : undefined;
    if (body?.method === "initialize") initializes += 1;

    const mcp = new McpServer({ name: "belo-falso", version: "0.0.0" });
    mcp.registerTool("belo_get_balances", { description: "saldo falso" }, async () => ({
      content: [{ type: "text", text: JSON.stringify({ data: [{ currencyCode: "COLt", decimals: 0, available: "1" }] }) }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const { port: bound } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${bound}/mcp`, initializeCount: () => initializes };
}

function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

function newCaller(url: string, dir: string): SdkBeloToolCaller {
  const provider = new FileOAuthProvider({
    tokenPath: path.join(dir, "tokens.json"),
    redirectUri: "http://127.0.0.1:3999/oauth/callback",
    clientId: null,
  });
  return new SdkBeloToolCaller(url, provider);
}

test("SdkBeloToolCaller: conecta, devuelve el texto de la herramienta y comparte una sola conexión entre llamadas concurrentes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-sdk-"));
  const mcp = await startMcpServer();
  const caller = newCaller(mcp.url, dir);
  try {
    const [a, b] = await Promise.all([caller.callTool("belo_get_balances", {}), caller.callTool("belo_get_balances", {})]);
    assert.equal(a.isError, false);
    assert.equal(JSON.parse(a.text).data[0].currencyCode, "COLt");
    assert.equal(b.text, a.text);
    assert.equal(mcp.initializeCount(), 1);
  } finally {
    await caller.close();
    await stop(mcp.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SdkBeloToolCaller: tras un corte descarta el cliente y la llamada siguiente reconecta", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-sdk-"));
  let mcp = await startMcpServer();
  const port = Number(new URL(mcp.url).port);
  const caller = newCaller(mcp.url, dir);
  try {
    await caller.callTool("belo_get_balances", {});
    await stop(mcp.server);
    await assert.rejects(caller.callTool("belo_get_balances", {}));

    mcp = await startMcpServer(port);
    const again = await caller.callTool("belo_get_balances", {});
    assert.equal(again.isError, false);
    assert.equal(mcp.initializeCount(), 1);
  } finally {
    await caller.close();
    await stop(mcp.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SdkBeloToolCaller: si no puede conectar, la llamada no sale y lo informa como BeloRequestNotSentError", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bk-sdk-"));
  const mcp = await startMcpServer();
  const url = mcp.url;
  await stop(mcp.server);
  const caller = newCaller(url, dir);
  try {
    await assert.rejects(caller.callTool("belo_confirm_transfer", { transactionId: "x" }), BeloRequestNotSentError);
  } finally {
    await caller.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
