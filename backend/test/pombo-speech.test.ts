import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SolClient, SolError, splitSpeech } from "../src/pombo/sol-client.ts";
import { SpeechService } from "../src/pombo/speech-service.ts";
import { speechText } from "../src/pombo/speech-privacy.ts";
import { buildServer } from "../src/server.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";

const env = { POMBO_VOICE_ENABLED: "true", SOL_MINORS_TERMS_APPROVED: "true", SOL_API_KEY: "test-only-placeholder",
  SOL_VOICE_NINO: "catalog-test-only" };
const free = { free_remaining: 10000, subscription_remaining: 0, topup_remaining: 0 };
const audio = () => new Response(new Uint8Array([73, 68, 51, 1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
const fixedNow = () => new Date("2026-11-29T15:00:00Z");
async function collect(source: AsyncIterable<Uint8Array>) {
  const values: Uint8Array[] = [];
  for await (const chunk of source) values.push(chunk);
  return Buffer.concat(values);
}

test("Sol: conserva Unicode y todos los caracteres al partir por frases", () => {
  const text = "¡Hola! ".repeat(1200) + "🐜".repeat(3010);
  const chunks = splitSpeech(text);
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every(c => Array.from(c).length <= 3000));
  assert.ok(chunks.some(c => c.endsWith("¡Hola! ")));
});

test("Sol: binario incremental y parámetros explícitos, sin sustitución de voz", async () => {
  const client = new SolClient("test-only", (async (_url, init) => {
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), { text: "Hola.", voice_id: "catalog-test-only", speed: 1, output_format: "mp3" });
    return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.enqueue(new Uint8Array([2])); c.close(); } }),
      { headers: { "content-type": "audio/mpeg" } });
  }) as typeof fetch);
  const stream = client.speech("Hola.", "catalog-test-only");
  assert.deepEqual((await stream.next()).value, new Uint8Array([1]));
  assert.deepEqual((await stream.next()).value, new Uint8Array([2]));
  assert.equal((await stream.next()).done, true);
});

for (const status of [401, 402, 429, 500, 503]) {
  test(`Sol: ${status} no reintenta ni expone el cuerpo del proveedor`, async () => {
    let calls = 0;
    const client = new SolClient("test-only", (async () => { calls++; return new Response("private-provider-error", { status, headers: { "retry-after": "3" } }); }) as typeof fetch);
    await assert.rejects(collect(client.speech("Hola.", "catalog-test-only")), e => {
      assert.ok(e instanceof SolError); assert.equal(e.status, status);
      assert.ok(!e.message.includes("private-provider-error"));
      if (status === 429) assert.equal(e.retryAfterMs, 3000);
      return true;
    });
    assert.equal(calls, 1);
  });
}

test("Sol: rechaza JSON disfrazado de audio y cancela al abandonar stream", async () => {
  const bad = new SolClient("test-only", (async () => new Response("{}", { headers: { "content-type": "application/json" } })) as typeof fetch);
  await assert.rejects(collect(bad.speech("Hola.", "catalog-test-only")), SolError);
  let cancelled = false;
  const client = new SolClient("test-only", (async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; },
  }), { headers: { "content-type": "audio/mpeg" } })) as typeof fetch);
  const stream = client.speech("Hola.", "catalog-test-only");
  await stream.next(); await stream.return(undefined);
  assert.equal(cancelled, true);
});

test("Privacidad: nombres completos, nombres cortos, correo, teléfono e instrucciones", () => {
  assert.equal(speechText("¡Santi, tu pedido espera!", ["Santi Pérez"]), "¡amigo, tu pedido espera!");
  assert.equal(speechText("Santiaguito puede ahorrar.", ["Santi"]), "Santiaguito puede ahorrar.");
  for (const text of ["correo a@b.com", "llama al +54 11 1234 5678", "DNI 123", "[feliz] Hola", "calle Sol 12"]) {
    assert.equal(speechText(text, []), null);
  }
});

