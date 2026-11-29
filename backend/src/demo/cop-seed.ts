import type { DatabaseSync } from "node:sqlite";
import type { Politica, Saldo } from "../contracts/types.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import { buildCurrentPeriods } from "../ledger/periods.ts";
import { withImmediateTransaction } from "../db/sqlite.ts";
import { appendAuditEventInTx } from "../audit/writer.ts";

/** Presupuesto de prueba en COP, separado de la demo ARS; nunca resembra una base existente. */
export function seedCopPaymentDemo(db: DatabaseSync, contracts: ContractRegistry, budget: number, now = new Date().toISOString()) {
  const existing = db.prepare("SELECT moneda,exponente FROM familias").all() as Array<{ moneda: string; exponente: number }>;
  if (existing.length) {
    if (existing.length !== 1 || existing[0].moneda !== "COP" || existing[0].exponente !== 0) throw new Error("La base de pagos no es una demo COP; no se reemplazan datos existentes.");
    return;
  }
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error("Presupuesto COP inválido.");
  const policy: Politica = { schema_version:"1.1.0",billetera_id:"kid_santi",familia_id:"fam_demo_01",version:1,plantilla_edad:"10_13",zona_horaria:"America/Bogota",moneda:"COP",exponente:0,
    reglas:[{regla_id:"demo_siempre_adulto",tipo:"limite_transaccion",activa:true,max:{unidades_menores:0,exponente:0,moneda:"COP"},accion:"pedir_aprobacion"},
      {regla_id:"demo_tope_semana",tipo:"limite_semanal",activa:true,max:{unidades_menores:budget,exponente:0,moneda:"COP"},accion:"bloquear"},
      {regla_id:"demo_destino_permitido",tipo:"contactos_p2p_aprobados",activa:true,valores:["demo_shop"],accion:"bloquear"},
      {regla_id:"demo_categorias",tipo:"categorias_bloqueadas",activa:true,valores:["apuestas","cripto","adultos"],accion:"bloquear"},
      {regla_id:"demo_horario",tipo:"horario_bloqueado",activa:true,desde:"22:00",hasta:"07:00",accion:"bloquear"}],
    vigente_desde:now,editada_por:{tipo:"padre",id:"usr_mama_demo"}};
  const balance: Saldo = {schema_version:"1.1.0",billetera_id:"kid_santi",familia_id:"fam_demo_01",estado_billetera:"activa",moneda:"COP",exponente:0,total:budget,reservado:0,ahorrado_en_metas:0,disponible:budget,reservas_activas:[],periodos:buildCurrentPeriods(now,"America/Bogota",{dia:null,semana:budget,mes:null}),version:0,as_of:now,fuente:"ledger",conciliado_con_proveedor_en:null};
  contracts.assertValid("politica",policy); contracts.assertValid("saldo",balance);
  withImmediateTransaction(db,()=>{
    db.prepare("INSERT INTO familias(familia_id,nombre,pais,zona_horaria,moneda,exponente,creada_en) VALUES('fam_demo_01','Demo COP','CO','America/Bogota','COP',0,?)").run(now);
    const user=db.prepare("INSERT INTO usuarios(usuario_id,familia_id,rol,nombre,edad,plantilla_edad,permisos_json,creado_en) VALUES(?,'fam_demo_01',?,?,?,?,?,?)");
    user.run("usr_mama_demo","padre","Titular de prueba",30,null,JSON.stringify(["*"]),now);
    user.run("usr_cotutor_demo","cotutor","Cotutor de prueba",30,null,JSON.stringify(["aprobaciones.decidir","billetera.congelar"]),now);
    user.run("kid_santi","hijo","Santi",11,"10_13","[]",now);
    db.prepare("INSERT INTO billeteras(billetera_id,familia_id,hijo_usuario_id,estado_billetera,moneda,exponente,total,reservado,ahorrado_en_metas,disponible,reservas_activas_json,periodos_json,version,as_of,fuente,conciliado_con_proveedor_en) VALUES('kid_santi','fam_demo_01','kid_santi','activa','COP',0,?,0,0,?,'[]',?,0,?,'ledger',NULL)").run(budget,budget,JSON.stringify(balance.periodos),now);
    db.prepare("INSERT INTO politicas(billetera_id,familia_id,version,plantilla_edad,zona_horaria,moneda,exponente,vigente_desde,editada_por_tipo,editada_por_id,payload_json) VALUES('kid_santi','fam_demo_01',1,'10_13','America/Bogota','COP',0,?,'padre','usr_mama_demo',?)").run(now,JSON.stringify(policy));
    db.prepare("INSERT INTO movimientos_historial(movimiento_id,familia_id,billetera_id,tipo,etiqueta,unidades_menores,moneda,exponente,ts) VALUES('mov_demo_presupuesto','fam_demo_01','kid_santi','mesada','Presupuesto de demo; no es ingreso bancario',?,'COP',0,?)").run(budget,now);
    appendAuditEventInTx(db,contracts,{evento_id:"aud_demo_cop_inicio",ts:now,familia_id:"fam_demo_01",billetera_id:"kid_santi",propuesta_id:null,correlacion_id:"corr_demo_cop_inicio",actor:{tipo:"padre",id:"usr_mama_demo"},accion:"regla_modificada",de_estado:null,a_estado:null,motivos:[],payload:{demo_cop:true,presupuesto:budget,moneda:"COP",financiacion_bancaria:false,version_reglas:1},explicacion:null});
  });
}
