import { buildServer } from "../server.ts";
import { seedDemoDatabase } from "../db/demo-reset.ts";
import { seedCopPaymentDemo } from "./cop-seed.ts";
import { acquireDemoProcessLock } from "./process-lock.ts";
import { mkdirSync, openSync, closeSync, statSync } from "node:fs";
import path from "node:path";
import { isPathInsideRepo } from "../config/env.ts";

if(process.env.BELO_REAL_ENABLED==="true" || process.env.BELO_PROVIDER==="real") throw new Error("Esta demo usa su pasarela limitada; no habilites además el puente general.");
const execution=process.env.BELO_DEMO_EXECUTION_ENABLED==="true";
if(execution)process.umask(0o077); // También protege los auxiliares SQLite WAL/SHM.
let release: (()=>void) | undefined;
process.on("exit",()=>release?.());
if(execution){
  const file=process.env.DEMO_DB_PATH;
  if(!file || !path.isAbsolute(file) || isPathInsideRepo(file,process.cwd()))throw new Error("La demo real requiere DEMO_DB_PATH absoluto y privado fuera del repo.");
  mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  if((statSync(path.dirname(file)).mode & 0o077)!==0)throw new Error("El directorio de pagos debe tener permisos privados0700.");
  try{const fd=openSync(file,"wx",0o600);closeSync(fd);}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
  if((statSync(file).mode & 0o077)!==0)throw new Error("La base de pagos debe tener permisos privados0600.");
  release=acquireDemoProcessLock(file);
}
const runtime=buildServer({sqlitePathOverride:execution?undefined:":memory:",demoExecutionLockHeld:execution});
if(execution)seedCopPaymentDemo(runtime.db,runtime.contracts,Number(process.env.BELO_DEMO_TOTAL_COP));
else seedDemoDatabase(runtime.db,runtime.contracts);
await runtime.app.listen({host:runtime.config.host,port:runtime.config.port});
console.log(`Demo local Belo: http://127.0.0.1:${runtime.config.port}/kids?belo_demo=1`);
let closing: Promise<void> | undefined;
const close=()=>{closing??=runtime.close().finally(()=>release?.());void closing;};
process.on("SIGTERM",close);
process.on("SIGINT",close);
