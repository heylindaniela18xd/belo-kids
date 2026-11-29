import assert from "node:assert/strict";
import { hashDemoOperatorPin } from "../src/demo/operator-pin.ts";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { ContractRegistry, canonicalJson, sha256Hex } from "../src/contracts/registry.ts";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import type { BeloMcpBridge, HolderTransferConfirmResult, HolderTransferReconcileResult } from "../src/belo/ports.ts";
import type { CotizacionEjecucion, SolicitudEjecucion } from "../src/contracts/types.ts";
import { DemoP2PAdapter } from "../src/orchestrator/demo-p2p-adapter.ts";
import { seedCopPaymentDemo } from "../src/demo/cop-seed.ts";
import { buildServer } from "../src/server.ts";
import type { DemoBalanceCaller } from "../src/orchestrator/demo-balances.ts";

const root=resolveRepoRootFromModuleDir(import.meta.dirname);
const contracts=new ContractRegistry(root);
const initial=new Date("2026-11-29T17:00:00.000Z");
const uuid="11111111-1111-4111-8111-111111111111";
function request(id="pago_demo_01",amount=500):SolicitudEjecucion{return {schema_version:"1.1.0",tipo_mensaje:"solicitud_ejecucion",operacion:"transferir",fase:"cotizar",clave_idempotencia:`bk-exec-${id}`,referencia_externa:id,propuesta_id:id,billetera_id:"kid_santi",monto:{unidades_menores:amount,exponente:0,moneda:"COP"},contraparte:{contacto_id:"demo_shop",nombre:"Tienda de prueba"},intento:1,plazo_ms:5000,solicitada_en:initial.toISOString()};}
function harness(file=":memory:"){
 const db=openSqliteDatabase(file);let now=new Date(initial),fee=0,previews=0,confirms=0,lookups=0;let outcome:HolderTransferConfirmResult["estado"]="confirmado";let lookup:HolderTransferReconcileResult["hallazgo"]="encontrada_confirmada";let lastAmount=500;
 const bridge:BeloMcpBridge={consultarSaldoTitular:async()=>({titular_id:"demo_origin",saldos:[],consultado_en:now.toISOString()}),cotizarTransferenciaTitular:async(input)=>{previews++;lastAmount=input.monto.unidades_menores;return {referencia_proveedor:uuid.replace(/1$/,String(previews)),belotag_destino:"demo_shop_tag",monto:input.monto,comision:{unidades_menores:fee,exponente:0,moneda:"COP"},debits:[{unidades_menores:input.monto.unidades_menores+fee,exponente:0,moneda:"COP"}],exchange_rate:null,expira_en:new Date(now.getTime()+60000).toISOString(),recibido_en:now.toISOString()};},confirmarTransferenciaTitular:async(ref)=>{confirms++;await new Promise(r=>setTimeout(r,10));return {referencia_proveedor:ref,estado:outcome,comision:{unidades_menores:fee,exponente:0,moneda:"COP"},causa_pendiente:outcome==="pendiente_proveedor"?"aprobacion_titular":null,expira_en:null,motivo_rechazo:outcome==="rechazado"?"aprobacion_proveedor_rechazada":null,causa_incertidumbre:outcome==="incierto"?"conexion_cortada":null,recibido_en:now.toISOString()};},conciliarTransferenciaTitular:async(ref)=>{lookups++;return {referencia_proveedor:ref,hallazgo:lookup,monto:{unidades_menores:lastAmount,exponente:0,moneda:"COP"},comision:{unidades_menores:fee,exponente:0,moneda:"COP"},expira_en:null,motivo_rechazo:null,consultado_en:now.toISOString()};}};
 const adapter=new DemoP2PAdapter({db,contracts,bridge,origin:"demo_origin",shop:"demo_shop_tag",maxPayment:1500,total:1500,ready:()=>true,clock:()=>now});
 return {db,adapter,bridge,now:(ms:number)=>{now=new Date(now.getTime()+ms);},fee:(value:number)=>{fee=value;},outcome:(value:typeof outcome)=>{outcome=value;},lookup:(value:typeof lookup)=>{lookup=value;},counts:()=>({previews,confirms,lookups})};
}
async function quoteAndAccept(h:ReturnType<typeof harness>,r=request()){
 const quote=await h.adapter.ejecutar(r) as CotizacionEjecucion;
 assert.equal(quote.tipo_mensaje,"cotizacion");
 h.adapter.registrarAprobacionCotizacion(r.propuesta_id,quote.referencia_proveedor,sha256Hex(canonicalJson(quote)),"usr_mama_demo");
 return {...r,fase:"confirmar" as const,referencia_proveedor:quote.referencia_proveedor};
}

