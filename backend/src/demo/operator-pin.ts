import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashDemoOperatorPin(pin: string): string {
  if (!/^[0-9]{6,12}$/.test(pin)) throw new Error("El PIN debe tener entre 6 y 12 dígitos.");
  const salt=randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(pin,salt,32).toString("hex")}`;
}
export function validDemoPinHash(value: string): boolean { return /^[a-f0-9]{32}:[a-f0-9]{64}$/.test(value); }
export function createDemoPinVerifier(value: string, clock=()=>Date.now()) {
  if(!validDemoPinHash(value))throw new Error("La ejecución real requiere configurar el PIN privado del titular.");
  let failures=0,lockedUntil=0;
  return (pin:unknown):"ok"|"invalid"|"locked"=>{
    if(clock()<lockedUntil)return "locked";
    if(lockedUntil){failures=0;lockedUntil=0;}
    const [salt,expected]=value.split(":");
    const matches=typeof pin==="string" && /^[0-9]{6,12}$/.test(pin) && timingSafeEqual(scryptSync(pin,salt,32),Buffer.from(expected,"hex"));
    if(matches){failures=0;return "ok";}
    if(++failures>=5)lockedUntil=clock()+5*60000;
    return "invalid";
  };
}
