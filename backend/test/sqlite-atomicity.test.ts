import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { appendAuditEventInTx } from "../src/audit/writer.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import { assertSafeDemoResetPath, seedDemoDatabase } from "../src/db/demo-reset.ts";
import {
  IdempotencyConflictError,
  executeIdempotent,
  openSqliteDatabase,
  withImmediateTransaction,
} from "../src/db/sqlite.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

test("demo:reset carga a Santi con $20.000 disponibles, su historial de prueba, se puede repetir y rechaza rutas fuera de demo.sqlite", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    const firstRun = seedDemoDatabase(db, contracts);
    const secondRun = seedDemoDatabase(db, contracts);
    assert.deepEqual(secondRun, firstRun);

    assert.equal(secondRun.familiaId, "fam_demo_01");
    assert.equal(secondRun.billeteraId, "kid_santi");
    assert.equal(secondRun.valenUsuarioId, "kid_valen");
    assert.equal(secondRun.disponibleUnidadesMenores, 2000000);
    assert.equal(secondRun.ahorradoEnMetasUnidadesMenores, 6000000);
    assert.equal(secondRun.limiteSemanalUnidadesMenores, 10000000);
    assert.equal(secondRun.historialMovimientos, 2);

    const wallet = db
      .prepare("SELECT total, reservado, ahorrado_en_metas, disponible, version FROM billeteras WHERE billetera_id = ?")
      .get("kid_santi") as {
      total: number;
      reservado: number;
      ahorrado_en_metas: number;
      disponible: number;
      version: number;
    };
    assert.equal(wallet.total, 8000000);
    assert.equal(wallet.reservado, 0);
    assert.equal(wallet.ahorrado_en_metas, 6000000);
    assert.equal(wallet.disponible, 2000000);
    assert.equal(wallet.version, 5);

    const auditCount = db
      .prepare("SELECT COUNT(*) as total FROM eventos_auditoria WHERE familia_id = ?")
      .get("fam_demo_01") as { total: number };
    assert.equal(auditCount.total, 1);

    assert.doesNotThrow(() => assertSafeDemoResetPath("backend/data/demo.sqlite", REPO_ROOT));
    assert.throws(() => assertSafeDemoResetPath("backend/data/otra-base.sqlite", REPO_ROOT));
    assert.throws(() => assertSafeDemoResetPath("../demo.sqlite", REPO_ROOT));
  } finally {
    db.close();
  }
});

test("Atomicidad estado + auditoría: si falla el evento de auditoría, el cambio de estado de la billetera hace ROLLBACK", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);

    assert.throws(() => {
      withImmediateTransaction(db, () => {
        db.prepare(
          "UPDATE billeteras SET estado_billetera = 'congelada', version = version + 1 WHERE billetera_id = ?"
        ).run("kid_santi");

        appendAuditEventInTx(db, contracts, {
          evento_id: "id_invalido_con_guion-medio-prohibido",
          ts: "2026-11-27T13:00:00.000Z",
          familia_id: "fam_demo_01",
          billetera_id: "kid_santi",
          propuesta_id: null,
          correlacion_id: "corr_atomic_rollback_01",
          actor: { tipo: "padre", id: "usr_mama_demo" },
          accion: "billetera_congelada",
          de_estado: null,
          a_estado: null,
          motivos: ["billetera_congelada"],
          payload: {},
          explicacion: null,
        });
      });
    });

    const walletAfterRollback = db
      .prepare("SELECT estado_billetera, version FROM billeteras WHERE billetera_id = ?")
      .get("kid_santi") as { estado_billetera: string; version: number };

    assert.equal(walletAfterRollback.estado_billetera, "activa");
    assert.equal(walletAfterRollback.version, 5);

    const auditCount = db
      .prepare("SELECT COUNT(*) as total FROM eventos_auditoria WHERE familia_id = ?")
      .get("fam_demo_01") as { total: number };
    assert.equal(auditCount.total, 1);
  } finally {
    db.close();
  }
});

test("executeIdempotent deduplica llamadas con la misma idempotency_key sin duplicar estado ni auditoría", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);

    const payload = { billetera_id: "kid_santi", accion: "congelar" };
    const runOperation = () =>
      executeIdempotent(
        db,
        {
          scope: "wallet.freeze",
          idempotencyKey: "idem_freeze_santi_0001",
          requestPayload: payload,
          nowIso: "2026-11-27T14:00:00.000Z",
        },
        () => {
          db.prepare(
            "UPDATE billeteras SET estado_billetera = 'congelada', version = version + 1 WHERE billetera_id = ?"
          ).run("kid_santi");

          const event = appendAuditEventInTx(db, contracts, {
            evento_id: "aud_freeze_000002",
            ts: "2026-11-27T14:00:00.000Z",
            familia_id: "fam_demo_01",
            billetera_id: "kid_santi",
            propuesta_id: null,
            correlacion_id: "corr_freeze_santi_01",
            actor: { tipo: "padre", id: "usr_mama_demo" },
            accion: "billetera_congelada",
            de_estado: null,
            a_estado: null,
            motivos: ["billetera_congelada"],
            payload: { motivo: "emergencia" },
            explicacion: null,
          });

          return { estado_billetera: "congelada", audit_secuencia: event.secuencia };
        }
      );

    const first = runOperation();
    assert.equal(first.deduplicated, false);
    assert.equal(first.result.audit_secuencia, 2);

    const second = runOperation();
    assert.equal(second.deduplicated, true);
    assert.deepEqual(second.result, first.result);

    const wallet = db
      .prepare("SELECT estado_billetera, version FROM billeteras WHERE billetera_id = ?")
      .get("kid_santi") as { estado_billetera: string; version: number };
    assert.equal(wallet.estado_billetera, "congelada");
    assert.equal(wallet.version, 6);

    const auditCount = db
      .prepare("SELECT COUNT(*) as total FROM eventos_auditoria WHERE familia_id = ?")
      .get("fam_demo_01") as { total: number };
    assert.equal(auditCount.total, 2);

    assert.throws(
      () =>
        executeIdempotent(
          db,
          {
            scope: "wallet.freeze",
            idempotencyKey: "idem_freeze_santi_0001",
            requestPayload: { billetera_id: "kid_santi", accion: "descongelar" },
          },
          () => ({ ok: true })
        ),
      (err: unknown) => err instanceof IdempotencyConflictError
    );
  } finally {
    db.close();
  }
});
