import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";

// DOM mínimo: alcanza para la tarjeta, que se arma con createElement y append.
interface FakeNode {
  tagName: string; className: string; innerHTML: string; type: string; disabled: boolean;
  dataset: Record<string, string>; attrs: Record<string, string>; children: FakeNode[]; parent: FakeNode | null;
  scrollTop: number; scrollHeight: number; listeners: Record<string, () => unknown>;
  setAttribute(name: string, value: string): void; append(...nodes: FakeNode[]): void; remove(): void;
  addEventListener(name: string, fn: () => unknown): void;
}
function fakeNode(tagName: string): FakeNode {
  const node: FakeNode = {
    tagName, className: "", innerHTML: "", type: "", disabled: false, dataset: {}, attrs: {}, children: [], parent: null,
    scrollTop: 0, scrollHeight: 100, listeners: {},
    setAttribute(name, value) { node.attrs[name] = value; },
    append(...nodes) { for (const child of nodes) { child.parent = node; node.children.push(child); } },
    remove() { if (node.parent) node.parent.children = node.parent.children.filter(c => c !== node); node.parent = null; },
    addEventListener(name, fn) { node.listeners[name] = fn; },
  };
  return node;
}
function all(node: FakeNode): FakeNode[] { return [node, ...node.children.flatMap(all)]; }
function text(node: FakeNode): string { return all(node).map(n => n.innerHTML).join(" "); }
function button(card: FakeNode, label: string): FakeNode {
  const found = all(card).find(n => n.tagName === "button" && n.innerHTML === label);
  assert.ok(found, `Falta el botón ${label}`);
  return found!;
}

function harness(fetchImpl: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<unknown>) {
  const root = resolveRepoRootFromModuleDir(import.meta.dirname);
  const context = vm.createContext({ window: {} as Record<string, unknown>, document: { createElement: fakeNode }, fetch: fetchImpl, Intl, crypto });
  vm.runInContext(readFileSync(path.join(root, "frontend/app-shared.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(root, "frontend/pombo-suggestion.js"), "utf8"), context);
  return context.window as { PomboSuggestion: { render(container: FakeNode, data: unknown, opts: unknown): FakeNode | null } };
}

const SUGERIDA = {
  billetera_id: "kid_santi", tipo: "compra", monto: { unidades_menores: 1200000, exponente: 2, moneda: "ARS" },
  categoria: "libros", recurrente: false, comercio: { nombre: "<b>Libreria</b>" }, contexto: { solicitud_nino: "un libro" },
};
const formatAmount = (m: { unidades_menores: number; exponente: number }) => `$${m.unidades_menores / 10 ** m.exponente}`;

test("Tarjeta de Pombo: muestra lo entendido escapado y al confirmar envía el cuerpo sugerido a /solicitudes", async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
  const win = harness(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body ?? "null") });
    return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ propuesta_id: "prop_1", estado: "pendiente_aprobacion" }) };
  });
  const container = fakeNode("div");
  let sent: unknown = null;
  const card = win.PomboSuggestion.render(container, { solicitud_sugerida: SUGERIDA, solicitud_sugerida_aviso: null },
    { wallet: { saldo: { estado_billetera: "activa" } }, actorId: "kid_santi", realDemo: null, formatAmount, onSent: (res: unknown) => { sent = res; } })!;
  assert.ok(card);
  assert.equal(container.children[0], card);
  assert.match(text(card), /Pombo entendió:/);
  assert.match(text(card), /&lt;b&gt;Libreria&lt;\/b&gt; por \$12000/);
  assert.doesNotMatch(text(card), /<b>Libreria/);

  const send = button(card, "Enviar este pedido");
  assert.equal(send.disabled, false);
  const pending = send.listeners.click();
  assert.equal(send.disabled, true, "se deshabilita mientras envía");
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/solicitudes");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["x-actor-id"], "kid_santi");
  assert.match(calls[0].headers["Idempotency-Key"], /^pombo_/);
  assert.deepEqual(calls[0].body, SUGERIDA);
  assert.deepEqual(sent, { propuesta_id: "prop_1", estado: "pendiente_aprobacion" });
  assert.ok(!all(card).some(n => n.innerHTML === "Enviar este pedido"), "ya no se puede reenviar");
  assert.ok(button(card, "Ver mi pedido"));
});

test("Tarjeta de Pombo: 'No, así no' no envía nada y la demo real bloquea importes sobre el máximo", async () => {
  let fetches = 0;
  const win = harness(async () => { fetches++; throw new Error("no debería enviarse"); });
  const container = fakeNode("div");
  const card = win.PomboSuggestion.render(container, { solicitud_sugerida: SUGERIDA, solicitud_sugerida_aviso: null },
    { wallet: { saldo: { estado_billetera: "activa" } }, actorId: "kid_santi", realDemo: null, formatAmount })!;
  button(card, "No, así no").listeners.click();
  assert.match(text(card), /no envié nada/);
  assert.ok(!all(card).some(n => n.tagName === "button"));

  const cop = { ...SUGERIDA, tipo: "transferencia_p2p", categoria: "otros", comercio: undefined,
    monto: { unidades_menores: 2000, exponente: 0, moneda: "COP" }, contraparte: { contacto_id: "demo_shop", nombre: "Tienda de prueba" } };
  const blocked = win.PomboSuggestion.render(container, { solicitud_sugerida: cop, solicitud_sugerida_aviso: { codigo: "supera_maximo_demo", max_payment: 1500 } },
    { wallet: { saldo: { estado_billetera: "activa" } }, actorId: "kid_santi", realDemo: { enabled: true, ready: true, max_payment: 1500 }, formatAmount })!;
  assert.match(text(blocked), /Tienda de prueba por \$2000/);
  assert.match(text(blocked), /Supera el máximo de \$1500/);
  const send = button(blocked, "Enviar este pedido");
  assert.equal(send.disabled, true);
  await send.listeners.click();
  assert.equal(fetches, 0);

  assert.equal(win.PomboSuggestion.render(container, { solicitud_sugerida: null }, {}), null);
});

test("Tarjeta de Pombo: solo la última sugerencia queda enviable y el bloqueo se revalida al enviar", async () => {
  let posts = 0;
  const w = harness(async () => { posts++; return { ok: true, status: 200, json: async () => ({ estado: "ejecutada" }) }; });
  const container = fakeNode("div");
  let congelada = false;
  const opts = { actorId: "kid_santi", realDemo: null, formatAmount, wallet: { saldo: { estado_billetera: "activa" } },
    current: () => ({ wallet: { saldo: { estado_billetera: congelada ? "congelada" : "activa" } } }) };
  const primera = w.PomboSuggestion.render(container, { solicitud_sugerida: SUGERIDA }, opts)!;
  const segunda = w.PomboSuggestion.render(container, { solicitud_sugerida: SUGERIDA }, opts)!;
  assert.ok(!all(primera).some(n => n.tagName === "button" && n.innerHTML === "Enviar este pedido"));
  assert.match(text(primera), /sugerencia nueva/);
  congelada = true;
  await button(segunda, "Enviar este pedido").listeners.click();
  assert.equal(posts, 0);
  assert.match(text(segunda), /en pausa/);
});
