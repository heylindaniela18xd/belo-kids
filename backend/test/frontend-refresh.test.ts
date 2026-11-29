import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";

test("Refresco visual: conserva desplazamiento y foco sin reiniciar animaciones", () => {
  const source = readFileSync(path.join(resolveRepoRootFromModuleDir(import.meta.dirname), "frontend/app-shared.js"), "utf8");
  const active = { id: "detalle" };
  let focused = false, pagePosition: { left: number; top: number } | null = null;
  const main = { scrollTop: 170, scrollLeft: 8, children: [] as Array<{ style: { animation?: string } }>, contains: (element: unknown) => element === active };
  const context = vm.createContext({ window: { scrollX: 0, scrollY: 240, scrollTo: (options: { left: number; top: number }) => { pagePosition = options; } },
    document: { activeElement: active, getElementById: (id: string) => id === active.id ? { focus: (options: { preventScroll: boolean }) => { focused = options.preventScroll; } } : null } });
  vm.runInContext(source, context);
  context.window.BeloKidsShared.refreshView(main, () => {
    main.scrollTop = 0; main.scrollLeft = 0;
    main.children = [{ style: {} }];
  });
  assert.equal(main.scrollTop, 170); assert.equal(main.scrollLeft, 8);
  assert.equal(main.children[0].style.animation, "none");
  assert.equal(focused, true);
  assert.equal(pagePosition!.top, 240); assert.equal(pagePosition!.left, 0);
});
