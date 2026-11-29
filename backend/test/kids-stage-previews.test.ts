import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";

const root = resolveRepoRootFromModuleDir(import.meta.dirname);
const previewSource = readFileSync(path.join(root, "frontend/design/stage-previews.js"), "utf8");
const apiSource = readFileSync(path.join(root, "frontend/app-shared.js"), "utf8");

function contextFor(search: string) {
  let calls = 0;
  const context = vm.createContext({ window: {}, location: { search }, URLSearchParams,
    fetch: async () => { calls++; return Response.json({ ok: true }); } });
  vm.runInContext(previewSource, context);
  vm.runInContext(apiSource, context);
  return { context, calls: () => calls };
}

test("Kids: las tres presentaciones preservan edad, tema y datos aislados sin cuentas del backend", () => {
  for (const [stage, template, age] of [["puppy", "6_9", 7], ["junior", "10_13", 11], ["urban", "14_17", 16]] as const) {
    const { context, calls } = contextFor(`?vista=${stage}`);
    const preview = context.window.BeloKidsStagePreview;
    const wallet = preview.wallet();
    assert.equal(preview.age, age); assert.equal(wallet.hijo.plantilla_edad, template);
    assert.equal(wallet.hijo.edad, age); assert.equal(wallet.preview, true);
    assert.ok(wallet.billetera_id.startsWith("preview_"));
    assert.equal(wallet.politica.voz_pombo_habilitada, false);
    assert.equal(wallet.politica.voz_pombo_disponible, false);
    wallet.hijo.edad = 99;
    assert.equal(preview.wallet().hijo.edad, age);
    assert.equal(calls(), 0);
  }
});

test("Kids: sin selector válido se conserva la vista conectada, incluso con claves de prototipo", () => {
  for (const search of ["", "?vista=no-existe", "?vista=constructor", "?vista=__proto__"]) {
    const { context } = contextFor(search);
    assert.equal(context.window.BeloKidsStagePreview, null);
  }
});

test("Kids: las vistas de edad bloquean escrituras antes de fetch; la vista conectada mantiene el cliente", async () => {
  const preview = contextFor("?vista=puppy");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(preview.context.window.BeloKidsShared.apiFetch("/solicitudes", { method }), /vista de ejemplo/);
  }
  assert.equal(preview.calls(), 0);
  const connected = contextFor("");
  const result = await connected.context.window.BeloKidsShared.apiFetch("/session", { method: "GET" });
  assert.equal(result.ok, true); assert.equal(connected.calls(), 1);
});
