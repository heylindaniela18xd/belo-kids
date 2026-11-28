// Run: node prototypes/kids/check.cjs — state transitions without browser dependencies.
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const listeners={}; const nodes=new Map();
function node(s){if(!nodes.has(s))nodes.set(s,{innerHTML:'',textContent:'',open:false,style:{},dataset:{},setAttribute(){},classList:{toggle(){}},addEventListener(){},focus(){},close(){this.open=false},showModal(){this.open=true}});return nodes.get(s)}
const document={querySelector:node,querySelectorAll:()=>[],addEventListener:(name,fn)=>listeners[name]=fn,documentElement:{style:{}},body:{style:{},dataset:{}}};
const ctx=vm.createContext({document,window:{scrollTo(){}},Intl,FormData,console});
vm.runInContext(fs.readFileSync(__dirname+'/icons.js','utf8'),ctx);
vm.runInContext(fs.readFileSync(__dirname+'/app.js','utf8'),ctx);
vm.runInContext(fs.readFileSync(__dirname+'/request-flow.js','utf8'),ctx);
const run=code=>vm.runInContext(code,ctx);
const value=code=>JSON.parse(run('JSON.stringify('+code+')'));
assert.equal(value('state.available'),20000);
run('receive();receive()');assert.equal(value('state.available'),60000);assert.equal(value('state.saved'),60000);
run("purchase={name:'Libro',amount:12000,category:'Libros'};confirm()");assert.equal(value('state.available'),48000);
run("purchase={name:'Pase',amount:45000,category:'Juegos'};confirm()");assert.equal(value('state.request.status'),'pending');assert.equal(value('state.available'),48000);
run("demo('approve');demo('approve')");assert.equal(value('state.available'),3000);assert.equal(value('state.saved'),60000);
for(const action of ['reject','expire']){run("demo('reset');receive();purchase={name:'Pase',amount:45000,category:'Juegos'};confirm();demo('"+action+"')");assert.equal(value('state.available'),60000);assert.equal(value('state.saved'),60000)}
run("demo('reset');receive();purchase={name:'Pase',amount:45000,category:'Juegos'};confirm();demo('freeze');demo('approve')");assert.equal(value('state.available'),60000);assert.equal(value('state.request.status'),'pending');
run("demo('reset');purchase={name:'Sin saldo',amount:45000,category:'Juegos'};confirm()");assert.equal(value('state.available'),20000);assert.equal(value('state.request'),null);
assert.match(run("escapeHTML('<img onerror=bad>')"),/&lt;/);
for(const p of ['home','goal','request','card','pombo','profile','activity','status'])run(`page='${p}';render()`);
console.log('PASS: mesada idempotente, ahorro separado, compra, aprobación única, rechazo, vencimiento, congelación, saldo insuficiente, escape HTML y vistas.');

vm.runInContext(fs.readFileSync(__dirname+'/stages.js','utf8'),ctx);
for(const id of ['puppy','junior','urban']){
 run(`switchStage('${id}');receive();receive()`);
 const expected={puppy:[16000,24000],junior:[60000,60000],urban:[90000,60000]}[id];
 assert.equal(value('state.available'),expected[0]);assert.equal(value('state.saved'),expected[1]);
 for(const p of ['home','goal','request','review','card','pombo','profile','activity','status','insights'])run(`page='${p}';render()`);
 run("purchase={name:'Libro',amount:5000,category:'Libros'};confirm()");
 assert.equal(value('state.request.status'),id==='puppy'?'pending':'approved');
 if(id==='puppy'){assert.equal(value('state.available'),16000);run("demo('approve')");assert.equal(value('state.available'),11000);assert.doesNotMatch(run('stageViews.puppy.card()'),/2048/)}
 run(`switchStage('${id}')`);assert.equal(value('state.received'),false);assert.equal(value('state.request'),null);
}
run("switchStage('urban');receive();purchase={name:'Música',amount:3500,category:'Suscripciones'};confirm()");assert.equal(value('state.request.status'),'pending');assert.equal(value('state.available'),90000);
run("demo('approve');demo('approve')");assert.equal(value('state.available'),86500);
run("switchStage('urban');receive();purchase={name:'Zapatillas',amount:85000,category:'Otros'};confirm();demo('expire')");assert.equal(value('state.available'),90000);
run("switchStage('puppy');receive();purchase={name:'Colores',amount:5000,category:'Libros'};confirm();demo('reject')");assert.equal(value('state.available'),16000);
run("switchStage('junior')");assert.equal(value('state.available'),20000);assert.equal(value('state.saved'),50000);
console.log('PASS: tres etapas, aislamiento de perfiles, mesadas propias, menores siempre con permiso y sin tarjeta, umbrales y suscripciones con autorización.');
