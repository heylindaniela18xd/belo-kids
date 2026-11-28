import { buildServer } from "./server.ts";

const runtime = buildServer();

await runtime.app.listen({
  host: runtime.config.host,
  port: runtime.config.port,
});

console.log(
  `Belo Kids backend escuchando en http://${runtime.config.host}:${runtime.config.port} (APP_ENV=${runtime.config.appEnv}, BELO_REAL_ENABLED=${runtime.config.beloRealEnabled})`
);
