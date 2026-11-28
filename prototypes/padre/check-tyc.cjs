const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),{webcrypto,createHash}=require('node:crypto');
const c=vm.createContext({document:{addEventListener(){}},crypto:webcrypto,TextEncoder,navigator:{userAgent:'BK-14 test'}});
for(const f of ['catalog.js','tyc.js'])vm.runInContext(fs.readFileSync(__dirname+'/tyc/'+f,'utf8'),c);
const run=s=>vm.runInContext(s,c),profile={name:'Valen',age:11,avatar:'🌟'};c.profile=profile;
(async()=>{const records=[];for(const country of ['AR','BR','MX','CO']){
 run(`TYC.select('${country}');TYC.begin(profile)`);assert.equal(run('TYC.complete()'),false);
 const ids=JSON.parse(run(`JSON.stringify(TYC_CATALOG['${country}'].blocks.map(b=>b.id))`));assert.equal(ids.length,['BR','CO'].includes(country)?6:5);
 await assert.rejects(run('TYC.acceptance(profile)'));
 assert.throws(()=>run('TYC.bindProfile(profile)'),/Primero/);
 run(`TYC.acknowledge('${ids[0]}',true)`);assert.equal(run('TYC.complete()'),false,'cannot check an unread block');
 for(const id of ids){run(`TYC.open('${id}');TYC.acknowledge('${id}',true)`)}
 assert.equal(run('TYC.complete()'),true);run('TYC.bindProfile({...profile,name:"Perfil final"})');await assert.rejects(run('TYC.acceptance(profile)'));run('TYC.bindProfile(profile)');const record=JSON.parse(JSON.stringify(await run('TYC.acceptance(profile)')));
 assert.equal(record.hash_documento_sha256,createHash('sha256').update(run('TYC.documentText()')).digest('hex'));
 assert.deepEqual(record.bloques_requeridos,ids);assert.deepEqual(record.bloques_aceptados.map(x=>x.bloque_id),ids);assert(record.bloques_aceptados.every(x=>x.aceptado===true&&x.timestamp_utc.endsWith('Z')));assert.equal(record.version_documento,'v1.0.0-'+country);records.push(record);
 run(`TYC.acknowledge('${ids.at(-1)}',false)`);assert.equal(run('TYC.complete()'),false);await assert.rejects(run('TYC.acceptance(profile)'));
 run(`TYC.acknowledge('${ids.at(-1)}',true)`);await assert.rejects(run('TYC.acceptance({...profile,name:"Otro"})'));
 run(`TYC.select('${country}')`);assert.equal(run('TYC.complete()'),false,'country switch resets all checks');
 }
 if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(records,null,2));
 console.log('OK TyC: 4 países, lectura previa, aceptación parcial, reset, perfil, timestamps UTC y SHA-256.');
})().catch(e=>{console.error(e);process.exit(1)})