test("P2P real: cotización no envía dinero; requiere aceptación exacta y confirma una sola vez",async()=>{
 const h=harness();try{const r=request();const quote=await h.adapter.ejecutar(r) as CotizacionEjecucion;
 assert.equal(h.counts().confirms,0);assert.deepEqual(await h.adapter.ejecutar(r),quote);assert.equal(h.counts().previews,1);
 await assert.rejects(h.adapter.ejecutar({...r,fase:"confirmar",referencia_proveedor:quote.referencia_proveedor}));
 assert.throws(()=>h.adapter.registrarAprobacionCotizacion(r.propuesta_id,quote.referencia_proveedor,"hash_distinto","usr_mama_demo"));
 const confirm=await quoteAndAccept(h,r);const results=await Promise.all([h.adapter.ejecutar(confirm),h.adapter.ejecutar(confirm)]);
 assert.equal(h.counts().confirms,1);assert.ok(results.some(r=>r.tipo_mensaje==="resultado_ejecucion"&&r.resultado==="confirmado"));
 assert.equal(h.adapter.budget().committed,500);assert.equal(h.adapter.budget().available,1000);
 }finally{h.db.close();}});

test("P2P real: comisión y cotizaciones retenidas cuentan contra el presupuesto global",async()=>{
 const h=harness();try{h.fee(50);const first=await quoteAndAccept(h,request("pago_primero",1000));await h.adapter.ejecutar(first);
 assert.equal(h.adapter.budget().available,450);const second=await h.adapter.ejecutar(request("pago_segundo",500));
 assert.equal(second.tipo_mensaje,"resultado_ejecucion");assert.equal(h.counts().previews,1);assert.equal(h.counts().confirms,1);
 }finally{h.db.close();}});

test("P2P real: vencimiento libera solo cotizaciones sin confirm; incierto y not_found nunca reenvían",async()=>{
 const h=harness();try{await h.adapter.ejecutar(request("pago_vencido",1500));assert.equal(h.adapter.budget().available,0);h.now(61000);assert.equal(h.adapter.budget().available,1500);
 h.outcome("incierto");const confirm=await quoteAndAccept(h,request("pago_incierto",1500));await h.adapter.ejecutar(confirm);h.now(86400000);
 assert.equal(h.adapter.budget().available,0);h.lookup("no_encontrada");
 const result=await h.adapter.consultarOperacion({schema_version:"1.1.0",tipo_mensaje:"consulta_referencia",operacion:"consultar_operacion",referencia_externa:confirm.propuesta_id,referencia_proveedor:confirm.referencia_proveedor,billetera_id:"kid_santi",desde:initial.toISOString(),plazo_ms:5000});
 assert.equal(result.hallazgo,"consulta_fallida");await h.adapter.ejecutar(confirm);assert.equal(h.counts().confirms,1);
 }finally{h.db.close();}});

