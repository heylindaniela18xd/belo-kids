import { loadEnvConfig, resolveRepoRootFromModuleDir } from "../config/env.ts";
import { resetDemoDatabaseFile } from "./demo-reset.ts";

const repoRoot = resolveRepoRootFromModuleDir(import.meta.dirname);
const config = loadEnvConfig(process.env, repoRoot);
const summary = resetDemoDatabaseFile(config.demoDbPath, repoRoot);

console.log(
  `OK demo:reset completado en ${config.demoDbPath} -> familia=${summary.familiaId}, billetera=${summary.billeteraId}, disponible=${summary.disponibleUnidadesMenores}, meta_bici=${summary.ahorradoEnMetasUnidadesMenores}, limite_semanal=${summary.limiteSemanalUnidadesMenores}, movimientos=${summary.historialMovimientos}`
);
