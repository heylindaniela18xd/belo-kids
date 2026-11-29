import type { FastifyInstance } from "fastify";
import { FileOAuthProvider } from "../belo/mcp-real/oauth-file-provider.ts";
import { RealBeloMcpBridge } from "../belo/mcp-real/real-bridge.ts";
import { SdkBeloToolCaller } from "../belo/mcp-real/sdk-tool-caller.ts";
import type { BackendEnvConfig } from "../config/env.ts";

/** Puente real con Belo armado por el orquestador, único dueño de la frontera `belo/` (D1). */
export interface BeloRealRuntime {
  readonly bridge: RealBeloMcpBridge;
  close(): Promise<void>;
}

/**
 * Arma el puente real y registra la conexión del titular con Belo: `GET /belo/conexion` conecta con los
 * tokens guardados o devuelve la URL de login de Belo; el callback OAuth (ruta de
 * `BELO_OAUTH_REDIRECT_URI`) completa el login. Solo se llama con `BELO_REAL_ENABLED=true`, cuya
 * configuración local ya validó `loadEnvConfig`.
 */
export function buildBeloRealRuntime(app: FastifyInstance, config: BackendEnvConfig): BeloRealRuntime {
  const provider = new FileOAuthProvider({
    tokenPath: config.beloTokenPath!,
    redirectUri: config.beloOauthRedirectUri!,
    clientId: config.beloOauthClientId,
  });
  const caller = new SdkBeloToolCaller(config.beloMcpUrl!, provider);

  app.get("/belo/conexion", async () => caller.connect());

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

  return { bridge: new RealBeloMcpBridge({ caller }), close: () => caller.close() };
}
