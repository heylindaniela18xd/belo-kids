const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const nodes={};const node=s=>nodes[s]??={innerHTML:'',textContent:'',focus(){},setAttribute(){},showModal(){},close(){}};
const context=vm.createContext({document:{querySelector:node,querySelectorAll:()=>[],addEventListener(){}},console});
for(const file of ['avatars.js','tyc/catalog.js','tyc/tyc.js','app.js'])vm.runInContext(fs.readFileSync(__dirname+'/'+file,'utf8'),context);
function run(s){return vm.runInContext(s,context)}
run('load();decide("approve");decide("approve")');assert.equal(run('balance'),3000);assert.equal(run('request.state'),'approved');
run('load();decide("reject");decide("approve")');assert.equal(run('balance'),48000);assert.equal(run('request.state'),'rejected');
run('load();request.left=0;request.state="expired";decide("approve")');assert.equal(run('balance'),48000);assert(!run('detail()').includes('data-action="approve"'));
run('load();frozen=true;decide("approve")');assert.equal(run('request.state'),'pending');assert(!run('detail()').includes('data-action="approve"'));
run('decide("unfreeze");decide("approve")');assert.equal(run('balance'),3000);
run('load();rules.weekly=45000;decide("approve")');assert.equal(run('balance'),48000);assert(!run('detail()').includes('data-action="approve"'));
run('load();balance=100;decide("approve")');assert.equal(run('request.state'),'pending');
run('load();kid.name="<img src=x onerror=alert(1)>"');assert(!run('detail()').includes('<img src=x'));
for(const page of ['home','child','template','rules','review','inbox','detail'])run(`page=${JSON.stringify(page)};render()`);
run('request=null;page="inbox";render()');assert(node('#app').innerHTML.includes('Todo al día'));
console.log('OK: aprobación única, rechazo, vencimiento, congelación, límites, escape y vistas.');
