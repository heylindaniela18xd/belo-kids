import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { buildServer } from "../src/server.ts";

const root = resolveRepoRootFromModuleDir(import.meta.dirname);
const motionSource = readFileSync(path.join(root, "frontend/pombo-motion.js"), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

class Video extends EventTarget {
  hidden = true; muted = false; preload = "none"; loop = false; paused = true; currentTime = 0;
  srcValue: string | null = null;
  requests: string[] = [];
  onended: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  onerror: (() => void) | null = null;
  supported = true; fail = false;
  set src(value: string) { this.srcValue = value; }
  hasAttribute() { return this.srcValue !== null; }
  removeAttribute() { this.srcValue = null; }
  load() {
    if (!this.srcValue) return;
    this.requests.push(this.srcValue);
    queueMicrotask(() => this.dispatchEvent(new Event(this.fail ? "error" : "loadeddata")));
  }
  canPlayType() { return this.supported ? "probably" : ""; }
  pause() { this.paused = true; }
  async play() { this.paused = false; }
}

function fixture() {
  let open = false, alpha = 0, ends = 0;
  const reduced = { matches: false };
  const entry = new Video(), loop = new Video();
  const stage = { dataset: {} as Record<string, string>, setAttribute() {} };
  const context = vm.createContext({ window: {}, AbortController, setTimeout, clearTimeout,
    document: { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data: [0, 0, 0, alpha] }) }) }) } });
  vm.runInContext(motionSource, context);
  const motion = context.window.PomboMotion.create({ stage, image: { alt: "Pombo" }, entry, loop, reduced,
    isOpen: () => open, onEntryEnd: () => { ends++; } });
  return { motion, stage, entry, loop, reduced, open: () => { open = true; }, opaque: () => { alpha = 255; }, ends: () => ends };
}

test("Pombo motion: cero videos antes de abrir, solo etapa seleccionada y entrada → bucle", async () => {
  const f = fixture();
  await f.motion.show("reposo", "6_9");
  assert.equal(f.entry.requests.length + f.loop.requests.length, 0);
  f.open(); await f.motion.show("entrada", "6_9");
  assert.equal(f.entry.paused, false); assert.equal(f.stage.dataset.video, "true");
  assert.ok(f.entry.requests[0].endsWith("/bebe/pombo-bebe-entrada.webm"));
  assert.equal(f.stage.dataset.framing, "peek");
  f.entry.currentTime = 1.8; f.entry.ontimeupdate?.();
  assert.equal(f.stage.dataset.framing, "center");
  assert.equal(f.loop.requests.length, 0);
  f.entry.currentTime = 6.4; f.entry.ontimeupdate?.(); await tick();
  assert.equal(f.loop.paused, true); assert.equal(f.loop.requests.length, 1);
  f.entry.onended?.(); assert.equal(f.ends(), 1);
  await f.motion.show("reposo", "6_9");
  assert.equal(f.entry.hidden, true); assert.equal(f.loop.hidden, false); assert.equal(f.loop.loop, true);
  assert.equal(f.loop.paused, false); assert.equal(f.loop.requests.length, 1);
  f.motion.close(); assert.equal(f.entry.srcValue, null); assert.equal(f.loop.srcValue, null);
  assert.equal(f.loop.paused, true); assert.equal(f.stage.dataset.video, "false");
});

test("Pombo motion: reduced-motion no descarga y un cambio de preferencia detiene el video", async () => {
  const f = fixture(); f.open(); f.reduced.matches = true;
  await f.motion.show("entrada", "10_13"); await tick();
  assert.equal(f.entry.requests.length + f.loop.requests.length, 0);
  assert.equal(f.ends(), 1); assert.equal(f.stage.dataset.video, "false");
  f.reduced.matches = false; await f.motion.show("responde", "10_13");
  assert.equal(f.loop.paused, false);
  f.reduced.matches = true; await f.motion.show("responde", "10_13");
  assert.equal(f.loop.paused, true); assert.equal(f.loop.srcValue, null);
  f.motion.close();
});