test("Voz: apagada sin clave, permiso global, términos o voz confirmada", () => {
  for (const config of [{}, { ...env, SOL_API_KEY: "" }, { ...env, POMBO_VOICE_ENABLED: "false" },
    { ...env, SOL_MINORS_TERMS_APPROVED: "false" }, { ...env, SOL_VOICE_NINO: "" }]) {
    const service = new SpeechService(config, null, fixedNow);
    assert.equal(service.register("wallet", "10_13", "Hola.", []), null);
  }
});

test("Voz: reserva durable, caché sin cobro, ámbito de billetera y tope diario", async () => {
  let calls = 0;
  let time = fixedNow().getTime();
  const usagePath = path.join(mkdtempSync(path.join(tmpdir(), "bk43-")), "usage.json");
  const fetchFn = (async url => { if (String(url).endsWith("/balance")) return Response.json(free); calls++; return audio(); }) as typeof fetch;
  const service = new SpeechService(env, usagePath, () => new Date(time), fetchFn);
  const id = service.register("kid", "10_13", "Hola.", [])!;
  assert.equal((await collect(service.audio(id, "other"))).length, 0);
  assert.equal((await collect(service.audio(id, "kid"))).length, 6);
  assert.equal((await collect(service.audio(id, "kid"))).length, 6);
  assert.equal(calls, 1);
  for (let i = 0; i < 10; i++) {
    time += 1000;
    const next = service.register("kid", "10_13", `Una frase ${i}.`, [])!;
    await collect(service.audio(next, "kid"));
  }
  assert.equal(calls, 8);
  const usage = JSON.parse(readFileSync(usagePath, "utf8"));
  assert.equal(usage.kids.kid.requests, 8);
  const restarted = new SpeechService(env, usagePath, () => new Date(time + 1000), fetchFn);
  const next = restarted.register("kid", "10_13", "Otra frase.", [])!;
  assert.equal((await collect(restarted.audio(next, "kid"))).length, 0);
});

test("Voz: saldo total de pago nunca sustituye saldo gratuito agotado o desconocido", async () => {
  for (const balance of [{ ...free, free_remaining: 0, subscription_remaining: 1000000 }, { characters_remaining: 99999 }]) {
    let speechCalls = 0;
    const service = new SpeechService(env, null, fixedNow, (async url => {
      if (String(url).endsWith("/balance")) return Response.json(balance);
      speechCalls++; return audio();
    }) as typeof fetch);
    await collect(service.audio(service.register("kid", "10_13", "Hola.", [])!, "kid"));
    assert.equal(speechCalls, 0);
  }
});

test("HTTP: solo titular activa audio; se conserva dinero y política sin permiso sigue apagada", async () => {
  const r = buildServer({ rawEnv: { APP_ENV: "test", ...env }, sqlitePathOverride: ":memory:", clock: fixedNow,
    speechFetch: (async url => String(url).endsWith("/balance") ? Response.json(free) : audio()) as typeof fetch });
  seedDemoDatabase(r.db, r.contracts);
  try {
    const before = await r.app.inject({ url: "/api/v1/billeteras/kid_santi/estado", headers: { "x-actor-id": "usr_mama_demo" } });
    assert.equal(before.statusCode, 200);
    const original = before.json();
    const page = await r.app.inject({ url: "/kids" });
    assert.ok(String(page.headers["content-security-policy"]).includes("media-src 'self' blob:"));
    assert.equal(original.politica.voz_pombo_habilitada, undefined);
    for (const actor of ["kid_santi", "usr_cotutor_demo"]) {
      const response = await r.app.inject({ method: "PUT", url: "/api/v1/billeteras/kid_santi/politica",
        headers: { "x-actor-id": actor }, payload: { voz_pombo_habilitada: true } });
      assert.equal(response.statusCode, 403);
    }
    const changed = await r.app.inject({ method: "PUT", url: "/api/v1/billeteras/kid_santi/politica",
      headers: { "x-actor-id": "usr_mama_demo" }, payload: { voz_pombo_habilitada: true } });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().schema_version, "1.2.0");
    assert.equal(changed.json().voz_pombo_habilitada, true);
    assert.deepEqual(changed.json().reglas, original.politica.reglas);
    const after = await r.app.inject({ url: "/api/v1/billeteras/kid_santi/estado", headers: { "x-actor-id": "kid_santi" } });
    assert.equal(after.json().politica.voz_pombo_habilitada, true);
    assert.deepEqual(after.json().saldo, original.saldo);
    const noAuth = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", payload: { billetera_id: "kid_santi", respuesta_id: "no-existe" } });
    assert.equal(noAuth.statusCode, 401);
    const text = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers: { "x-actor-id": "kid_santi" },
      payload: { billetera_id: "kid_santi", respuesta_id: "no-existe", text: "Nunca sintetizar esto" } });
    assert.equal(text.statusCode, 422);
  } finally { await r.close(); }
});

