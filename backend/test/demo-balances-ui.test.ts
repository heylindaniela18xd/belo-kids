import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import {resolveRepoRootFromModuleDir} from "../src/config/env.ts";

class Element extends EventTarget {
  textContent="";innerHTML="";className="";hidden=false;disabled=false;checked=false;href="";dataset:Record<string,string>={};
  nodes=new Map<string,Element>(); buttons:Element[]=[];
  setAttribute(){} append(){}
  querySelector(key:string):Element {if(!this.nodes.has(key))this.nodes.set(key,new Element());return this.nodes.get(key)!;}
  querySelectorAll(key:string){return key===".demo-account button"?this.buttons:[];}
  closest(){return this;}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function state(confirmed:boolean){return {enabled:true,execution_enabled:true,max_payment:1500,total_limit:1500,ready:confirmed,account_binding_confirmed:confirmed,
 budget:{total:1500,committed:0,reserved:0,available:1500},accounts:["origen","tienda"].map(id=>({id,belotag:`demo_${id}`,connected:true,error:false,balances:[{currency:"COP",amount:"1500"}],updated:"2026-11-29T17:00:00.000Z"}))};}

test("panel espera la lectura en curso y descarta estado anterior a confirmar cuentas",async()=>{
 const panel=new Element();panel.buttons=[new Element(),new Element()];
 const requests:Array<{method:string;url:string;resolve:(response:Response)=>void}>=[];
 let interval!:()=>void;
 const context=vm.createContext({URL,URLSearchParams,location:{search:"?belo_demo=1"},localStorage:{getItem:()=>null},
  document:{hidden:false,createElement:()=>panel,querySelector:()=>new Element(),querySelectorAll:()=>[]},
  setInterval:(fn:()=>void)=>{interval=fn;},fetch:(url:string,init:{method:string})=>new Promise<Response>(resolve=>requests.push({url,method:init.method,resolve}))});
 vm.runInContext(readFileSync(path.join(resolveRepoRootFromModuleDir(import.meta.dirname),"frontend/demo-balances.js"),"utf8"),context);
 requests[0].resolve(Response.json(state(false)));await tick();
 interval();assert.equal(requests.length,2); // GET antiguo, demorado.
 const checkbox=panel.querySelector(".demo-confirm-check");checkbox.checked=true;checkbox.dispatchEvent(new Event("change"));
 panel.querySelector(".demo-confirm-button").dispatchEvent(new Event("click"));
 assert.equal(requests[2].method,"POST");requests[2].resolve(Response.json({confirmed:true}));await tick();
 assert.equal(requests.length,3,"no inicia otro GET mientras el anterior siga en vuelo");
 requests[1].resolve(Response.json(state(false)));await tick();
 assert.equal(requests.length,4);assert.equal(requests[3].method,"GET");
 requests[3].resolve(Response.json(state(true)));await tick();
 assert.match(panel.querySelector(".demo-ready").textContent,/Listo/);
 assert.equal(panel.querySelector(".demo-confirm").hidden,true);
});
