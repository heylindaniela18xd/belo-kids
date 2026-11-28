import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256Hex } from "../contracts/registry.ts";
import { BACKEND_SQLITE_DDL } from "./schema.ts";

const activeImmediateTransactions = new WeakSet<DatabaseSync>();

export class IdempotencyConflictError extends Error {
  public readonly scope: string;
  public readonly idempotencyKey: string;

  constructor(scope: string, idempotencyKey: string) {
    super(
      `Conflicto de idempotencia para scope='${scope}' y clave='${idempotencyKey}': el payload difiere del registro original.`
    );
    this.name = "IdempotencyConflictError";
    this.scope = scope;
    this.idempotencyKey = idempotencyKey;
  }
}

export function openSqliteDatabase(sqlitePath: string): DatabaseSync {
  if (sqlitePath !== ":memory:") {
    mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
  }
  const db = new DatabaseSync(sqlitePath);
  db.exec("PRAGMA foreign_keys = ON;");
  if (sqlitePath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(BACKEND_SQLITE_DDL);
  return db;
}

/**
 * Comprueba tanto el estado real de SQLite (`db.isTransaction`) como que la transacción
 * haya sido abierta mediante `withImmediateTransaction` (`BEGIN IMMEDIATE`).
 * Un `db.exec("BEGIN")` manual o un `COMMIT` prematuro dentro del callback hacen que devuelva `false`.
 */
export function isInImmediateTransaction(db: DatabaseSync): boolean {
  return Boolean(db.isTransaction) && activeImmediateTransactions.has(db);
}

export function withImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  if (isInImmediateTransaction(db)) {
    const nestedResult = fn();
    if (!db.isTransaction) {
      throw new Error(
        "La transacción BEGIN IMMEDIATE fue cerrada prematuramente dentro del callback anidado."
      );
    }
    return nestedResult;
  }

  if (db.isTransaction) {
    throw new Error(
      "Se detectó una transacción abierta manualmente sin withImmediateTransaction (BEGIN IMMEDIATE)."
    );
  }

  db.exec("BEGIN IMMEDIATE;");
  activeImmediateTransactions.add(db);
  try {
    const result = fn();
    if (!db.isTransaction) {
      throw new Error(
        "La transacción BEGIN IMMEDIATE fue cerrada manualmente dentro del callback antes del COMMIT."
      );
    }
    db.exec("COMMIT;");
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore secondary rollback errors if SQLite already rolled back
      }
    }
    throw error;
  } finally {
    activeImmediateTransactions.delete(db);
  }
}

export interface IdempotentExecutionResult<T> {
  result: T;
  deduplicated: boolean;
}

export function executeIdempotent<T>(
  db: DatabaseSync,
  options: {
    scope: string;
    idempotencyKey: string;
    requestPayload: unknown;
    nowIso?: string;
  },
  fn: () => T
): IdempotentExecutionResult<T> {
  const requestHash = sha256Hex(canonicalJson(options.requestPayload));
  const nowIso = options.nowIso ?? new Date().toISOString();

  return withImmediateTransaction(db, () => {
    const selectStmt = db.prepare(
      `SELECT request_hash, response_json
       FROM claves_idempotencia
       WHERE scope = ? AND idempotency_key = ?`
    );
    const existing = selectStmt.get(options.scope, options.idempotencyKey) as
      | { request_hash: string; response_json: string }
      | undefined;

    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new IdempotencyConflictError(options.scope, options.idempotencyKey);
      }
      return {
        result: JSON.parse(existing.response_json) as T,
        deduplicated: true,
      };
    }

    const result = fn();
    const insertStmt = db.prepare(
      `INSERT INTO claves_idempotencia (scope, idempotency_key, request_hash, response_json, creada_en)
       VALUES (?, ?, ?, ?, ?)`
    );
    insertStmt.run(
      options.scope,
      options.idempotencyKey,
      requestHash,
      JSON.stringify(result),
      nowIso
    );

    return {
      result,
      deduplicated: false,
    };
  });
}