test("HTTP: audio solo de explicación validada, silencio sin permiso y referencia ajena rechazada", async () => {
  const sent: Record<string, unknown>[] = [];
  const r = buildServer({ rawEnv: { APP_ENV: "test", ...env }, sqlitePathOverride: ":memory:", clock: fixedNow,
    speechFetch: (async (url, init) => {
      if (String(url).endsWith("/balance")) return Response.json(free);
      sent.push(JSON.parse(String(init?.body))); return audio();
    }) as typeof fetch });
  seedDemoDatabase(r.db, r.contracts);
  const headers = { "x-actor-id": "kid_santi" };
  try {
    const proposal = await r.app.inject({ method: "POST", url: "/api/v1/solicitudes", headers,
      payload: { billetera_id: "kid_santi", idempotency_key: "bk43_audio_test_0001", tipo: "compra",
        monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" }, categoria: "libros",
        comercio: { nombre: "Librería privada" }, contexto: { solicitud_nino: "mensaje privado del niño" } } });
    assert.equal(proposal.statusCode, 200);
    const explanation = await r.app.inject({ method: "POST", url: "/api/v1/pombo/explicar", headers,
      payload: { billetera_id: "kid_santi", propuesta_id: proposal.json().propuesta_id } });
    assert.equal(explanation.statusCode, 200);
    assert.ok(explanation.json().respuesta_voz_id);
    const payload = { billetera_id: "kid_santi", respuesta_id: explanation.json().respuesta_voz_id };
    const off = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers, payload });
    assert.equal(off.statusCode, 204); assert.equal(sent.length, 0);
    await r.app.inject({ method: "PUT", url: "/api/v1/billeteras/kid_santi/politica",
      headers: { "x-actor-id": "usr_mama_demo" }, payload: { voz_pombo_habilitada: true } });
    const spoken = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers, payload });
    assert.equal(spoken.statusCode, 200);
    assert.equal(spoken.headers["content-type"], "audio/mpeg");
    assert.equal(spoken.rawPayload.length, 6);
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["output_format", "speed", "text", "voice_id"]);
    assert.ok(!JSON.stringify(sent[0]).includes("mensaje privado"));
    assert.ok(!JSON.stringify(sent[0]).includes("Librería privada"));
    const replay = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers, payload });
    assert.equal(replay.statusCode, 200); assert.equal(sent.length, 1);
    const unknown = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers,
      payload: { ...payload, respuesta_id: "otra-respuesta" } });
    assert.equal(unknown.statusCode, 204);
  } finally { await r.close(); }
});

test("Sol: tiempo máximo también cancela una petición que no responde", async () => {
  const client = new SolClient("test-only", (async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(new Error("provider timeout")), { once: true });
  })) as typeof fetch, 15);
  await assert.rejects(collect(client.speech("Hola.", "catalog-test-only")), SolError);
});