test("Pombo motion: alfa opaco, códec ausente y error conservan la pose PNG", async () => {
  for (const mode of ["opaque", "unsupported", "error"]) {
    const f = fixture(); f.open();
    if (mode === "opaque") f.opaque();
    if (mode === "unsupported") f.entry.supported = false;
    if (mode === "error") f.entry.fail = true;
    await f.motion.show("entrada", "14_17");
    assert.equal(f.stage.dataset.video, "false"); assert.equal(f.entry.paused, true);
    if (mode === "unsupported") assert.equal(f.entry.requests.length, 0);
    f.motion.close();
  }
});

test("Pombo motion: estados del agente y cambio de etapa cancelan el clip anterior", async () => {
  const f = fixture(); f.open();
  const starting = f.motion.show("entrada", "6_9");
  await f.motion.show("pensando", "6_9"); await starting;
  assert.equal(f.stage.dataset.video, "false"); assert.equal(f.entry.paused, true);
  for (const age of ["6_9", "10_13", "14_17"]) {
    await f.motion.show("responde", age);
    assert.equal(f.loop.paused, false);
    await f.motion.show("protege", age);
    assert.equal(f.loop.paused, true); assert.equal(f.loop.srcValue, null);
  }
  assert.ok(f.loop.requests.some(url => url.includes("/bebe/")));
  assert.ok(f.loop.requests.some(url => url.includes("/nino/")));
  assert.ok(f.loop.requests.some(url => url.includes("/adolescente/")));
  f.motion.close();
});

test("HTTP video: tipo, rangos Safari, sufijo, HEAD e intervalos inválidos", async () => {
  const r = buildServer({ rawEnv: { APP_ENV: "test" }, sqlitePathOverride: ":memory:" });
  const url = "/app/assets/pombo/nino/pombo-nino-entrada.webm";
  try {
    const all = await r.app.inject({ url });
    assert.equal(all.statusCode, 200); assert.equal(all.headers["content-type"], "video/webm");
    assert.equal(all.headers["accept-ranges"], "bytes");
    assert.equal(all.headers["x-frame-options"], "DENY"); assert.ok(all.headers["content-security-policy"]);
    const range = await r.app.inject({ url, headers: { range: "bytes=0-15" } });
    assert.equal(range.statusCode, 206); assert.equal(range.rawPayload.length, 16);
    assert.equal(range.headers["x-frame-options"],all.headers["x-frame-options"]); assert.equal(range.headers["content-security-policy"],all.headers["content-security-policy"]);
    assert.equal(range.headers["content-range"], `bytes 0-15/${all.rawPayload.length}`);
    assert.deepEqual(range.rawPayload, all.rawPayload.subarray(0, 16));
    const suffix = await r.app.inject({ url, headers: { range: "bytes=-10" } });
    assert.equal(suffix.statusCode, 206); assert.deepEqual(suffix.rawPayload, all.rawPayload.subarray(-10));
    const head = await r.app.inject({ method: "HEAD", url });
    assert.equal(head.statusCode, 200); assert.equal(head.rawPayload.length, 0);
    for (const value of ["bytes=999999999-", "bytes=-0"]) {
      const bad = await r.app.inject({ url, headers: { range: value } });
      assert.equal(bad.statusCode, 416); assert.equal(bad.headers["content-range"], `bytes */${all.rawPayload.length}`);
    }
    for (const value of ["bytes=10-2", "bytes=0-1,3-4", "bytes=-", "bytes=oops", "anything"]) {
      const ignored = await r.app.inject({ url, headers: { range: value } });
      assert.equal(ignored.statusCode, 200); assert.equal(ignored.headers["content-range"], undefined);
      assert.deepEqual(ignored.rawPayload, all.rawPayload);
    }
    const partialHead = await r.app.inject({ method: "HEAD", url, headers: { range: "bytes=0-15" } });
    assert.equal(partialHead.statusCode, 206); assert.equal(partialHead.rawPayload.length, 0);
    assert.equal(partialHead.headers["content-length"], "16");
  } finally { await r.close(); }
});
