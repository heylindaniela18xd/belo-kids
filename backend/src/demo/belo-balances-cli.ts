import { buildServer } from "../server.ts";
import { seedDemoDatabase } from "../db/demo-reset.ts";

// Las billeteras Kids siguen siendo de prueba; las lecturas OAuth se guardan aparte.
// No hay ruta ni adaptador de ejecución real en este proceso de consulta.
if (process.env.BELO_REAL_ENABLED === "true" || process.env.BELO_PROVIDER === "real") {
  throw new Error("Este arranque solo permite consultar saldos; desactivá la ejecución real.");
}
const runtime = buildServer({ sqlitePathOverride: ":memory:" });
seedDemoDatabase(runtime.db, runtime.contracts);
await runtime.app.listen({ host: runtime.config.host, port: runtime.config.port });
console.log(`Panel local de consulta: http://127.0.0.1:${runtime.config.port}/kids?belo_demo=1`);
process.on("SIGTERM", () => { void runtime.close(); });
process.on("SIGINT", () => { void runtime.close(); });
