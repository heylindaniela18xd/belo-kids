import type { DatabaseSync } from "node:sqlite";
import { appendAuditEventInTx, computeAuditEventHash, type AppendAuditEventInput } from "./writer.ts";
import type { ContractRegistry } from "../contracts/registry.ts";
import type { EventoAuditoria } from "../contracts/types.ts";

export interface AuditChainVerificationResult {
  valid: boolean;
  totalEvents: number;
  brokenAtSecuencia: number | null;
  reason: string | null;
}

export class AuditChainService {
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;

  constructor(db: DatabaseSync, contracts: ContractRegistry) {
    this.db = db;
    this.contracts = contracts;
  }

  public appendInTx(input: AppendAuditEventInput): EventoAuditoria {
    return appendAuditEventInTx(this.db, this.contracts, input);
  }

  public listFamilyEvents(familiaId: string): EventoAuditoria[] {
    const rows = this.db
      .prepare(
        `SELECT payload_json
         FROM eventos_auditoria
         WHERE familia_id = ?
         ORDER BY secuencia ASC`
      )
      .all(familiaId) as Array<{ payload_json: string }>;

    return rows.map((row) => JSON.parse(row.payload_json) as EventoAuditoria);
  }

  public verifyFamilyAuditChain(familiaId: string): AuditChainVerificationResult {
    const events = this.listFamilyEvents(familiaId);

    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      const expectedSequence = i + 1;

      if (event.secuencia !== expectedSequence) {
        return {
          valid: false,
          totalEvents: events.length,
          brokenAtSecuencia: event.secuencia,
          reason: `Hueco o desorden de secuencia: se esperaba ${expectedSequence} y se encontró ${event.secuencia}.`,
        };
      }

      const expectedPrevHash = i === 0 ? null : events[i - 1].hash;
      if (event.hash_previo !== expectedPrevHash) {
        return {
          valid: false,
          totalEvents: events.length,
          brokenAtSecuencia: event.secuencia,
          reason: `hash_previo inválido en secuencia ${event.secuencia}.`,
        };
      }

      const { hash, ...withoutHash } = event;
      const recomputed = computeAuditEventHash(withoutHash);
      if (recomputed !== hash) {
        return {
          valid: false,
          totalEvents: events.length,
          brokenAtSecuencia: event.secuencia,
          reason: `El hash SHA-256 recalculado no coincide en secuencia ${event.secuencia}.`,
        };
      }

      const schemaCheck = this.contracts.validate("auditoria", event);
      if (!schemaCheck.valid) {
        return {
          valid: false,
          totalEvents: events.length,
          brokenAtSecuencia: event.secuencia,
          reason: `El evento en secuencia ${event.secuencia} no cumple auditoria.schema.json.`,
        };
      }
    }

    return {
      valid: true,
      totalEvents: events.length,
      brokenAtSecuencia: null,
      reason: null,
    };
  }
}
