import { openSync, closeSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";

/** Un único proceso para la demo real. Un cierre abrupto exige revisar el bloqueo; no se borra la base. */
export function acquireDemoProcessLock(databasePath: string): () => void {
  const file=`${databasePath}.lock`,value=JSON.stringify({pid:process.pid,instance:randomUUID()});
  let fd:number;
  try{fd=openSync(file,"wx",0o600);}catch{throw new Error("La demo real ya tiene un bloqueo de proceso. Verificá el proceso antes de retirar solo el archivo .lock; nunca borres la base para recuperar el presupuesto.");}
  try{writeFileSync(fd,value);}finally{closeSync(fd);}
  return ()=>{try{if(readFileSync(file,"utf8")===value)unlinkSync(file);}catch{/* Ya liberado o fuera de alcance. */}};
}

/** Los bits POSIX no representan las ACL de Windows; allí el operador verifica NTFS. */
export function assertPrivateDemoMode(mode: number, directory: boolean, platform: NodeJS.Platform = process.platform): void {
  if(platform !== "win32" && (mode & 0o077)!==0)throw new Error(directory
    ? "El directorio de pagos debe tener permisos privados 0700."
    : "La base de pagos debe tener permisos privados 0600.");
}