test("P2P real: reiniciar no restituye presupuesto ni acepta otra configuración",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"demo-budget-"));const file=path.join(dir,"state.sqlite");let h=harness(file);
 try{const confirm=await quoteAndAccept(h,request("pago_persistente",1500));await h.adapter.ejecutar(confirm);h.db.close();h=harness(file);assert.equal(h.adapter.budget().available,0);
 const again=await h.adapter.ejecutar(confirm);assert.equal(again.tipo_mensaje,"resultado_ejecucion");assert.equal(h.counts().confirms,0);
 assert.throws(()=>new DemoP2PAdapter({db:h.db,contracts,bridge:h.bridge,origin:"demo_origin",shop:"otra_tienda",maxPayment:1500,total:1500,ready:()=>true}));
 }finally{h.db.close();rmSync(dir,{recursive:true,force:true});}});

class DemoCaller implements DemoBalanceCaller {
 confirms=0;previews=0;lookups=0;amount="500";pending=false;missing=false;
 async connect(){return {estado:"conectado" as const};}
 async finishAuthorization(){}
 async close(){}
 async callTool(name:string,args:Record<string,unknown>){
  if(name==="belo_get_balances")return {isError:false,text:JSON.stringify({data:[{currencyCode:"COLt",available:"5000",decimals:0}]})};
  if(name==="belo_preview_transfer"){this.previews++;this.amount=String(args.quoteAmount);return {isError:false,text:JSON.stringify({id:uuid,addressType:"BELOTAG",address:args.address,currency:"COLt",amount:this.amount,fee:"0",exchangeRate:null,debits:[{currency:"COLt",amount:this.amount}],expiresAt:new Date(Math.max(Date.now(),initial.getTime())+60000).toISOString()})};}
  if(name==="belo_confirm_transfer"){this.confirms++;await new Promise(r=>setTimeout(r,20));return {isError:false,text:JSON.stringify({id:uuid,status:this.pending?"pending":"success",receipt:{fee:"0",feeCurrency:"COLt"},approval:null})};}
  if(name==="belo_get_transaction"){this.lookups++;if(this.missing)return {isError:true,text:"code: not_found"};return {isError:false,text:JSON.stringify({id:uuid,type:"transfer",status:"success",amount:this.amount,currency:"COLt",receipt:{fee:"0",feeCurrency:"COLt"}})};}
  throw Error("Unexpected tool");
 }
}
test("Integración P2P: niño→reglas→adulto→cotización exacta→pago→un solo débito del ledger",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"demo-p2p-integration-"));const callers={origen:new DemoCaller(),tienda:new DemoCaller()};
 const runtime=buildServer({rawEnv:{APP_ENV:"local",HOST:"127.0.0.1",PORT:"34199",POMBO_PROVIDER:"mock",POMBO_FORCE_MOCK:"true",BELO_DEMO_BALANCES_ENABLED:"true",BELO_DEMO_EXECUTION_ENABLED:"true",BELO_DEMO_OPERATOR_PIN_HASH:hashDemoOperatorPin("123456"),BELO_DEMO_ORIGIN_BELOTAG:"demo_origin",BELO_DEMO_SHOP_BELOTAG:"demo_shop_tag",BELO_DEMO_ORIGIN_TOKEN_PATH:path.join(dir,"origin.json"),BELO_DEMO_SHOP_TOKEN_PATH:path.join(dir,"shop.json"),BELO_DEMO_MAX_PAYMENT_COP:"1500",BELO_DEMO_TOTAL_COP:"1500"},sqlitePathOverride:":memory:",clock:()=>new Date(initial),demoBalanceCallers:callers});
 try{seedCopPaymentDemo(runtime.db,runtime.contracts,1500,initial.toISOString());const headers={"x-actor-id":"usr_mama_demo","x-belo-demo":"1"};
 for(const account of ["origen","tienda"])assert.equal((await runtime.app.inject({method:"POST",url:`/api/v1/demo/belo/cuentas/${account}/conectar`,headers})).statusCode,200);
 await runtime.app.inject({url:"/api/v1/demo/belo/estado",headers});
 assert.equal((await runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/confirmar-cuentas",headers,payload:{origin:"demo_origin",shop:"demo_shop_tag",identity_ack:true}})).statusCode,200);
 const child=runtime.families.resolveActorSession("kid_santi"),adult=runtime.families.resolveActorSession("usr_mama_demo");
 let view=await runtime.orchestrator.procesarSolicitud(child,{billetera_id:"kid_santi",idempotency_key:"demo_p2p_idempotencia_01",tipo:"transferencia_p2p",monto:{unidades_menores:500,exponente:0,moneda:"COP"},categoria:"otros",contraparte:{contacto_id:"demo_shop",nombre:"Tienda de prueba"}});
 assert.equal(view.estado,"pendiente_aprobacion",JSON.stringify(view.decision_inicial));assert.equal(callers.origen.previews,0);
 view=await runtime.orchestrator.decidirAprobacion(adult,{aprobacion_id:view.aprobacion!.aprobacion_id,resultado:"aprobar",hash_propuesta:view.hash_propuesta,idempotency_key:"demo_aprobacion_idempotencia_01"});
 assert.equal(view.estado,"ejecutando");assert.equal(callers.origen.previews,1);assert.equal(callers.origen.confirms,0);assert.equal(view.saldo.reservado,500);
 const url=`/api/v1/demo/belo/propuestas/${view.propuesta.propuesta_id}/confirmar`;const payload={pin:"123456",reference:view.cotizacion!.referencia_proveedor,hash:sha256Hex(canonicalJson(view.cotizacion))};
 assert.equal((await runtime.app.inject({method:"POST",url,headers,payload:{...payload,hash:"otro_hash"}})).statusCode,409);
 assert.equal((await runtime.app.inject({method:"POST",url,headers:{"x-actor-id":"kid_santi"},payload})).statusCode,403);
 const replies=await Promise.all([runtime.app.inject({method:"POST",url,headers,payload}),runtime.app.inject({method:"POST",url,headers,payload})]);
 assert.ok(replies.every(r=>r.statusCode===200));assert.equal(callers.origen.confirms,1);
 const final=runtime.orchestrator.obtenerVistaPropuesta(adult,view.propuesta.propuesta_id);assert.equal(final.estado,"ejecutada");assert.equal(final.saldo.disponible,1000);assert.equal(final.saldo.reservado,0);
 const movements=runtime.db.prepare("SELECT COUNT(*) AS n FROM movimientos_historial WHERE tipo='transferencia_p2p'").get() as {n:number};assert.equal(movements.n,1);
 assert.equal((await runtime.app.inject({method:"POST",url,headers,payload})).statusCode,200);assert.equal(callers.origen.confirms,1);
 }finally{await runtime.close();rmSync(dir,{recursive:true,force:true});}
});

