import type { DatabaseSync } from "node:sqlite";
import { BeloRequestNotSentError, type BeloMcpBridge } from "../belo/ports.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import type { CotizacionEjecucion } from "../contracts/types.ts";
import { ExecutionGuardError, HolderMcpOrchestratorGateway, type HolderSessionAuth } from "./ports.ts";
import { DemoP2PAdapter } from "./demo-p2p-adapter.ts";

/** Composición de producción: la demo conserva su presupuesto y usa la guardia común del titular. */
export function createGuardedDemoP2PAdapter(options: {
  db: DatabaseSync; contracts: ContractRegistry; bridge: BeloMcpBridge;
  origin: string; shop: string; maxPayment: number; total: number; ready: () => boolean; clock?: () => Date;
}): DemoP2PAdapter {
  const now = () => (options.clock?.() ?? new Date()).toISOString();
  const session: HolderSessionAuth = {actorTipo:"padre",titularId:"usr_mama_demo",familiaId:"fam_demo_01",billeteraReferenciaId:"kid_santi",permisosOAuth:["Consultar","Operar"]};
  const gateway = new HolderMcpOrchestratorGateway({db:options.db,contracts:options.contracts,allowedBelotags:[options.shop],maxTransferMinorUnits:options.maxPayment,
    bridge:{...options.bridge,
      consultarSaldoTitular: id => options.bridge.consultarSaldoTitular(id),
      cotizarTransferenciaTitular: input => options.bridge.cotizarTransferenciaTitular(input),
      conciliarTransferenciaTitular: ref => options.bridge.conciliarTransferenciaTitular(ref),
      confirmarTransferenciaTitular: async ref => {
        const result=await options.bridge.confirmarTransferenciaTitular(ref);
        // Un éxito sin recibo de comisión sigue incierto también para la guardia común.
        return result.estado==="confirmado" && !result.comision
          ? {...result,estado:"incierto",causa_incertidumbre:"respuesta_ilegible"} : result;
      },
    }});
  const bridge: BeloMcpBridge = {
    consultarSaldoTitular: () => gateway.leerSaldoTitular(session),
    cotizarTransferenciaTitular: input => gateway.cotizarTransferenciaTitular(session,{...input,titular_id:session.titularId}),
    confirmarTransferenciaTitular: async ref => {
      const row=options.db.prepare("SELECT cotizacion FROM demo_p2p_pagos WHERE referencia=? AND aceptada_hash IS NOT NULL").get(ref) as {cotizacion:string}|undefined;
      if(!row)throw new BeloRequestNotSentError("Falta el consentimiento de la cotización.");
      const quote=JSON.parse(row.cotizacion) as CotizacionEjecucion;
      try {
        return await gateway.confirmarTransferenciaTitular(session,{titular_id:session.titularId,referencia_proveedor:ref,belotag_destino:options.shop,monto:quote.monto,comision:quote.comision,aprobada_en:now()},now());
      } catch(error) {
        // Estos códigos se emiten antes de invocar el proveedor. No incluir
        // QUOTE_ALREADY_USED: también puede emitirse después del envío.
        if(error instanceof ExecutionGuardError && ["HOLDER_CONFIRM_UNKNOWN_QUOTE","HOLDER_CONFIRM_QUOTE_EXPIRED","HOLDER_CONFIRM_QUOTE_TERMS_MISMATCH","HOLDER_CONFIRM_FORBIDDEN_ACTOR","HOLDER_CONFIRM_MISSING_OPERATE_SCOPE","HOLDER_CONFIRM_TITULAR_MISMATCH"].includes(error.code))throw new BeloRequestNotSentError("La pasarela del titular rechazó el pago antes del envío; revisá la cotización o pedí una nueva.");
        // Otra transferencia incierta bloquea este confirm antes del envío. Solo es "no enviado" si
        // la propia fila sigue 'cotizada'; si ya está incierta/confirmando pudo haber salido.
        if(error instanceof ExecutionGuardError && error.code==="HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION" &&
          (options.db.prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor=?").get(ref) as {estado:string}|undefined)?.estado==="cotizada")
          throw new BeloRequestNotSentError("Hay otro pago real sin resolver; conciliálo antes de confirmar uno nuevo.");
        throw error;
      }
    },
    conciliarTransferenciaTitular: ref => gateway.conciliarTransferenciaIncierto(session,ref,now()),
  };
  return new DemoP2PAdapter({...options,bridge});
}
