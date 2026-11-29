import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";

const source = readFileSync(path.join(resolveRepoRootFromModuleDir(import.meta.dirname), "frontend/pombo-captions.js"), "utf8");
function fixture(reduced = false) {
  const context = vm.createContext({ window: {} });
  vm.runInContext(source, context);
  const element = { hidden: true, textContent: "", dataset: {} as Record<string, string> };
  const jobs = new Map<number, { callback: () => void; ms: number }>();
  let id = 0, fid = 0;
  const frames = new Map<number, () => void>();
  const captions = context.window.PomboCaptions.create(element, {
    reduced: { matches: reduced },
    schedule: (callback: () => void, ms: number) => { jobs.set(++id, { callback, ms }); return id; },
    cancel: (key: number) => jobs.delete(key),
    frame: (callback: () => void) => { frames.set(++fid, callback); return fid; },
    cancelFrame: (key: number) => frames.delete(key),
  });
  function next() { const [key, job] = [...jobs][0]; jobs.delete(key); job.callback(); return job.ms; }
  function tick() { const [key, cb] = [...frames][0]; frames.delete(key); cb(); }
  return { frames, tick, api: context.window.PomboCaptions, captions, element, jobs, next };
}

test("Subtítulos Pombo: fragmentos conservan todas las palabras y signos de una respuesta larga", () => {
  const f = fixture();
  const text = "Podés guardar una parte de tu mesada. Tu familia puede ayudarte a elegir una cantidad. ".repeat(8);
  const parts = f.api.split(text) as string[];
  assert.ok(parts.length > 2);
  assert.ok(parts.every(part => part.length <= 42 && part.split(" ").length <= 3));
  assert.equal(parts.join(" "), text.trim());
  const longWord = "a".repeat(120);
  assert.equal(f.api.split(longWord)[0], longWord);
});

test("Subtítulos Pombo: tiempo de lectura, desvanecimiento y avance sin perder texto", () => {
  const f = fixture();
  const text = "Una frase para aprender a guardar un poquito. Otra frase para mirar tus metas con la familia.";
  const parts = f.api.split(text) as string[];
  f.captions.start(text);
  const seen = [];
  for (const part of parts) {
    assert.equal(f.element.hidden, false);
    assert.equal(f.element.textContent, Array.from(part)[0]);
    while (f.element.textContent !== part) assert.equal(f.next(), 15);
    seen.push(f.element.textContent);
    assert.ok(f.next() >= 1200);
    assert.equal(f.element.dataset.fading, "true");
    assert.equal(f.next(), 400);
  }
  assert.equal(seen.join(" "), text);
  assert.equal(f.element.hidden, true);
  assert.equal(f.jobs.size, 0);
});

test("Subtítulos Pombo: reemplazar respuesta o volver al chat cancela la secuencia anterior; reduced-motion sin fundido", () => {
  const f = fixture(true);
  f.captions.start("Respuesta anterior.");
  f.captions.start("Respuesta nueva.");
  assert.equal(f.jobs.size, 1);
  assert.equal(f.element.textContent, "Respuesta nueva.");
  f.next(); assert.equal(f.next(), 0);
  assert.equal(f.element.hidden, true);
  f.captions.start("Otra respuesta."); f.captions.stop();
  assert.equal(f.jobs.size, 0);
  assert.equal(f.element.textContent, "");
  assert.equal(f.element.hidden, true);
});


test("Subtítulos Pombo: cancelar durante la escritura no deja letras de la respuesta anterior", () => {
  const f = fixture();
  f.captions.start("Primera respuesta para leer.");
  assert.equal(f.element.textContent, "P");
  f.next(); assert.equal(f.element.textContent, "Pr");
  f.captions.start("Nueva respuesta.");
  assert.equal(f.element.textContent, "N");
  assert.equal(f.jobs.size, 1);
  f.captions.stop(); assert.equal(f.jobs.size, 0);
  assert.equal(f.element.textContent, "");
});

function synced(reduced = false) {
  const f = fixture(reduced);
  const clock = { currentTime: 0, duration: NaN };
  return { ...f, clock, follow: (text: string) => f.captions.follow(text, () => clock) };
}
const FOLLOW_TEXT = "Una frase para aprender a guardar un poquito. Otra frase para mirar tus metas con la familia.";

test("Subtítulos Pombo: con duración conocida las partes avanzan según su proporción de caracteres", () => {
  const f = synced();
  const parts = f.api.split(FOLLOW_TEXT) as string[];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  f.clock.duration = 10;
  f.follow(FOLLOW_TEXT);
  let acc = 0;
  parts.forEach((part, index) => {
    f.clock.currentTime = (acc + 0.5) / total * 10; f.tick();
    assert.equal(f.element.textContent.length > 0 && part.startsWith(f.element.textContent), true);
    f.clock.currentTime = (acc + part.length - 0.1) / total * 10; f.tick();
    assert.equal(f.element.textContent, part, `parte ${index} completa`);
    acc += part.length;
  });
  assert.equal(f.jobs.size, 0);
});

test("Subtítulos Pombo: sin duración usa 15 caracteres por segundo y corrige al conocer la real", () => {
  const f = synced();
  const parts = f.api.split(FOLLOW_TEXT) as string[];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  f.follow(FOLLOW_TEXT);
  f.clock.currentTime = parts[0].length / 15 + 0.01; f.tick();
  assert.ok(parts[1].startsWith(f.element.textContent), "estimación: ya en la parte 2");
  // La duración real es el doble: el mismo instante vuelve a la parte 1.
  f.clock.duration = total / 15 * 2; f.tick();
  assert.ok(parts[0].startsWith(f.element.textContent) && f.element.textContent.length > 0);
  f.clock.duration = Infinity; f.tick();
  assert.ok(parts[1].startsWith(f.element.textContent));
});

test("Subtítulos Pombo: reduced-motion muestra la parte completa y cambia a tiempo", () => {
  const f = synced(true);
  const parts = f.api.split(FOLLOW_TEXT) as string[];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  f.clock.duration = 10; f.follow(FOLLOW_TEXT);
  assert.equal(f.element.textContent, parts[0]);
  f.clock.currentTime = (parts[0].length + 1) / total * 10; f.tick();
  assert.equal(f.element.textContent, parts[1]);
});

test("Subtítulos Pombo: finish muestra la última parte y oculta tras una pausa; stop cancela todo", () => {
  const f = synced();
  const parts = f.api.split(FOLLOW_TEXT) as string[];
  f.clock.duration = 10; f.follow(FOLLOW_TEXT);
  f.captions.finish();
  assert.equal(f.element.textContent, parts[parts.length - 1]);
  assert.equal(f.frames.size, 0);
  f.captions.halt(); assert.equal(f.element.hidden, false, "halt no corta el cierre");
  assert.equal(f.next(), 600);
  assert.equal(f.element.hidden, true);
  f.follow(FOLLOW_TEXT); assert.equal(f.frames.size, 1);
  f.captions.halt();
  assert.equal(f.frames.size, 0); assert.equal(f.jobs.size, 0); assert.equal(f.element.hidden, true);
  f.follow(FOLLOW_TEXT); f.captions.stop(); assert.equal(f.frames.size, 0);
});

test("Subtítulos Pombo: seguir la voz reemplaza el reloj fijo sin duplicar texto", () => {
  const f = synced();
  f.captions.start(FOLLOW_TEXT);
  f.clock.duration = 10; f.follow(FOLLOW_TEXT);
  assert.equal(f.jobs.size, 0);
  assert.equal(f.element.textContent.length, 1);
});