test("Proceso de demo real: un bloqueo impide dos escritores y se libera al cerrar", async()=>{
 const {acquireDemoProcessLock}=await import("../src/demo/process-lock.ts");
 const dir=mkdtempSync(path.join(os.tmpdir(),"demo-process-lock-")),file=path.join(dir,"payments.sqlite");
 try{const release=acquireDemoProcessLock(file);assert.throws(()=>acquireDemoProcessLock(file));release();const second=acquireDemoProcessLock(file);second();}
 finally{rmSync(dir,{recursive:true,force:true});}
});


test("Conciliación real tardía resuelve requiere_revision con prueba del proveedor sin reenviar",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"demo-late-reconcile-")),callers={origen:new DemoCaller(),tienda:new DemoCaller()};
 const runtime=buildServer({rawEnv:{APP_ENV:"local",HOST:"127.0.0.1",PORT:"34197",POMBO_PROVIDER:"mock",POMBO_FORCE_MOCK:"true",BELO_DEMO_BALANCES_ENABLED:"true",BELO_DEMO_EXECUTION_ENABLED:"true",BELO_DEMO_OPERATOR_PIN_HASH:hashDemoOperatorPin("123456"),BELO_DEMO_ORIGIN_BELOTAG:"demo_origin",BELO_DEMO_SHOP_BELOTAG:"demo_shop_tag",BELO_DEMO_ORIGIN_TOKEN_PATH:path.join(dir,"origin.json"),BELO_DEMO_SHOP_TOKEN_PATH:path.join(dir,"shop.json"),BELO_DEMO_MAX_PAYMENT_COP:"1500",BELO_DEMO_TOTAL_COP:"1500"},sqlitePathOverride:":memory:",clock:()=>new Date(initial),demoBalanceCallers:callers});
 try{
  seedCopPaymentDemo(runtime.db,runtime.contracts,1500,initial.toISOString());const headers={"x-actor-id":"usr_mama_demo","x-belo-demo":"1"};
  for(const id of ["origen","tienda"])await runtime.app.inject({method:"POST",url:`/api/v1/demo/belo/cuentas/${id}/conectar`,headers});
  await runtime.app.inject({url:"/api/v1/demo/belo/estado",headers});await runtime.app.inject({method:"POST",url:"/api/v1/demo/belo/confirmar-cuentas",headers,payload:{origin:"demo_origin",shop:"demo_shop_tag",identity_ack:true}});
  const child=runtime.families.resolveActorSession("kid_santi"),adult=runtime.families.resolveActorSession("usr_mama_demo");
  let view=await runtime.orchestrator.procesarSolicitud(child,{billetera_id:"kid_santi",idempotency_key:"demo_late_request_001",tipo:"transferencia_p2p",monto:{unidades_menores:500,exponente:0,moneda:"COP"},categoria:"otros",contraparte:{contacto_id:"demo_shop",nombre:"Tienda de prueba"}});
  view=await runtime.orchestrator.decidirAprobacion(adult,{aprobacion_id:view.aprobacion!.aprobacion_id,resultado:"aprobar",hash_propuesta:view.hash_propuesta,idempotency_key:"demo_late_approval_001"});
  callers.origen.pending=true;
  view=await runtime.orchestrator.confirmarCotizacionReal(adult,{propuesta_id:view.propuesta.propuesta_id,referencia_proveedor:view.cotizacion!.referencia_proveedor,hash_cotizacion:sha256Hex(canonicalJson(view.cotizacion))});
  assert.equal(view.estado,"pendiente_proveedor");callers.origen.missing=true;
  for(let i=0;i<3;i++)view=await runtime.orchestrator.conciliarPropuesta(adult,{propuesta_id:view.propuesta.propuesta_id});
  assert.equal(view.estado,"requiere_revision");assert.equal(view.saldo.reservado,500);
  callers.origen.missing=false;view=await runtime.orchestrator.conciliarPropuesta(adult,{propuesta_id:view.propuesta.propuesta_id});
  assert.equal(view.estado,"ejecutada");assert.equal(view.saldo.reservado,0);assert.equal(view.saldo.disponible,1000);assert.equal(callers.origen.confirms,1);
 }finally{await runtime.close();rmSync(dir,{recursive:true,force:true});}
});


test("permisos de demo: exige privacidad POSIX sin confundir bits Windows con ACL",async()=>{
 const {assertPrivateDemoMode}=await import("../src/demo/process-lock.ts");
 assert.doesNotThrow(()=>assertPrivateDemoMode(0o700,true,"darwin"));
 assert.doesNotThrow(()=>assertPrivateDemoMode(0o600,false,"linux"));
 assert.throws(()=>assertPrivateDemoMode(0o755,true,"darwin"),/0700/);
 assert.throws(()=>assertPrivateDemoMode(0o644,false,"linux"),/0600/);
 assert.doesNotThrow(()=>assertPrivateDemoMode(0o777,true,"win32"));
 assert.doesNotThrow(()=>assertPrivateDemoMode(0o666,false,"win32"));
});
