import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256Hex, type ContractRegistry } from "../contracts/registry.ts";
import type { ConsultaReferencia, CotizacionEjecucion, RespuestaConsulta, ResultadoEjecucion, ResultadoTarjeta, SolicitudEjecucion, SolicitudTarjeta } from "../contracts/types.ts";
import { BeloRequestNotSentError, type BeloAdapter, type BeloMcpBridge } from "../belo/ports.ts";
import { withImmediateTransaction } from "../db/sqlite.ts";

interface PaymentRow { clave: string; propuesta: string; billetera: string; firma: string; referencia: string | null; cotizacion: string | null; estado: string; debito_cop: number; comprometido: number; aceptada_hash: string | null; resultado: string | null; enlace: string | null; expira: string | null }

/** Adaptación P2P COP de la demo autorizada: nunca ejecuta compras/tarjetas ni reenvía un confirm. */
export class DemoP2PAdapter implements BeloAdapter {
  readonly mode = "real" as const;
  readonly requiresQuoteApproval = true;
  private readonly confirming = new Set<string>();
  private readonly quoting = new Set<string>();
  constructor(private readonly options: { db: DatabaseSync; contracts: ContractRegistry; bridge: BeloMcpBridge;
    origin: string; shop: string; maxPayment: number; total: number; ready: () => boolean; clock?: () => Date }) {
    if(!Number.isSafeInteger(options.maxPayment)||!Number.isSafeInteger(options.total)||options.maxPayment<1||options.total<options.maxPayment)throw new Error("Presupuesto COP inválido.");
    options.db.exec(`CREATE TABLE IF NOT EXISTS demo_p2p_config (id INTEGER PRIMARY KEY CHECK(id=1), firma TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS demo_p2p_pagos (clave TEXT PRIMARY KEY, propuesta TEXT NOT NULL UNIQUE, billetera TEXT NOT NULL,
      firma TEXT NOT NULL, referencia TEXT UNIQUE, cotizacion TEXT, estado TEXT NOT NULL, debito_cop INTEGER NOT NULL CHECK(debito_cop>=0),
      comprometido INTEGER NOT NULL DEFAULT 0, aceptada_hash TEXT, aceptada_por TEXT, resultado TEXT, enlace TEXT, expira TEXT, proveedor_json TEXT);`);
    const signature = sha256Hex(canonicalJson({ origin: options.origin, shop: options.shop, maxPayment: options.maxPayment, total: options.total }));
    withImmediateTransaction(options.db, () => {
      const previous = options.db.prepare("SELECT firma FROM demo_p2p_config WHERE id=1").get() as { firma: string } | undefined;
      if (previous && previous.firma !== signature) throw new Error("La configuración financiera no coincide con la demo persistida; no se reinicia su presupuesto.");
      options.db.prepare("INSERT OR IGNORE INTO demo_p2p_config(id,firma) VALUES(1,?)").run(signature);
    });
    // Un consentimiento local que nunca llegó a confirmar no se recupera tras un reinicio.
    options.db.prepare("UPDATE demo_p2p_pagos SET aceptada_hash=NULL,aceptada_por=NULL WHERE comprometido=0").run();
  }
  private now() { return (this.options.clock?.() ?? new Date()).toISOString(); }
  private get(key: string) { return this.options.db.prepare("SELECT * FROM demo_p2p_pagos WHERE clave=?").get(key) as unknown as PaymentRow | undefined; }
  budget() {
    this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='vencida' WHERE comprometido=0 AND estado IN ('cotizando','cotizada') AND julianday(expira)<=julianday(?)").run(this.now());
    return this.budgetSnapshot();
  }
  private budgetSnapshot() {
    const row = this.options.db.prepare("SELECT COALESCE(SUM(CASE WHEN comprometido=1 AND estado NOT IN ('rechazado','encontrada_rechazada') THEN debito_cop ELSE 0 END),0) AS comprometido, COALESCE(SUM(CASE WHEN comprometido=0 AND estado IN ('cotizando','cotizada') THEN debito_cop ELSE 0 END),0) AS reservado FROM demo_p2p_pagos").get() as { comprometido: number; reservado: number };
    return { total: this.options.total, committed: row.comprometido, reserved: row.reservado, available: Math.max(0,this.options.total-row.comprometido-row.reservado), currency: "COP" };
  }
  detail(proposal: string) {
    const row = this.options.db.prepare("SELECT * FROM demo_p2p_pagos WHERE propuesta=?").get(proposal) as unknown as PaymentRow | undefined;
    return row ? { quote_hash: row.cotizacion ? sha256Hex(canonicalJson(JSON.parse(row.cotizacion))) : null, approval_url: row.enlace,
      failure: row.estado === "limite_con_comision" ? "El importe más la comisión supera el límite por pago o el presupuesto disponible. Pedí un importe menor." : null,
      status: row.estado, committed: row.comprometido === 1 && row.estado !== "rechazado" && row.estado !== "encontrada_rechazada", origin: this.options.origin, destination: this.options.shop } : null;
  }
  aprobacionCotizacionPendiente(proposal:string) {
    return Boolean((this.options.db.prepare("SELECT aceptada_hash FROM demo_p2p_pagos WHERE propuesta=?").get(proposal) as {aceptada_hash:string|null}|undefined)?.aceptada_hash);
  }
  limpiarAprobacionCotizacion(proposal:string) {
    this.options.db.prepare("UPDATE demo_p2p_pagos SET aceptada_hash=NULL,aceptada_por=NULL WHERE propuesta=? AND comprometido=0").run(proposal);
  }
  confirmacionRealEnCurso(proposal:string){return this.confirming.has(proposal);}
  cotizacionRealEnCurso(proposal:string){return this.quoting.has(proposal);}
  cancelarCotizacionNoEnviada(proposal:string){this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='cancelada',aceptada_hash=NULL WHERE propuesta=? AND comprometido=0").run(proposal);}
  confirmacionRealEnviada(proposal: string) {
    const row = this.options.db.prepare("SELECT comprometido FROM demo_p2p_pagos WHERE propuesta=?").get(proposal) as { comprometido: number } | undefined;
    return row?.comprometido === 1;
  }
  registrarAprobacionCotizacion(proposal: string, reference: string, hash: string, actor: string) {
    const row = this.options.db.prepare("SELECT * FROM demo_p2p_pagos WHERE propuesta=?").get(proposal) as unknown as PaymentRow | undefined;
    if (!row?.cotizacion || row.estado !== "cotizada" || !row.expira || Date.parse(row.expira)<=Date.parse(this.now()) || row.referencia !== reference || sha256Hex(canonicalJson(JSON.parse(row.cotizacion))) !== hash) throw new BeloRequestNotSentError("La cotización cambió, fue cancelada o venció; pedí una nueva. No se envió ningún pago a Belo.");
    return this.options.db.prepare("UPDATE demo_p2p_pagos SET aceptada_hash=?,aceptada_por=? WHERE clave=? AND aceptada_hash IS NULL").run(hash,actor,row.clave).changes===1;
  }
  private reject(request: SolicitudEjecucion, reason: ResultadoEjecucion["motivo_rechazo"] = "operacion_invalida"): ResultadoEjecucion {
    return { schema_version: "1.1.0", tipo_mensaje: "resultado_ejecucion", clave_idempotencia: request.clave_idempotencia, propuesta_id: request.propuesta_id,
      resultado: "rechazado", referencia_proveedor: request.referencia_proveedor ?? null, motivo_rechazo: reason, causa_incertidumbre: null, reintentable: false, recibido_en: this.now() };
  }
  async ejecutar(request: SolicitudEjecucion): Promise<CotizacionEjecucion | ResultadoEjecucion> {
    this.options.contracts.assertValid("ejecucion",request);
    if (request.operacion !== "transferir" || request.billetera_id !== "kid_santi" || request.contraparte?.contacto_id !== "demo_shop" || request.monto.moneda !== "COP" || request.monto.exponente !== 0 || request.monto.unidades_menores<1 || request.monto.unidades_menores>this.options.maxPayment) return this.reject(request);
    const signature = sha256Hex(canonicalJson({ proposal: request.propuesta_id, wallet: request.billetera_id, amount: request.monto, contact: request.contraparte }));
    let row = this.get(request.clave_idempotencia);
    if (row && row.firma !== signature) return this.reject(request);
    if (request.fase === "cotizar") {
      if (row) {
        if (row.cotizacion && row.estado === "cotizada" && row.expira && Date.parse(row.expira)>Date.parse(this.now())) return JSON.parse(row.cotizacion) as CotizacionEjecucion;
        throw new BeloRequestNotSentError("La cotización anterior venció o falló; creá un pedido nuevo para recotizar.");
      }
      if (!this.options.ready()) throw new BeloRequestNotSentError("Conectá y confirmá las cuentas de la demo antes de solicitar un pago.");
      const reserved = withImmediateTransaction(this.options.db, () => {
        if (request.monto.unidades_menores > this.budget().available) return false;
        this.options.db.prepare("INSERT INTO demo_p2p_pagos(clave,propuesta,billetera,firma,estado,debito_cop,expira) VALUES(?,?,?,?,'cotizando',?,?)").run(request.clave_idempotencia,request.propuesta_id,request.billetera_id,signature,request.monto.unidades_menores,new Date(Date.parse(this.now())+120000).toISOString());
        return true;
      });
      if (!reserved) return this.reject(request,"limite_proveedor");
      this.quoting.add(request.propuesta_id);
      let feeExceedsLimit = false;
      try {
        const quote = await this.options.bridge.cotizarTransferenciaTitular({ titular_id: this.options.origin, belotag_destino: this.options.shop, monto: request.monto, solicitada_en: this.now() });
        const fee = quote.comision;
        if (!fee || fee.moneda!=="COP" || fee.exponente!==0 || !Number.isSafeInteger(fee.unidades_menores) || fee.unidades_menores<0 || canonicalJson(quote.monto)!==canonicalJson(request.monto) || quote.belotag_destino!==this.options.shop || Date.parse(quote.expira_en)<=Date.parse(this.now())) throw new Error("Cotización incompleta o distinta.");
        const expires = new Date(quote.expira_en).toISOString();
        const debit = request.monto.unidades_menores+fee.unidades_menores;
        const rate = quote.exchange_rate;
        const noConversion = rate === null || rate === 1 || (typeof rate === "string" && /^1(?:\.0+)?$/.test(rate));
        if(!noConversion || quote.debits?.length !== 1 || quote.debits[0].moneda!=="COP" || quote.debits[0].exponente!==0 || quote.debits[0].unidades_menores!==debit)throw new Error("La cotización requiere conversión u otros débitos no autorizados.");
        const output: CotizacionEjecucion = { schema_version:"1.1.0",tipo_mensaje:"cotizacion",clave_idempotencia:request.clave_idempotencia,propuesta_id:request.propuesta_id,referencia_proveedor:quote.referencia_proveedor,monto:quote.monto,comision:fee,debits:[...quote.debits],expira_en:expires,recibido_en:quote.recibido_en };
        this.options.contracts.assertValid("ejecucion",output);
        withImmediateTransaction(this.options.db,()=>{
          if(this.get(request.clave_idempotencia)?.estado!=="cotizando")throw new Error("La cotización quedó vencida o cancelada.");
          if (!Number.isSafeInteger(debit) || debit>this.options.maxPayment || fee.unidades_menores>this.budgetSnapshot().available) { feeExceedsLimit = true; throw new Error("La comisión excede el presupuesto autorizado."); }
          this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='cotizada',referencia=?,cotizacion=?,debito_cop=?,expira=?,proveedor_json=? WHERE clave=?").run(quote.referencia_proveedor,JSON.stringify(output),debit,expires,JSON.stringify(quote.provider_payload??{}),request.clave_idempotencia);
        });
        return output;
      } catch {
        this.options.db.prepare("UPDATE demo_p2p_pagos SET estado=? WHERE clave=? AND comprometido=0").run(feeExceedsLimit ? "limite_con_comision" : "fallo_cotizacion",request.clave_idempotencia);
        throw new BeloRequestNotSentError(feeExceedsLimit ? "El importe más la comisión supera el límite por pago o el presupuesto disponible; pedí un importe menor." : "No se obtuvo una cotización válida dentro del presupuesto; no se confirmó ningún pago.");
      } finally { this.quoting.delete(request.propuesta_id); }
    }
    row=this.get(request.clave_idempotencia);
    if (!row?.cotizacion || row.referencia!==request.referencia_proveedor) return this.reject(request);
    if (row.resultado) return JSON.parse(row.resultado) as ResultadoEjecucion;
    const quote=JSON.parse(row.cotizacion) as CotizacionEjecucion;
    if (row.comprometido) return { ...this.reject(request),resultado:"incierto",motivo_rechazo:null,causa_incertidumbre:"conexion_cortada" };
    if (row.aceptada_hash!==sha256Hex(canonicalJson(quote)) || row.estado!=="cotizada" || Date.parse(quote.expira_en)<=Date.parse(this.now()) || !this.options.ready()) throw new BeloRequestNotSentError("Falta aprobar la cotización vigente o reconectar las cuentas.");
    const claimed=withImmediateTransaction(this.options.db,()=>this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='confirmando',comprometido=1 WHERE clave=? AND estado='cotizada' AND comprometido=0").run(row!.clave).changes===1);
    if (!claimed) return { ...this.reject(request),resultado:"incierto",motivo_rechazo:null,causa_incertidumbre:"conexion_cortada" };
    this.confirming.add(request.propuesta_id);
    try {
      const result=await this.options.bridge.confirmarTransferenciaTitular(row.referencia!);
      if(result.estado==="confirmado" && !result.comision)throw new Error("Falta el recibo de comisión; conciliar sin reenviar.");
      if(result.comision && canonicalJson(result.comision)!==canonicalJson(quote.comision)) {
        this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='revision_comision',debito_cop=? WHERE clave=?").run(Math.max(this.options.total,row.debito_cop),row.clave);
        throw new Error("La comisión real difiere de la aprobada.");
      }
      const output:ResultadoEjecucion={schema_version:"1.1.0",tipo_mensaje:"resultado_ejecucion",clave_idempotencia:request.clave_idempotencia,propuesta_id:request.propuesta_id,resultado:result.estado,referencia_proveedor:row.referencia,motivo_rechazo:result.motivo_rechazo,causa_incertidumbre:result.causa_incertidumbre,reintentable:false,recibido_en:result.recibido_en,comision:result.comision??quote.comision,...(result.estado==="pendiente_proveedor"?{causa_pendiente:result.causa_pendiente,expira_en:result.expira_en}:{})};
      this.options.contracts.assertValid("ejecucion",output);
      this.options.db.prepare("UPDATE demo_p2p_pagos SET estado=?,resultado=?,enlace=? WHERE clave=?").run(result.estado,JSON.stringify(output),result.enlace_aprobacion??null,row.clave);
      return output;
    } catch(error) {
      if(error instanceof BeloRequestNotSentError){ this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='cotizada',comprometido=0,aceptada_hash=NULL,aceptada_por=NULL WHERE clave=?").run(row.clave); throw error; }
      const output:ResultadoEjecucion={...this.reject(request),resultado:"incierto",motivo_rechazo:null,causa_incertidumbre:"conexion_cortada"};
      this.options.db.prepare("UPDATE demo_p2p_pagos SET estado=CASE WHEN estado='revision_comision' THEN estado ELSE 'incierto' END,resultado=? WHERE clave=?").run(JSON.stringify(output),row.clave);return output;
    } finally { this.confirming.delete(request.propuesta_id); }
  }
  async consultarOperacion(request:ConsultaReferencia):Promise<RespuestaConsulta>{
    const base:RespuestaConsulta={schema_version:"1.1.0",tipo_mensaje:"respuesta_consulta",referencia_externa:request.referencia_externa,referencia_proveedor:request.referencia_proveedor??null,hallazgo:"consulta_fallida",monto:null,consultado_en:this.now()};
    const row=this.options.db.prepare("SELECT * FROM demo_p2p_pagos WHERE propuesta=? AND billetera=? AND referencia=?").get(request.referencia_externa,request.billetera_id,request.referencia_proveedor??null) as unknown as PaymentRow|undefined;
    if(!row?.comprometido||!row.cotizacion||row.estado==="revision_comision"||row.estado==="rechazado"||row.estado==="encontrada_rechazada")return base;
    // Una consulta que la guardia o el transporte no pueden responder ahora es consulta_fallida:
    // reintenta más tarde con la reserva retenida, nunca propaga un 500 ni reenvía.
    let result:Awaited<ReturnType<BeloMcpBridge["conciliarTransferenciaTitular"]>>;
    try { result=await this.options.bridge.conciliarTransferenciaTitular(row.referencia!); } catch { return base; }
    // No reenviar un confirm después de un resultado perdido o not_found.
    if(result.hallazgo==="no_encontrada"||result.hallazgo==="consulta_fallida")return base;
    const quote=JSON.parse(row.cotizacion) as CotizacionEjecucion;
    if(result.monto&&canonicalJson(result.monto)!==canonicalJson(quote.monto))return base;
    if(result.comision && canonicalJson(result.comision)!==canonicalJson(quote.comision)){
      this.options.db.prepare("UPDATE demo_p2p_pagos SET estado='revision_comision',debito_cop=? WHERE clave=?").run(Math.max(this.options.total,row.debito_cop),row.clave);return base;
    }
    // Una prueba positiva de la misma transferencia resuelve el principal aunque el
    // recibo omita la comisión; se conserva la comisión conocida y aceptada de la quote.
    if(result.hallazgo==="encontrada_confirmada"&&!result.monto)return base;
    this.options.db.prepare("UPDATE demo_p2p_pagos SET estado=? WHERE clave=?").run(result.hallazgo,row.clave);
    return {...base,hallazgo:result.hallazgo,monto:result.monto,comision:result.comision??quote.comision,motivo_rechazo:result.motivo_rechazo,expira_en:result.expira_en,consultado_en:result.consultado_en};
  }
  async gestionarTarjeta(request:SolicitudTarjeta):Promise<ResultadoTarjeta>{
    return {schema_version:"1.1.0",tipo_mensaje:"resultado_tarjeta",clave_idempotencia:request.clave_idempotencia,billetera_id:request.billetera_id,resultado:"rechazado",estado_tarjeta:"desconocido",reintentable:false,recibido_en:this.now()};
  }
}
