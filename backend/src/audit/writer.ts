import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256Hex, type ContractRegistry } from "../contracts/registry.ts";
import type {
  AccionAuditoria,
  Actor,
  CodigoMotivo,
  EstadoPropuesta,
  EventoAuditoria,
  Monto,
} from "../contracts/types.ts";
import { isInImmediateTransaction } from "../db/sqlite.ts";

export interface AppendAuditEventInput {
  evento_id: string;
  ts: string;
  familia_id: string;
  billetera_id: string;
  propuesta_id: string | null;
  correlacion_id: string;
  actor: Actor;
  accion: AccionAuditoria;
  de_estado: EstadoPropuesta | null;
  a_estado: EstadoPropuesta | null;
  motivos: CodigoMotivo[];
  comision?: Monto | null;
  payload: Record<string, unknown>;
  explicacion: {
    para_padre: string;
    para_nino: string;
    origen_texto: "llm" | "plantilla";
  } | null;
}

export function computeAuditEventHash(eventWithoutHash: Omit<EventoAuditoria, "hash">): string {
  return sha256Hex(canonicalJson(eventWithoutHash));
}

export function appendAuditEventInTx(
  db: DatabaseSync,
  contracts: ContractRegistry,
  input: AppendAuditEventInput
): EventoAuditoria {
  if (!isInImmediateTransaction(db)) {
    throw new Error(
      "appendAuditEventInTx debe ejecutarse dentro de una transacción BEGIN IMMEDIATE activa."
    );
  }

  const lastRow = db
    .prepare(
      `SELECT secuencia, hash
       FROM eventos_auditoria
       WHERE familia_id = ?
       ORDER BY secuencia DESC
       LIMIT 1`
    )
    .get(input.familia_id) as { secuencia: number; hash: string } | undefined;

  const secuencia = (lastRow?.secuencia ?? 0) + 1;
  const hashPrevio = lastRow?.hash ?? null;

  const baseEvent: Omit<EventoAuditoria, "hash"> = {
    schema_version: "1.1.0",
    evento_id: input.evento_id,
    secuencia,
    ts: input.ts,
    familia_id: input.familia_id,
    billetera_id: input.billetera_id,
    propuesta_id: input.propuesta_id,
    correlacion_id: input.correlacion_id,
    actor: input.actor,
    accion: input.accion,
    de_estado: input.de_estado,
    a_estado: input.a_estado,
    motivos: input.motivos,
    ...(input.comision !== undefined ? { comision: input.comision } : {}),
    payload: input.payload,
    explicacion: input.explicacion,
    hash_previo: hashPrevio,
  };

  const hash = computeAuditEventHash(baseEvent);
  const fullEvent: EventoAuditoria = {
    ...baseEvent,
    hash,
  };

  contracts.assertValid("auditoria", fullEvent);

  db.prepare(
    `INSERT INTO eventos_auditoria (
      evento_id,
      familia_id,
      billetera_id,
      propuesta_id,
      correlacion_id,
      secuencia,
      ts,
      accion,
      hash_previo,
      hash,
      payload_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fullEvent.evento_id,
    fullEvent.familia_id,
    fullEvent.billetera_id,
    fullEvent.propuesta_id,
    fullEvent.correlacion_id,
    fullEvent.secuencia,
    fullEvent.ts,
    fullEvent.accion,
    fullEvent.hash_previo,
    fullEvent.hash,
    JSON.stringify(fullEvent)
  );

  return fullEvent;
}