test("Privacidad: preserva partículas comunes y oculta nombres compuestos/cortos", () => {
  assert.equal(speechText("Tu pedido de la tienda está listo.", ["Titular de prueba", "Kiosco La Esquina"]), "Tu pedido de la tienda está listo.");
  assert.equal(speechText("María de la Cruz y Li pueden ahorrar.", ["María de la Cruz", "Li"]), "amigo y amigo pueden ahorrar.");
  assert.equal(speechText("¡María! Guardá lo de la semana.", ["María de la Cruz"]), "¡amigo! Guardá lo de la semana.");
});

test("Voz: falta de saldo o error de consulta no consume la respuesta", async () => {
  for (const first of ["sin_saldo", "error"]) {
    let metadata=0, syntheses=0;
    const service=new SpeechService(env,null,fixedNow,(async url=>{
      if(String(url).endsWith("/balance")){
        if(++metadata===1){if(first==="error")throw Error("network");return Response.json({free_remaining:0});}
        return Response.json(free);
      }
      syntheses++;return audio();
    }) as typeof fetch);
    const id=service.register("kid","10_13","Hola.",[])!;
    assert.equal((await collect(service.audio(id,"kid"))).length,0);
    assert.equal((await collect(service.audio(id,"kid"))).length,6);
    assert.equal(syntheses,1);
  }
});

test("Voz: síntesis enviada sin bytes no se reenvía ni reinicia cuota", async()=>{
  let calls=0;
  const service=new SpeechService(env,null,fixedNow,(async url=>{
    if(String(url).endsWith("/balance"))return Response.json(free);
    calls++;throw Error("respuesta perdida");
  }) as typeof fetch);
  const id=service.register("kid","10_13","Hola.",[])!;
  await collect(service.audio(id,"kid"));await collect(service.audio(id,"kid"));
  assert.equal(calls,1);
});


test("Privacidad: montos y fechas válidas se leen; teléfonos y contacto se bloquean",()=>{
  for(const text of ["Tenés $ 1.500.000 disponibles.","El total es 12.500.000 COP.","Son COP 15000000.","La fecha es 2026-11-29.","Cuesta $ 15.000.000 el 2026-11-29."])
    assert.equal(speechText(text,[]),text);
  for(const text of ["Llamá al +54 11 1234 5678","Contacto 1123456789","Teléfono $ 1.500.000","DNI 12345678","Tenés $ 1.500.000; llamá al +54 11 1234 5678"])
    assert.equal(speechText(text,[]),null);
});

for(const enabled of [false,true])test(`HTTP voz: nombres de la familia solamente, consultas ${enabled?"activadas":"omitidas si apagada"}`,async()=>{
 const r=buildServer({rawEnv:{APP_ENV:"test",...env,POMBO_VOICE_ENABLED:String(enabled)},sqlitePathOverride:":memory:",clock:fixedNow});
 seedDemoDatabase(r.db,r.contracts);
 const original=SpeechService.prototype.register;
 let captured:readonly string[]=[];
 SpeechService.prototype.register=function(wallet,stage,text,privateValues){captured=privateValues;return original.call(this,wallet,stage,text,privateValues);};
 try{
  r.db.prepare("INSERT INTO familias(familia_id,nombre,pais,zona_horaria,moneda,exponente,creada_en) VALUES('otra_familia','Otra','CO','America/Bogota','COP',0,?)").run(fixedNow().toISOString());
  r.db.prepare("INSERT INTO usuarios(usuario_id,familia_id,rol,nombre,edad,plantilla_edad,permisos_json,creado_en) VALUES('otro_hijo','otra_familia','hijo','NombreAjeno',11,'10_13','[]',?)").run(fixedNow().toISOString());
  r.db.prepare("INSERT INTO perfiles_kids_detalle(usuario_id,familia_id,apodo,avatar_id,actualizado_en) VALUES('otro_hijo','otra_familia','ApodoAjeno','avatar',?)").run(fixedNow().toISOString());
  const headers={"x-actor-id":"kid_santi","idempotency-key":`voice_family_${enabled}_001`};
  const proposal=await r.app.inject({method:"POST",url:"/api/v1/solicitudes",headers,payload:{billetera_id:"kid_santi",tipo:"compra",categoria:"libros",monto:{unidades_menores:100,exponente:2,moneda:"ARS"},comercio:{nombre:"Librería"}}});
  let reads=0;const prepare=r.db.prepare.bind(r.db);
  r.db.prepare=(sql:string)=>{if(sql.startsWith("SELECT nombre FROM usuarios")||sql.startsWith("SELECT apodo FROM perfiles_kids_detalle"))reads++;return prepare(sql);};
  const response=await r.app.inject({method:"POST",url:"/api/v1/pombo/explicar",headers,payload:{billetera_id:"kid_santi",propuesta_id:proposal.json().propuesta_id}});
  assert.equal(response.statusCode,200);
  if(enabled){assert.equal(reads,2);assert.ok(captured.some(name=>name.includes("Santi")));assert.ok(!captured.includes("NombreAjeno"));assert.ok(!captured.includes("ApodoAjeno"));}
  else {assert.equal(reads,0);assert.equal(captured.length,0);assert.equal(response.json().respuesta_voz_id,null);}
 }finally{SpeechService.prototype.register=original;await r.close();}
});

