import { loadEnvConfig } from "../config/env.ts";
import { resetDemoDatabaseFile } from "./demo-reset.ts";

const config = loadEnvConfig(process.env, process.cwd());
const summary = resetDemoDatabaseFile(config.demoDbPath, process.cwd());

console.log(
  `OK demo:reset completado en ${config.demoDbPath} -> familia=${summary.familiaId}, billetera=${summary.billeteraId}, disponible=${summary.disponibleUnidadesMenores}, meta_bici=${summary.ahorradoEnMetasUnidadesMenores}, limite_semanal=${summary.limiteSemanalUnidadesMenores}`
);
