import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";

const source=readFileSync(path.join(resolveRepoRootFromModuleDir(import.meta.dirname),"frontend/pombo-panel.js"),"utf8");
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

class Node extends EventTarget {
  id="";open=true;disabled=false;dataset:Record<string,string>={chatHidden:"false"};style={};textContent="";scrollTop=0;scrollHeight=0;
  src="";alt="";value=""; children:Node[]=[];
  setAttribute(){} removeAttribute(){} toggleAttribute(){} replaceChildren(){} append(n:Node){this.children.push(n);}
  querySelector(){return new Node();}
}
function fixture(){
  const nodes=new Map<string,Node>();
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Node());return nodes.get(id)!;};
  let gesture=false,resumed=false,started=0,stopped=0,closed=0,htmlPlays=0;
  let fetchResolve!:(response:Response)=>void;
  const response=new Promise<Response>(resolve=>{fetchResolve=resolve;});
  class Context {
    destination={};
    resume(){assert.ok(gesture,"AudioContext se activa en el toque, antes de fetch");resumed=true;return Promise.resolve();}
    async decodeAudioData(){return {};}
    createBufferSource(){return {buffer:null,onended:null,connect(){},disconnect(){},start(){assert.ok(resumed);started++;},stop(){stopped++;}};}
    async close(){closed++;}
  }
  class Audio {pause(){}removeAttribute(){}load(){}play(){htmlPlays++;return Promise.reject(Error("NotAllowedError"));}}
  const noop=()=>{};
  const document=Object.assign(new EventTarget(),{getElementById:get,createElement:()=>new Node(),hidden:false});
  const window={AudioContext:Context,BeloKidsShared:{getPomboAsset:()=>"pose"},PomboMotion:{create:()=>({show:noop,close:noop})},PomboCaptions:{create:()=>({start:noop,stop:noop,follow:noop,finish:noop,halt:noop})},BeloKidsOverlays:{open:noop},PomboPanel:null as any};
  const context=vm.createContext({window,document,matchMedia:()=>Object.assign(new EventTarget(),{matches:false}),Audio,AbortController,fetch:()=>response,URL,setTimeout:()=>0,clearTimeout:noop});
  vm.runInContext(source,context);
  window.PomboPanel.update({billetera_id:"kid",hijo:{plantilla_edad:"10_13"},politica:{voz_pombo_habilitada:true,voz_pombo_disponible:true},saldo:{estado_billetera:"activa"}},"kid");
  window.PomboPanel.answer({respuesta_voz_id:"reply",mensaje_nino:"Hola."});
  return {get,window,click:()=>{gesture=true;get("pombo-mute").dispatchEvent(new Event("click"));gesture=false;},resolve:()=>fetchResolve(new Response(new Uint8Array([1,2,3]),{headers:{"content-type":"audio/mpeg"}})),counts:()=>({started,stopped,closed,htmlPlays}),resumed:()=>resumed};
}

test("Safari sin MSE: desbloquea audio en el toque y reproduce después de descargar",async()=>{
  const f=fixture();f.click();assert.ok(f.resumed());assert.equal(f.counts().started,0);
  f.resolve();await tick();await tick();
  assert.equal(f.counts().started,1);assert.equal(f.counts().htmlPlays,0);
  f.get("pombo-panel").dispatchEvent(new Event("close"));
  assert.equal(f.counts().stopped,1);assert.equal(f.counts().closed,1);
});

test("Safari sin MSE: cerrar antes de descargar no reproduce una respuesta tardía",async()=>{
  const f=fixture();f.click();f.get("pombo-panel").dispatchEvent(new Event("close"));
  f.resolve();await tick();await tick();assert.equal(f.counts().started,0);
});
