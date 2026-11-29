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
  let id = 0;
  const captions = context.window.PomboCaptions.create(element, {
    reduced: { matches: reduced },
    schedule: (callback: () => void, ms: number) => { jobs.set(++id, { callback, ms }); return id; },
    cancel: (key: number) => jobs.delete(key),
  });
  function next() { const [key, job] = [...jobs][0]; jobs.delete(key); job.callback(); return job.ms; }
  return { api: context.window.PomboCaptions, captions, element, jobs, next };
}

test("Subtítulos Pombo: fragmentos conservan todas las palabras y signos de una respuesta larga", () => {
  const f = fixture();
  const text = "Podés guardar una parte de tu mesada. Tu familia puede ayudarte a elegir una cantidad. ".repeat(8);
  const parts = f.api.split(text) as string[];
  assert.ok(parts.length > 2);
  assert.ok(parts.every(part => part.length <= 48 && part.split(" ").length <= 7));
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
    while (f.element.textContent !== part) assert.equal(f.next(), 28);
    seen.push(f.element.textContent);
    assert.ok(f.next() >= 2800);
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
