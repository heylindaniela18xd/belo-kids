import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BeloRequestNotSentError } from "../ports.ts";
import type { FileOAuthProvider } from "./oauth-file-provider.ts";
import type { BeloToolCaller, BeloToolCallResult } from "./tool-result.ts";

/** Debe quedar por debajo de `CONFIRMANDO_STALE_MS` del orquestador (2 min). */
const TOOL_TIMEOUT_MS = 30_000;

export type BeloConnectionStatus =
  | { readonly estado: "conectado" }
  | { readonly estado: "requiere_autorizacion"; readonly url_autorizacion: string };

/**
 * Cliente MCP del backend hacia `BELO_MCP_URL` con OAuth (PKCE, registro dinámico y renovación del token
 * los resuelve el SDK). No declara la capacidad de elicitation: el backend no puede mostrar un prompt del
 * servidor; la aprobación del titular ocurre en Belo Kids y luego en Belo.
 *
 * - Una sola conexión en curso a la vez: llamadas concurrentes esperan la misma promesa.
 * - Tras un error de transporte se descarta el cliente y la próxima llamada reconecta.
 * - Mientras hay un login pendiente, `connect()` devuelve la misma URL y no reemplaza el `state`.
 */
export class SdkBeloToolCaller implements BeloToolCaller {
  private readonly serverUrl: URL;
  private readonly provider: FileOAuthProvider;
  private client: Client | null = null;
  private connecting: Promise<BeloConnectionStatus> | null = null;
  /** Transporte que pidió login y espera el `code` del callback; distinto del transporte conectado. */
  private pendingAuthTransport: StreamableHTTPClientTransport | null = null;
  private pendingAuthUrl: string | null = null;

  constructor(serverUrl: string, provider: FileOAuthProvider) {
    this.serverUrl = new URL(serverUrl);
    this.provider = provider;
  }

  /** Conecta con los tokens guardados o devuelve la URL de login de Belo para el titular. */
  connect(): Promise<BeloConnectionStatus> {
    if (this.client) {
      return Promise.resolve({ estado: "conectado" });
    }
    if (this.pendingAuthTransport && this.pendingAuthUrl) {
      return Promise.resolve({ estado: "requiere_autorizacion", url_autorizacion: this.pendingAuthUrl });
    }
    if (!this.connecting) {
      this.connecting = this.openConnection().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  private async openConnection(): Promise<BeloConnectionStatus> {
    const transport = new StreamableHTTPClientTransport(this.serverUrl, { authProvider: this.provider });
    const client = new Client({ name: "belo-kids-backend", version: "0.1.0" }, { capabilities: {} });
    try {
      await client.connect(transport);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        const url = this.provider.takeAuthorizationUrl();
        if (!url) {
          throw error;
        }
        this.pendingAuthTransport = transport;
        this.pendingAuthUrl = url.toString();
        return { estado: "requiere_autorizacion", url_autorizacion: this.pendingAuthUrl };
      }
      throw error;
    }
    this.client = client;
    return { estado: "conectado" };
  }

  /** Completa el login con el `code` del callback OAuth y conecta. */
  async finishAuthorization(code: string, state: string | undefined): Promise<void> {
    // El navegador puede repetir el callback: si la primera llamada ya conectó, la repetición no es un error.
    if (this.client && !this.pendingAuthTransport) {
      return;
    }
    if (!this.provider.consumeState(state)) {
      throw new Error("El parámetro state del callback OAuth no coincide.");
    }
    const pending = this.pendingAuthTransport;
    if (!pending) {
      throw new Error("No hay una autorización pendiente con Belo.");
    }
    this.pendingAuthTransport = null;
    this.pendingAuthUrl = null;
    await pending.finishAuth(code);
    const status = await this.connect();
    if (status.estado !== "conectado") {
      throw new Error("Belo pidió autorizar de nuevo después del callback.");
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<BeloToolCallResult> {
    if (!this.client) {
      let status: BeloConnectionStatus;
      try {
        status = await this.connect();
      } catch (error) {
        throw new BeloRequestNotSentError(`No se pudo conectar con Belo: ${(error as Error).name}.`);
      }
      if (status.estado !== "conectado") {
        throw new BeloRequestNotSentError("Belo no está conectado: el titular debe autorizar la conexión.");
      }
    }
    const client = this.client!;
    let result: Awaited<ReturnType<Client["callTool"]>>;
    try {
      result = await client.callTool({ name, arguments: args }, undefined, { timeout: TOOL_TIMEOUT_MS });
    } catch (error) {
      // La llamada pudo haber llegado: el error se propaga (el puente decide si queda incierto) y la
      // próxima llamada abre una conexión nueva.
      if (this.client === client) {
        this.client = null;
        await client.close().catch(() => undefined);
      }
      throw error;
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .filter((block): block is { type: "text"; text: string } => block?.type === "text")
      .map((block) => block.text)
      .join("\n");
    return { isError: result.isError === true, text };
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.close();
  }
}
