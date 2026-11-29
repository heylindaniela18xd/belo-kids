import type { FastifyInstance, FastifyRequest } from "fastify";
import { loadEnvConfig, type BackendEnvConfig } from "../config/env.ts";
import { FileOAuthProvider } from "../belo/mcp-real/oauth-file-provider.ts";
import { SdkBeloToolCaller } from "../belo/mcp-real/sdk-tool-caller.ts";
import { RealBeloMcpBridge } from "../belo/mcp-real/real-bridge.ts";
import type { BeloToolCaller, BeloToolCallResult } from "../belo/mcp-real/tool-result.ts";

export type DemoBalanceCaller = Pick<SdkBeloToolCaller, "connect" | "finishAuthorization" | "close"> & BeloToolCaller;
type Account = "origen" | "tienda";
const ACCOUNTS = ["origen", "tienda"] as const;
const PREFIX = "/api/v1/demo/belo";

/** Panel del operador local: lectura de dos cuentas, sin interfaz para ejecutar pagos. */
export function registerDemoBalances(app: FastifyInstance, options: {
  raw: Record<string, string | undefined>; config: BackendEnvConfig; repoRoot: string;
  isTitular: (request: FastifyRequest) => boolean;
  callers?: Record<Account, DemoBalanceCaller>;
}) {
  const { raw, config } = options;
  const flag = raw.BELO_DEMO_BALANCES_ENABLED ?? "false";
  if (!["true", "false"].includes(flag)) throw new Error("BELO_DEMO_BALANCES_ENABLED debe ser true o false.");
  const enabled = flag === "true";
  const executionFlag = raw.BELO_DEMO_EXECUTION_ENABLED ?? "false";
  if (!["true","false"].includes(executionFlag) || (executionFlag === "true" && !enabled)) throw new Error("La ejecución de demo requiere el panel local configurado.");
  const executionEnabled = executionFlag === "true";
  let bindingConfirmed = false;
  // La confirmación de cuentas vence: el refresco de saldos del servidor no puede mantener
  // abierta la ejecución real sin un titular presente que vuelva a confirmar.
  let bindingConfirmedAt = 0;
  const BINDING_TTL_MS = 30 * 60_000;
  let budgetReader: (() => unknown) | null = null;
  const clients = new Map<Account, DemoBalanceCaller>();
  const accounts = new Map<Account, { belotag: string; connected: boolean; balances: unknown[]; updated: string | null; pending?: Promise<void>; error: boolean }>();
  let perPayment = 0, total = 0;
  if (enabled) {
    if (config.appEnv !== "local" || config.host !== "127.0.0.1") throw new Error("El panel real exige APP_ENV=local y HOST=127.0.0.1.");
    perPayment = Number(raw.BELO_DEMO_MAX_PAYMENT_COP);
    total = Number(raw.BELO_DEMO_TOTAL_COP);
    if (!Number.isSafeInteger(perPayment) || !Number.isSafeInteger(total) || perPayment < 1 || total < perPayment) throw new Error("Definí topes COP enteros positivos; el total no puede ser menor al tope por pago.");
    for (const account of ACCOUNTS) {
      const key = account === "origen" ? "ORIGIN" : "SHOP";
      const belotag = (raw[`BELO_DEMO_${key}_BELOTAG`] ?? "").replace(/^@/, "");
      const baseTokenPath = raw[`BELO_DEMO_${key}_TOKEN_PATH`];
      const tokenPath = baseTokenPath && executionEnabled && account === "origen" ? `${baseTokenPath}.operar` : baseTokenPath;
      if (!/^[A-Za-z0-9_]{3,64}$/.test(belotag)) throw new Error(`Falta un belotag válido para ${account}.`);
      const redirect = `http://127.0.0.1:${config.port}/belo/demo/callback/${account}`;
      // Reutiliza la validación de host, rutas privadas, symlinks y permisos del puente vigente.
      loadEnvConfig({ ...raw, BELO_PROVIDER: "mock", BELO_REAL_ENABLED: "true", BELO_MCP_URL: "https://b2b.belo.app/mcp",
        BELO_OAUTH_REDIRECT_URI: redirect, BELO_TOKEN_PATH: tokenPath, BELO_ALLOWED_BELOTAGS: belotag,
        BELO_MAX_TRANSFER_MINOR_UNITS: String(perPayment) }, options.repoRoot);
      accounts.set(account, { belotag, connected: false, balances: [], updated: null, error: false });
      clients.set(account, options.callers?.[account] ?? new SdkBeloToolCaller("https://b2b.belo.app/mcp", new FileOAuthProvider({
        tokenPath: tokenPath!, redirectUri: redirect, clientId: raw.BELO_OAUTH_CLIENT_ID ?? null, readOnly: !(executionEnabled && account === "origen"),
      })));
    }
    if (accounts.get("origen")!.belotag.toLowerCase() === accounts.get("tienda")!.belotag.toLowerCase() || raw.BELO_DEMO_ORIGIN_TOKEN_PATH === raw.BELO_DEMO_SHOP_TOKEN_PATH) throw new Error("La demo requiere cuentas y archivos OAuth distintos.");
  }

  function trusted(request: FastifyRequest) {
    const origin = request.headers.origin;
    return request.headers["sec-fetch-site"] !== "cross-site" && (!origin || [
      `http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`,
    ].includes(origin));
  }
  async function read(account: Account) {
    const item = accounts.get(account)!;
    if (!item.connected || (item.updated && Date.now() - Date.parse(item.updated) < 10_000)) return;
    if (item.pending) return item.pending;
    const client = clients.get(account)!;
    // Este llamador no permite alcanzar cotización, confirmación ni ninguna otra herramienta.
    const readOnly: BeloToolCaller = { callTool: (name: string, args: Record<string, unknown>): Promise<BeloToolCallResult> => {
      if (name !== "belo_get_balances") throw new Error("El panel solo permite consultar saldos.");
      return client.callTool(name, args);
    } };
    item.pending = (async () => {
      try {
        const result = await new RealBeloMcpBridge({ caller: readOnly }).consultarSaldoTitular(item.belotag);
        item.balances = result.saldos.map(value => ({ currency: value.currency, amount: value.amount_decimal, decimals: value.decimals }));
        item.updated = result.consultado_en; item.error = false;
      } catch { item.error = true; item.balances = []; item.updated = null; }
      finally { delete item.pending; }
    })();
    return item.pending;
  }

  app.get(`${PREFIX}/estado`, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!enabled) return { enabled: false };
    if (!trusted(request) || !options.isTitular(request)) return reply.code(403).send({ error: "Solo el titular local puede ver este panel." });
    await Promise.all(ACCOUNTS.map(read));
    return { enabled: true, execution_enabled: executionEnabled, account_binding_confirmed: bindingConfirmed && Date.now() - bindingConfirmedAt < BINDING_TTL_MS, ready: ready(), budget: budgetReader?.() ?? null, currency: "COP", max_payment: perPayment, total_limit: total,
      accounts: ACCOUNTS.map(id => ({ id, ...accounts.get(id), pending: undefined, identity_verified: false })) };
  });
  app.post<{ Params: { account: string } }>(`${PREFIX}/cuentas/:account/conectar`, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!enabled) return reply.code(404).send({ error: "Panel no configurado." });
    if (!trusted(request) || request.headers["x-belo-demo"] !== "1" || !options.isTitular(request)) return reply.code(403).send({ error: "Conexión no autorizada." });
    const id = request.params.account as Account;
    if (!ACCOUNTS.includes(id)) return reply.code(404).send({ error: "Cuenta no encontrada." });
    try {
      bindingConfirmed = false;
      const result = await clients.get(id)!.connect();
      accounts.get(id)!.connected = result.estado === "conectado";
      accounts.get(id)!.error = false;
      return result;
    } catch { return reply.code(502).send({ error: "No se pudo iniciar la conexión con Belo." }); }
  });
  function recentBalances() { return ACCOUNTS.every(id=>{const item=accounts.get(id);return item?.connected===true && item.updated!==null && Date.now()-Date.parse(item.updated)<60000 && item.balances.some(balance=>["COLt","COP"].includes((balance as {currency:string}).currency));}); }
  function ready() { return executionEnabled && bindingConfirmed && Date.now() - bindingConfirmedAt < BINDING_TTL_MS && recentBalances(); }
  // Con pagos reales habilitados, el servidor mantiene frescos los saldos de ambas cuentas
  // conectadas: ready() no depende de que la pestaña del panel esté abierta o visible.
  const balanceRefresh = executionEnabled ? setInterval(() => {
    if (!bindingConfirmed || Date.now() - bindingConfirmedAt >= BINDING_TTL_MS) return;
    void Promise.all(ACCOUNTS.map(read)).catch(() => {});
  }, 20_000) : null;
  balanceRefresh?.unref();
  app.post<{ Body: { origin?: string; shop?: string; identity_ack?: boolean } }>(`${PREFIX}/confirmar-cuentas`, async (request,reply)=>{
    if(!executionEnabled||!trusted(request)||request.headers["x-belo-demo"]!=="1"||!options.isTitular(request))return reply.code(403).send({error:"Solo el titular local puede confirmar las cuentas."});
    if(!recentBalances()||request.body?.identity_ack!==true||request.body?.origin!==accounts.get("origen")?.belotag||request.body?.shop!==accounts.get("tienda")?.belotag)return reply.code(409).send({error:"Conectá ambas cuentas y verificá los belotags autorizados."});
    bindingConfirmed=true;bindingConfirmedAt=Date.now();return {confirmed:true};
  });
  if (enabled) for (const id of ACCOUNTS) {
    app.get<{ Querystring: { code?: string; state?: string } }>(`/belo/demo/callback/${id}`, async (request, reply) => {
      reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
      if (!request.query.code) return reply.code(400).type("text/plain").send("Belo no autorizó la conexión.");
      try {
        bindingConfirmed = false;
        await clients.get(id)!.finishAuthorization(request.query.code, request.query.state);
        accounts.get(id)!.connected = true;
        return reply.type("text/html").send('<!doctype html><meta name="referrer" content="no-referrer"><title>Belo conectado</title><p>Cuenta conectada para consultar saldos. Podés cerrar esta ventana y volver a la demo.</p>');
      } catch { return reply.code(400).type("text/plain").send("No se pudo completar la autorización con Belo."); }
    });
  }
  return {
    executionEnabled,
    paymentContext: executionEnabled ? { origin: accounts.get("origen")!.belotag, shop: accounts.get("tienda")!.belotag, maxPayment: perPayment, total,
      bridge: new RealBeloMcpBridge({caller:clients.get("origen")!}), ready } : null,
    attachBudget: (reader: () => unknown) => { budgetReader=reader; },
    trusted,
    close: async () => { if (balanceRefresh) clearInterval(balanceRefresh); await Promise.all([...clients.values()].map(client => client.close())); } };
}
