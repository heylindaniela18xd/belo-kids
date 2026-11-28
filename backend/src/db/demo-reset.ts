import { rmSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { appendAuditEventInTx } from "../audit/writer.ts";
import {
  normalizePathForPlatformComparison,
  resolveCanonicalPathWithSymlinks,
  resolveRepoRootFromModuleDir,
} from "../config/env.ts";
import { ContractRegistry } from "../contracts/registry.ts";
import type { Politica, Saldo } from "../contracts/types.ts";
import { openSqliteDatabase, withImmediateTransaction } from "./sqlite.ts";

export interface DemoSeedSummary {
  familiaId: string;
  billeteraId: string;
  hijoUsuarioId: string;
  valenUsuarioId: string;
  madreUsuarioId: string;
  cotutorUsuarioId: string;
  disponibleUnidadesMenores: number;
  ahorradoEnMetasUnidadesMenores: number;
  limiteSemanalUnidadesMenores: number;
  historialMovimientos: number;
  eventosAuditoriaSembrados: number;
}

export function assertSafeDemoResetPath(
  sqlitePath: string,
  repoRoot: string = resolveRepoRootFromModuleDir(import.meta.dirname),
  platform: NodeJS.Platform = process.platform
): void {
  if (sqlitePath === ":memory:") {
    return;
  }
  const candidateAbs = path.resolve(repoRoot, sqlitePath);
  const expectedAbs = path.resolve(repoRoot, "backend", "data", "demo.sqlite");

  const canonicalCandidate = normalizePathForPlatformComparison(
    resolveCanonicalPathWithSymlinks(candidateAbs),
    platform
  );
  const canonicalExpected = normalizePathForPlatformComparison(
    resolveCanonicalPathWithSymlinks(expectedAbs),
    platform
  );

  if (canonicalCandidate !== canonicalExpected) {
    throw new Error(
      `demo:reset rechazado: solo se permite reemplazar la base de demo conocida (${expectedAbs}), recibido '${candidateAbs}'.`
    );
  }
}

export function seedDemoDatabase(db: DatabaseSync, contracts: ContractRegistry): DemoSeedSummary {
  const familiaId = "fam_demo_01";
  const billeteraId = "kid_santi";
  const hijoUsuarioId = "kid_santi";
  const valenUsuarioId = "kid_valen";
  const madreUsuarioId = "usr_mama_demo";
  const cotutorUsuarioId = "usr_cotutor_demo";
  const nowIso = "2026-11-27T12:00:00.000Z";

  const politicaSanti: Politica = {
    schema_version: "1.1.0",
    billetera_id: billeteraId,
    familia_id: familiaId,
    version: 3,
    plantilla_edad: "10_13",
    zona_horaria: "America/Argentina/Buenos_Aires",
    moneda: "ARS",
    exponente: 2,
    reglas: [
      {
        regla_id: "regla_umbral_30000",
        tipo: "limite_transaccion",
        activa: true,
        max: { unidades_menores: 3000000, exponente: 2, moneda: "ARS" },
        accion: "pedir_aprobacion",
      },
      {
        regla_id: "regla_semanal_100000",
        tipo: "limite_semanal",
        activa: true,
        max: { unidades_menores: 10000000, exponente: 2, moneda: "ARS" },
        accion: "bloquear",
      },
      {
        regla_id: "regla_categorias",
        tipo: "categorias_bloqueadas",
        activa: true,
        valores: ["apuestas", "cripto", "adultos"],
        accion: "bloquear",
      },
      {
        regla_id: "regla_horario_noche",
        tipo: "horario_bloqueado",
        activa: true,
        desde: "22:00",
        hasta: "07:00",
        accion: "bloquear",
      },
      {
        regla_id: "regla_ahorro_bici",
        tipo: "ahorro_automatico",
        activa: true,
        porcentaje: 20,
        meta_id: "bici",
      },
    ],
    vigente_desde: "2026-11-20T15:00:00.000Z",
    editada_por: { tipo: "padre", id: madreUsuarioId },
  };
  contracts.assertValid("politica", politicaSanti);

  const saldoSanti: Saldo = {
    schema_version: "1.1.0",
    billetera_id: billeteraId,
    familia_id: familiaId,
    estado_billetera: "activa",
    moneda: "ARS",
    exponente: 2,
    total: 8000000,
    reservado: 0,
    ahorrado_en_metas: 6000000,
    disponible: 2000000,
    reservas_activas: [],
    periodos: [
      {
        tipo: "dia",
        zona_horaria: "America/Argentina/Buenos_Aires",
        desde: "2026-11-27T03:00:00.000Z",
        hasta: "2026-11-28T03:00:00.000Z",
        gastado: 0,
        reservado: 0,
        limite: null,
      },
      {
        tipo: "semana",
        zona_horaria: "America/Argentina/Buenos_Aires",
        desde: "2026-11-23T03:00:00.000Z",
        hasta: "2026-11-30T03:00:00.000Z",
        gastado: 0,
        reservado: 0,
        limite: 10000000,
      },
      {
        tipo: "mes",
        zona_horaria: "America/Argentina/Buenos_Aires",
        desde: "2026-11-01T03:00:00.000Z",
        hasta: "2026-12-01T03:00:00.000Z",
        gastado: 0,
        reservado: 0,
        limite: null,
      },
    ],
    version: 5,
    as_of: nowIso,
    fuente: "ledger",
    conciliado_con_proveedor_en: nowIso,
  };
  contracts.assertValid("saldo", saldoSanti);

  const historialPactado = [
    {
      movimiento_id: "mov_seed_mesada_01",
      tipo: "mesada",
      etiqueta: "Mesada acumulada previa",
      unidades_menores: 10500000,
      ts: "2026-11-10T14:00:00.000Z",
    },
    {
      movimiento_id: "mov_seed_ahorro_bici_01",
      tipo: "ahorro_meta",
      etiqueta: "Ahorro acumulado meta Bicicleta (6 semanas)",
      unidades_menores: 6000000,
      ts: "2026-11-10T14:01:00.000Z",
    },
    {
      movimiento_id: "mov_seed_compra_utiles_01",
      tipo: "compra",
      etiqueta: "Libreria Escolar - Cuadernos y utiles",
      unidades_menores: 1500000,
      ts: "2026-11-15T16:20:00.000Z",
    },
    {
      movimiento_id: "mov_seed_compra_merienda_01",
      tipo: "compra",
      etiqueta: "Kiosco del Club - Merienda",
      unidades_menores: 1000000,
      ts: "2026-11-18T17:45:00.000Z",
    },
  ] as const;

  withImmediateTransaction(db, () => {
    db.exec(`
      DELETE FROM claves_idempotencia;
      DELETE FROM eventos_auditoria;
      DELETE FROM transferencias_titular_belo;
      DELETE FROM movimientos_historial;
      DELETE FROM politicas;
      DELETE FROM metas_ahorro;
      DELETE FROM billeteras;
      DELETE FROM usuarios;
      DELETE FROM familias;
    `);

    db.prepare(
      `INSERT INTO familias (familia_id, nombre, pais, zona_horaria, moneda, exponente, creada_en)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      familiaId,
      "Familia García",
      "AR",
      "America/Argentina/Buenos_Aires",
      "ARS",
      2,
      nowIso
    );

    const insertUser = db.prepare(
      `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertUser.run(madreUsuarioId, familiaId, "padre", "Laura", 39, null, JSON.stringify(["*"]), nowIso);
    insertUser.run(
      cotutorUsuarioId,
      familiaId,
      "cotutor",
      "Carlos",
      41,
      null,
      JSON.stringify(["aprobaciones.decidir", "billetera.congelar"]),
      nowIso
    );
    insertUser.run(hijoUsuarioId, familiaId, "hijo", "Santi", 11, "10_13", JSON.stringify([]), nowIso);
    insertUser.run(valenUsuarioId, familiaId, "hijo", "Valen", 8, "6_9", JSON.stringify([]), nowIso);

    db.prepare(
      `INSERT INTO billeteras (
        billetera_id, familia_id, hijo_usuario_id, estado_billetera, moneda, exponente,
        total, reservado, ahorrado_en_metas, disponible, reservas_activas_json, periodos_json,
        version, as_of, fuente, conciliado_con_proveedor_en
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      saldoSanti.billetera_id,
      saldoSanti.familia_id,
      hijoUsuarioId,
      saldoSanti.estado_billetera,
      saldoSanti.moneda,
      saldoSanti.exponente,
      saldoSanti.total,
      saldoSanti.reservado,
      saldoSanti.ahorrado_en_metas,
      saldoSanti.disponible,
      JSON.stringify(saldoSanti.reservas_activas),
      JSON.stringify(saldoSanti.periodos),
      saldoSanti.version,
      saldoSanti.as_of,
      saldoSanti.fuente,
      saldoSanti.conciliado_con_proveedor_en
    );

    db.prepare(
      `INSERT INTO metas_ahorro (
        meta_id, billetera_id, familia_id, nombre, objetivo, acumulado, porcentaje_mesada, activa, creada_en
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run("bici", billeteraId, familiaId, "Bicicleta", 10000000, 6000000, 20, 1, nowIso);

    db.prepare(
      `INSERT INTO politicas (
        billetera_id, familia_id, version, plantilla_edad, zona_horaria, moneda, exponente,
        vigente_desde, editada_por_tipo, editada_por_id, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      politicaSanti.billetera_id,
      politicaSanti.familia_id,
      politicaSanti.version,
      politicaSanti.plantilla_edad,
      politicaSanti.zona_horaria,
      politicaSanti.moneda,
      politicaSanti.exponente,
      politicaSanti.vigente_desde,
      politicaSanti.editada_por.tipo,
      politicaSanti.editada_por.id,
      JSON.stringify(politicaSanti)
    );

    const insertMovimiento = db.prepare(
      `INSERT INTO movimientos_historial (
        movimiento_id, familia_id, billetera_id, tipo, etiqueta, unidades_menores, moneda, exponente, ts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const mov of historialPactado) {
      insertMovimiento.run(
        mov.movimiento_id,
        familiaId,
        billeteraId,
        mov.tipo,
        mov.etiqueta,
        mov.unidades_menores,
        "ARS",
        2,
        mov.ts
      );
    }

    appendAuditEventInTx(db, contracts, {
      evento_id: "aud_seed_000001",
      ts: "2026-11-20T15:00:00.000Z",
      familia_id: familiaId,
      billetera_id: billeteraId,
      propuesta_id: null,
      correlacion_id: "corr_seed_santi_01",
      actor: { tipo: "padre", id: madreUsuarioId },
      accion: "regla_modificada",
      de_estado: null,
      a_estado: null,
      motivos: ["cumple_reglas"],
      payload: {
        version_reglas: politicaSanti.version,
        plantilla_edad: politicaSanti.plantilla_edad,
      },
      explicacion: null,
    });

    appendAuditEventInTx(db, contracts, {
      evento_id: "aud_seed_000002",
      ts: nowIso,
      familia_id: familiaId,
      billetera_id: billeteraId,
      propuesta_id: null,
      correlacion_id: "corr_seed_santi_02",
      actor: { tipo: "sistema", id: "orquestador" },
      accion: "ejecucion_confirmada",
      de_estado: "ejecutando",
      a_estado: "ejecutada",
      motivos: ["cumple_reglas"],
      payload: {
        saldo_version: saldoSanti.version,
        disponible_unidades_menores: saldoSanti.disponible,
        ahorrado_en_metas_unidades_menores: saldoSanti.ahorrado_en_metas,
      },
      explicacion: null,
    });
  });

  return {
    familiaId,
    billeteraId,
    hijoUsuarioId,
    valenUsuarioId,
    madreUsuarioId,
    cotutorUsuarioId,
    disponibleUnidadesMenores: saldoSanti.disponible,
    ahorradoEnMetasUnidadesMenores: saldoSanti.ahorrado_en_metas,
    limiteSemanalUnidadesMenores: 10000000,
    historialMovimientos: historialPactado.length,
    eventosAuditoriaSembrados: 2,
  };
}

export function resetDemoDatabaseFile(
  sqlitePath: string,
  repoRoot: string = resolveRepoRootFromModuleDir(import.meta.dirname)
): DemoSeedSummary {
  assertSafeDemoResetPath(sqlitePath, repoRoot);
  if (sqlitePath !== ":memory:") {
    const resolved = path.resolve(repoRoot, sqlitePath);
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${resolved}${suffix}`, { force: true });
    }
  }
  const contracts = new ContractRegistry(repoRoot);
  const db = openSqliteDatabase(sqlitePath);
  try {
    return seedDemoDatabase(db, contracts);
  } finally {
    db.close();
  }
}
