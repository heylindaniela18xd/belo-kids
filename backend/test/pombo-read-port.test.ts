import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import { DomainError } from "../src/families/authorization.ts";
import { FamiliesService } from "../src/families/service.ts";
import { LedgerService } from "../src/ledger/service.ts";
import { LocalPomboReadPort } from "../src/orchestrator/pombo-read-port.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

const BILLETERA = "kid_santi";

function setup() {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  seedDemoDatabase(db, contracts);
  const families = new FamiliesService({ db, contracts, repoRoot: REPO_ROOT });
  const ledger = new LedgerService({ db, contracts, families });
  const port = new LocalPomboReadPort(ledger);
  return { db, families, ledger, port };
}

test("el puerto entrega el saldo resumido de la billetera autorizada (datos sintéticos repetibles)", () => {
  const { families, port } = setup();
  const madre = families.resolveActorSession("usr_mama_demo");

  const a = port.leerSaldo(madre, BILLETERA);
  const b = port.leerSaldo(madre, BILLETERA);
  assert.deepEqual(a, b); // repetible

  assert.equal(typeof a.disponible, "number");
  assert.equal(typeof a.reservado, "number");
  assert.equal(typeof a.ahorrado_en_metas, "number");
  assert.ok(a.estado_billetera === "activa" || a.estado_billetera === "congelada");
  assert.equal(a.moneda.length, 3);
});

test("el niño dueño puede leer su propia billetera", () => {
  const { families, port } = setup();
  const nino = families.resolveActorSession("kid_santi");
  const saldo = port.leerSaldo(nino, BILLETERA);
  assert.ok(saldo.disponible >= 0);
});

test("un actor de otra familia no puede leer la billetera (se corta por permisos)", () => {
  const { db, families, port } = setup();
  // Creamos un usuario de otra familia directamente en la base sintética.
  db.prepare(
    `INSERT INTO familias (familia_id, nombre, pais, zona_horaria, moneda, exponente, creada_en)
     VALUES ('fam_otra', 'Otra', 'AR', 'America/Argentina/Buenos_Aires', 'ARS', 2, '2026-11-28T12:00:00.000Z')`
  ).run();
  db.prepare(
    `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
     VALUES ('usr_ajeno', 'fam_otra', 'padre', 'Ajeno', 40, NULL, '["*"]', '2026-11-28T12:00:00.000Z')`
  ).run();
  const ajeno = families.resolveActorSession("usr_ajeno");

  assert.throws(() => port.leerSaldo(ajeno, BILLETERA), (e: unknown) => e instanceof DomainError);
});

test("leerUltimosMovimientos respeta el tope duro de 10 aunque se pida más", () => {
  const { families, port } = setup();
  const madre = families.resolveActorSession("usr_mama_demo");
  const movs = port.leerUltimosMovimientos(madre, BILLETERA, 999);
  assert.ok(movs.length <= 10);
  for (const m of movs) {
    // Cada movimiento es una vista acotada: solo campos permitidos.
    assert.deepEqual(
      Object.keys(m).sort(),
      ["etiqueta", "exponente", "moneda", "tipo", "ts", "unidades_menores"]
    );
  }
});

test("leerReglasVigentes expone solo el resumen de política y contactos p2p aprobados", () => {
  const { families, port } = setup();
  const madre = families.resolveActorSession("usr_mama_demo");
  const reglas = port.leerReglasVigentes(madre, BILLETERA);
  assert.equal(typeof reglas.politica_version, "number");
  assert.ok(Array.isArray(reglas.reglas));
  assert.ok(Array.isArray(reglas.contactos_p2p_aprobados));
  assert.ok(["cachorro", "junior", "urbano"].includes(
    reglas.plantilla_edad === "6_9" ? "cachorro" : reglas.plantilla_edad === "10_13" ? "junior" : "urbano"
  ));
});

test("leerMetas devuelve las metas activas con sus campos acotados", () => {
  const { families, port } = setup();
  const madre = families.resolveActorSession("usr_mama_demo");
  const metas = port.leerMetas(madre, BILLETERA);
  for (const meta of metas) {
    assert.deepEqual(
      Object.keys(meta).sort(),
      ["acumulado", "meta_id", "nombre", "objetivo", "porcentaje_mesada"]
    );
  }
});

test("el puerto de lectura no expone ningún método de escritura (aprobar/ejecutar/congelar)", () => {
  const { port } = setup();
  const nombres = [
    ...Object.getOwnPropertyNames(Object.getPrototypeOf(port)),
    ...Object.getOwnPropertyNames(port),
  ];
  // Ningún método del puerto permite mutar.
  const prohibidos = /aprob|ejecut|congel|descongel|reserv|debit|mesada|transfer|write|crear|actualizar/i;
  const violaciones = nombres.filter((n) => n !== "constructor" && prohibidos.test(n));
  assert.deepEqual(violaciones, [], `El puerto no debe exponer métodos de escritura: ${violaciones}`);

  // El puerto solo tiene las cuatro lecturas permitidas.
  const metodos = nombres.filter(
    (n) => n !== "constructor" && typeof (port as unknown as Record<string, unknown>)[n] === "function"
  );
  assert.deepEqual(
    metodos.sort(),
    ["leerMetas", "leerReglasVigentes", "leerSaldo", "leerUltimosMovimientos"]
  );
});