test("Privacidad: no reemplaza palabras comunes de apellidos o nombres compuestos",()=>{
 assert.equal(speechText("Tu pago de prueba está en revisión.",["Titular de prueba","Cotutor de prueba"]),"Tu pago de prueba está en revisión.");
 assert.equal(speechText("La luna trae paz; mirá la cruz del mapa.",["Ana Paz","Juan Luna","María de la Cruz"]),"La luna trae paz; mirá la cruz del mapa.");
 assert.equal(speechText("Ana Paz y Juan, tu pedido está listo.",["Ana Paz","Juan Luna"]),"amigo y amigo, tu pedido está listo.");
});

test("HTTP: el chat de Pombo (/pombo/interpretar) también ofrece voz de su respuesta validada", async () => {
  const sent: Record<string, unknown>[] = [];
  const r = buildServer({ rawEnv: { APP_ENV: "test", ...env }, sqlitePathOverride: ":memory:", clock: fixedNow,
    speechFetch: (async (url, init) => {
      if (String(url).endsWith("/balance")) return Response.json(free);
      sent.push(JSON.parse(String(init?.body))); return audio();
    }) as typeof fetch });
  seedDemoDatabase(r.db, r.contracts);
  const headers = { "x-actor-id": "kid_santi" };
  try {
    const chat = await r.app.inject({ method: "POST", url: "/api/v1/pombo/interpretar", headers,
      payload: { billetera_id: "kid_santi", mensaje_nino: "mensaje secreto del chat" } });
    assert.equal(chat.statusCode, 200);
    const id = chat.json().respuesta_voz_id;
    assert.ok(id);
    await r.app.inject({ method: "PUT", url: "/api/v1/billeteras/kid_santi/politica",
      headers: { "x-actor-id": "usr_mama_demo" }, payload: { voz_pombo_habilitada: true } });
    const spoken = await r.app.inject({ method: "POST", url: "/api/v1/pombo/voz", headers,
      payload: { billetera_id: "kid_santi", respuesta_id: id } });
    assert.equal(spoken.statusCode, 200);
    assert.equal(sent.length, 1);
    assert.ok(!JSON.stringify(sent[0]).includes("mensaje secreto"));
  } finally { await r.close(); }
});

test("Sol: un archivo de uso con una entrada nula bloquea el gasto sin tumbar el servidor", () => {
  const usagePath = path.join(mkdtempSync(path.join(tmpdir(), "bk43-null-")), "usage.json");
  writeFileSync(usagePath, JSON.stringify({ day: "2026-11-29", characters: 0, kids: { kid_santi: null } }));
  const service = new SpeechService(env, usagePath, fixedNow, (async () => Response.json(free)) as typeof fetch);
  assert.equal(service.available("10_13"), false);
  assert.equal(service.register("kid_santi", "10_13", "Hola.", []), null);
});
