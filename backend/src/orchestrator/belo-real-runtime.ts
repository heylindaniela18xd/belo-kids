import { randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { FileOAuthProvider } from "../belo/mcp-real/oauth-file-provider.ts";
import { RealBeloMcpBridge } from "../belo/mcp-real/real-bridge.ts";
import { SdkBeloToolCaller } from "../belo/mcp-real/sdk-tool-caller.ts";
import type { BeloToolCaller } from "../belo/mcp-real/tool-result.ts";
import type { BackendEnvConfig } from "../config/env.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import { HolderMcpOrchestratorGateway } from "./ports.ts";

/** Puente real con Belo armado por el orquestador, único dueño de la frontera `belo/` (D1). */
export interface BeloRealRuntime {
  /** Pasarela del titular: sesión, lista permitida, tope y estado propio antes de llamar al puente. */
  readonly gateway: HolderMcpOrchestratorGateway;
  /** Ruta de conexión con su clave de un solo arranque, para mostrarla en la consola local. */
  readonly connectionPath: string;
  close(): Promise<void>;
}

export interface BeloRealRuntimeDeps {
  readonly db: DatabaseSync;
  readonly contracts: ContractRegistry;
  /** Solo para pruebas: reemplaza el cliente MCP real. */
  readonly callerOverride?: BeloToolCaller & Pick<SdkBeloToolCaller, "connect" | "finishAuthorization" | "close">;
  /** Solo para pruebas: clave fija de la ruta de conexión. */
  readonly connectionKeyOverride?: string;
}

/**
 * Arma el puente real, la pasarela del titular y las rutas de conexión con Belo. Solo se llama con
 * `BELO_REAL_ENABLED=true`, cuya configuración local (host 127.0.0.1, redirect loopback, token fuera del repo,
 * lista permitida y tope) ya validó `loadEnvConfig`.
 *
 * Rutas:
 * - `GET /belo/conexion?clave=<clave>` conecta con los tokens guardados o devuelve la URL de login de Belo.
 *   La clave es aleatoria por arranque y solo se imprime en la consola local: hasta que exista la sesión del
 *   titular, es lo que impide que otro proceso del equipo inicie la conexión.
 * - El callback OAuth (ruta de `BELO_OAUTH_REDIRECT_URI`) completa el login; lo protege el `state`.
 *
 * Las operaciones con dinero no tienen ruta HTTP todavía: se exponen solo por `gateway`, que exige la sesión
 * del titular (`HolderSessionAuth`).
 */
export function buildBeloRealRuntime(
  app: FastifyInstance,
  config: BackendEnvConfig,
  deps: BeloRealRuntimeDeps
): BeloRealRuntime {
  const caller =
    deps.callerOverride ??
    new SdkBeloToolCaller(
      config.beloMcpUrl!,
      new FileOAuthProvider({
        tokenPath: config.beloTokenPath!,
        redirectUri: config.beloOauthRedirectUri!,
        clientId: config.beloOauthClientId,
      })
    );
  const bridge = new RealBeloMcpBridge({ caller });
  const gateway = new HolderMcpOrchestratorGateway({
    bridge,
    db: deps.db,
    contracts: deps.contracts,
    allowedBelotags: config.beloAllowedBelotags,
    maxTransferMinorUnits: config.beloMaxTransferMinorUnits!,
  });

  const connectionKey = deps.connectionKeyOverride ?? randomBytes(24).toString("hex");
  const expectedKey = Buffer.from(connectionKey);
  app.get<{ Querystring: { clave?: string } }>("/belo/conexion", async (request, reply) => {
    const received = Buffer.from(request.query.clave ?? "");
    if (received.length !== expectedKey.length || !timingSafeEqual(received, expectedKey)) {
      return reply.code(401).send({ estado: "no_autorizado" });
    }
    return caller.connect();
  });

  const callbackPath = new URL(config.beloOauthRedirectUri!).pathname;
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    callbackPath,
    async (request, reply) => {
      const { code, state, error } = request.query;
      if (error || !code) {
        return reply.code(400).type("text/plain; charset=utf-8").send("Belo no autorizó la conexión.");
      }
      try {
        await caller.finishAuthorization(code, state);
      } catch (callbackError) {
        // Solo la clase del error: el mensaje del proveedor puede traer datos de la cuenta.
        console.error(`Callback OAuth de Belo falló (${(callbackError as Error)?.name ?? "Error"}).`);
        return reply.code(400).type("text/plain; charset=utf-8").send("No se pudo completar la conexión con Belo.");
      }
      return reply.type("text/plain; charset=utf-8").send("Belo quedó conectado. Puedes cerrar esta ventana.");
    }
  );

  return {
    gateway,
    connectionPath: `/belo/conexion?clave=${connectionKey}`,
    close: () => caller.close(),
  };
}
