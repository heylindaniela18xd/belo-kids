import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  parseDecimalToMinorUnitsBigInt,
  type BeloAdapter,
  type BeloMcpBridge,
  type HolderTransferPreviewQuote,
} from "../src/belo/ports.ts";
import { resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { ContractRegistry } from "../src/contracts/registry.ts";
import type {
  Aprobacion,
  Decision,
  SolicitudEjecucion,
} from "../src/contracts/types.ts";
import { seedDemoDatabase } from "../src/db/demo-reset.ts";
import { openSqliteDatabase } from "../src/db/sqlite.ts";
import {
  ExecutionGuardError,
  HolderMcpOrchestratorGateway,
  executeThroughOrchestratorGuard,
} from "../src/orchestrator/ports.ts";
import { buildServer } from "../src/server.ts";

const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);

function collectTsFiles(dirPath: string): string[] {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Extrae todos los especificadores de módulos importados o reexportados en un archivo TypeScript:
 * - `import ... from "..."` y `import "..."`
 * - `export ... from "..."`
 * - `import("...")` dinámicos
 */
export function extractModuleSpecifiers(sourceCode: string): string[] {
  const specifiers: string[] = [];
  const staticImportExportRegex =
    /\b(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicImportRegex = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

  for (const match of sourceCode.matchAll(staticImportExportRegex)) {
    if (match[1]) specifiers.push(match[1]);
  }
  for (const match of sourceCode.matchAll(dynamicImportRegex)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

function toPosixRelative(baseDir: string, targetFile: string): string {
  return path.relative(baseDir, targetFile).split(path.sep).join("/");
}

export function buildSourceDependencyGraph(
  srcRoot: string,
  virtualOverrides?: Map<string, string>
): Map<string, Set<string>> {
  const allFiles = collectTsFiles(srcRoot);
  const knownNodes = new Set(allFiles.map((f) => toPosixRelative(srcRoot, f)));
  if (virtualOverrides) {
    for (const key of virtualOverrides.keys()) {
      knownNodes.add(key);
    }
  }

  const graph = new Map<string, Set<string>>();

  for (const relNode of knownNodes) {
    const absFile = path.join(srcRoot, ...relNode.split("/"));
    const source =
      virtualOverrides?.get(relNode) ?? readFileSync(absFile, "utf8");
    const edges = new Set<string>();

    for (const spec of extractModuleSpecifiers(source)) {
      if (spec.startsWith(".")) {
        const resolvedAbs = path.resolve(path.dirname(absFile), spec);
        const candidates = [
          resolvedAbs,
          `${resolvedAbs}.ts`,
          resolvedAbs.replace(/\.js$/, ".ts"),
          path.join(resolvedAbs, "index.ts"),
        ];
        for (const candidate of candidates) {
          const relCandidate = toPosixRelative(srcRoot, candidate);
          if (knownNodes.has(relCandidate)) {
            edges.add(relCandidate);
            break;
          }
        }
      }
    }

    graph.set(relNode, edges);
  }

  return graph;
}

export function getReachableNodes(
  graph: Map<string, Set<string>>,
  startNodes: Iterable<string>
): Set<string> {
  const visited = new Set<string>();
  const queue = [...startNodes];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    const neighbors = graph.get(current);
    if (neighbors) {
      for (const next of neighbors) {
        if (!visited.has(next)) {
          queue.push(next);
        }
      }
    }
  }

  return visited;
}

export function validateArchitecturalGraphInvariants(
  graph: Map<string, Set<string>>
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  const pomboNodes = [...graph.keys()].filter((node) => node.startsWith("pombo/"));
  const reachableFromPombo = getReachableNodes(graph, pomboNodes);

  for (const target of reachableFromPombo) {
    if (
      target.startsWith("belo/") ||
      target.startsWith("orchestrator/") ||
      target.startsWith("db/") ||
      target.startsWith("config/")
    ) {
      violations.push(
        `Aislamiento violado: desde pombo/ es alcanzable '${target}' en el grafo de dependencias.`
      );
    }
  }

  for (const [importer, targets] of graph.entries()) {
    for (const target of targets) {
      if (target.startsWith("belo/")) {
        const isAllowedBeloImporter =
          importer.startsWith("orchestrator/") || importer.startsWith("belo/");
        if (!isAllowedBeloImporter) {
          violations.push(
            `Frontera Belo violada: '${importer}' importa '${target}', pero fuera de belo/ solo orchestrator/ puede importar módulos de belo/.`
          );
        }
      }
      if (target.startsWith("orchestrator/")) {
        const isAllowedOrchestratorImporter =
          importer.startsWith("orchestrator/") ||
          importer === "server.ts" ||
          importer === "main.ts" ||
          importer.startsWith("api/");
        if (!isAllowedOrchestratorImporter) {
          violations.push(
            `Frontera Orquestador violada: '${importer}' importa '${target}'.`
          );
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

test("Grafo de dependencias de backend/src (estático, dinámico y re-exports): nada alcanzable desde pombo/ llega a belo/ ni a orchestrator/, y fuera de belo/ solo orchestrator/ importa belo/ports.ts", () => {
  const srcRoot = path.join(REPO_ROOT, "backend", "src");
  const realGraph = buildSourceDependencyGraph(srcRoot);
  const checkReal = validateArchitecturalGraphInvariants(realGraph);
  assert.deepEqual(checkReal.violations, []);
  assert.equal(checkReal.ok, true);

  // Verificación de que el analizador del grafo atrapa saltos transitivos, import() dinámico, export...from e imports fuera de orchestrator/
  const transitiveViolationGraph = buildSourceDependencyGraph(
    srcRoot,
    new Map([["pombo/ports.ts", `import "../orchestrator/ports.ts";`]])
  );
  const transitiveResult = validateArchitecturalGraphInvariants(transitiveViolationGraph);
  assert.equal(transitiveResult.ok, false);
  assert.ok(
    transitiveResult.violations.some((v) => v.includes("orchestrator/ports.ts")) &&
      transitiveResult.violations.some((v) => v.includes("belo/ports.ts"))
  );

  const dynamicViolationGraph = buildSourceDependencyGraph(
    srcRoot,
    new Map([["pombo/ports.ts", `export async function hack() { return import("../belo/ports.ts"); }`]])
  );
  assert.equal(validateArchitecturalGraphInvariants(dynamicViolationGraph).ok, false);

  const reexportViolationGraph = buildSourceDependencyGraph(
    srcRoot,
    new Map([["pombo/ports.ts", `export * from "../belo/ports.ts";`]])
  );
  assert.equal(validateArchitecturalGraphInvariants(reexportViolationGraph).ok, false);

  const nonOrchestratorBeloImportGraph = buildSourceDependencyGraph(
    srcRoot,
    new Map([["server.ts", `import "./belo/ports.ts";`]])
  );
  const nonOrchResult = validateArchitecturalGraphInvariants(nonOrchestratorBeloImportGraph);
  assert.equal(nonOrchResult.ok, false);
  assert.ok(nonOrchResult.violations.some((v) => v.includes("Frontera Belo violada")));
});

test("Guarda del orquestador (recorrido infantil): solo permite invocar BeloAdapter tras PERMITIR o aprobación vigente con reevaluación PERMITIR", async () => {
  let adapterCallCount = 0;
  const fakeAdapter: BeloAdapter = {
    mode: "mock",
    async ejecutar(solicitud) {
      adapterCallCount += 1;
      return {
        schema_version: "1.1.0",
        tipo_mensaje: "cotizacion",
        clave_idempotencia: solicitud.clave_idempotencia,
        propuesta_id: solicitud.propuesta_id,
        referencia_proveedor: "sim_tx_guard_01",
        monto: solicitud.monto,
        comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
        debits: [solicitud.monto],
        expira_en: "2026-11-27T19:23:42.700Z",
        recibido_en: "2026-11-27T19:18:42.700Z",
      };
    },
    async consultarOperacion() {
      throw new Error("no usado");
    },
    async gestionarTarjeta() {
      throw new Error("no usado");
    },
  };

  const examplesDir = path.join(REPO_ROOT, "contracts", "v1", "examples");
  const decisionPermitir = JSON.parse(
    readFileSync(path.join(examplesDir, "decision-permitir.json"), "utf8")
  ) as Decision;
  const decisionPedir = JSON.parse(
    readFileSync(path.join(examplesDir, "decision-pedir-aprobacion.json"), "utf8")
  ) as Decision;
  const decisionBloquear = JSON.parse(
    readFileSync(path.join(examplesDir, "decision-bloqueo-riesgo-alto.json"), "utf8")
  ) as Decision;
  const decisionReevalOk = JSON.parse(
    readFileSync(path.join(examplesDir, "decision-reevaluacion-ok.json"), "utf8")
  ) as Decision;
  const decisionReevalBlock = JSON.parse(
    readFileSync(path.join(examplesDir, "decision-reevaluacion-saldo-cambio.json"), "utf8")
  ) as Decision;
  const aprobacionAprobada = JSON.parse(
    readFileSync(path.join(examplesDir, "aprobacion-aprobada.json"), "utf8")
  ) as Aprobacion;
  const solicitud = JSON.parse(
    readFileSync(path.join(examplesDir, "ejecucion-solicitud-transferir.json"), "utf8")
  ) as SolicitudEjecucion;

  await assert.rejects(
    () =>
      executeThroughOrchestratorGuard(
        fakeAdapter,
        {
          decisionInicial: decisionBloquear,
          nowIso: "2026-11-27T19:18:42.700Z",
        },
        solicitud
      ),
    (err: unknown) =>
      err instanceof ExecutionGuardError && err.code === "EXECUTION_BLOCKED_BY_INITIAL_DECISION"
  );
  assert.equal(adapterCallCount, 0);

  await assert.rejects(
    () =>
      executeThroughOrchestratorGuard(
        fakeAdapter,
        {
          decisionInicial: decisionPedir,
          nowIso: "2026-11-27T19:18:42.700Z",
        },
        solicitud
      ),
    (err: unknown) =>
      err instanceof ExecutionGuardError && err.code === "EXECUTION_REQUIRES_PARENTAL_APPROVAL"
  );
  assert.equal(adapterCallCount, 0);

  await assert.rejects(
    () =>
      executeThroughOrchestratorGuard(
        fakeAdapter,
        {
          decisionInicial: decisionPedir,
          aprobacion: aprobacionAprobada,
          decisionReevaluacion: decisionReevalBlock,
          nowIso: "2026-11-27T19:18:42.700Z",
        },
        solicitud
      ),
    (err: unknown) =>
      err instanceof ExecutionGuardError && err.code === "EXECUTION_REQUIRES_VALID_REEVALUATION"
  );
  assert.equal(adapterCallCount, 0);

  await executeThroughOrchestratorGuard(
    fakeAdapter,
    {
      decisionInicial: decisionPermitir,
      nowIso: "2026-11-27T18:30:01.000Z",
    },
    solicitud
  );
  assert.equal(adapterCallCount, 1);

  await executeThroughOrchestratorGuard(
    fakeAdapter,
    {
      decisionInicial: decisionPedir,
      aprobacion: aprobacionAprobada,
      decisionReevaluacion: decisionReevalOk,
      nowIso: "2026-11-27T19:18:42.700Z",
    },
    solicitud
  );
  assert.equal(adapterCallCount, 2);
});

test("Pasarela BeloMcpBridge: lista y tope desde config, persistencia SQLite tras reinicio, bloqueo de re-confirm en incierto, consumo de cotización y titular_id atado", async () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const db = openSqliteDatabase(":memory:");
  try {
    seedDemoDatabase(db, contracts);

    // Añadimos un segundo titular en la base para probar que un titular no puede confirmar la cotización de otro
    db.prepare(
      `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
       VALUES ('usr_otro_padre', 'fam_demo_01', 'padre', 'Pedro', 42, NULL, '["*"]', '2026-11-27T12:00:00.000Z')`
    ).run();

    let previewCalls = 0;
    let confirmCalls = 0;
    let reconcileCalls = 0;
    let nextConfirmUncertain = false;
    let nextConfirmThrows = false;
    let nextConfirmPending = false;
    let nextReconcileHallazgo: "encontrada_confirmada" | "no_encontrada" = "encontrada_confirmada";
    const estadosDuranteConfirm: string[] = [];

    const fakeBridge: BeloMcpBridge = {
      async consultarSaldoTitular(titularId) {
        return {
          titular_id: titularId,
          saldos: [
            {
              currency: "ARGt",
              amount_decimal: "250000.00",
              decimals: 2,
              unidades_menores: parseDecimalToMinorUnitsBigInt("250000.00", 2),
            },
            {
              currency: "BTC",
              amount_decimal: "0.00125000",
              decimals: 8,
              unidades_menores: parseDecimalToMinorUnitsBigInt("0.00125000", 8),
            },
          ],
          consultado_en: "2026-11-28T15:00:00.000Z",
        };
      },
      async cotizarTransferenciaTitular(input): Promise<HolderTransferPreviewQuote> {
        previewCalls += 1;
        return {
          referencia_proveedor: `belo_tx_preview_${previewCalls}`,
          belotag_destino: input.belotag_destino,
          monto: input.monto,
          comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
          expira_en: "2026-11-28T15:05:00.000Z",
          recibido_en: "2026-11-28T15:00:00.000Z",
        };
      },
      async confirmarTransferenciaTitular(referenciaProveedor) {
        confirmCalls += 1;
        const filaDuranteConfirm = db
          .prepare(
            "SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?"
          )
          .get(referenciaProveedor) as { estado: string } | undefined;
        estadosDuranteConfirm.push(filaDuranteConfirm?.estado ?? "sin_fila");
        if (nextConfirmThrows) {
          throw new Error("timeout de red tras enviar confirm");
        }
        if (nextConfirmPending) {
          return {
            referencia_proveedor: referenciaProveedor,
            estado: "pendiente_proveedor",
            comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
            causa_pendiente: "aprobacion_titular",
            expira_en: "2026-11-28T15:25:00.000Z",
            motivo_rechazo: null,
            causa_incertidumbre: null,
            recibido_en: "2026-11-28T15:10:00.000Z",
          };
        }
        if (nextConfirmUncertain) {
          return {
            referencia_proveedor: referenciaProveedor,
            estado: "incierto",
            comision: null,
            causa_pendiente: null,
            expira_en: null,
            motivo_rechazo: null,
            causa_incertidumbre: "timeout",
            recibido_en: "2026-11-28T15:01:00.000Z",
          };
        }
        return {
          referencia_proveedor: referenciaProveedor,
          estado: "confirmado",
          comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
          causa_pendiente: null,
          expira_en: null,
          motivo_rechazo: null,
          causa_incertidumbre: null,
          recibido_en: "2026-11-28T15:01:00.000Z",
        };
      },
      async conciliarTransferenciaTitular(referenciaProveedor) {
        reconcileCalls += 1;
        return {
          referencia_proveedor: referenciaProveedor,
          hallazgo: nextReconcileHallazgo,
          monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
          comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
          expira_en: null,
          motivo_rechazo: null,
          consultado_en: "2026-11-28T15:02:00.000Z",
        };
      },
    };

    const gateway = new HolderMcpOrchestratorGateway({
      bridge: fakeBridge,
      db,
      contracts,
      allowedBelotags: ["@abuela.demo"],
      maxTransferMinorUnits: 500000,
    });

    // 1. Pombo nunca puede consultar saldo del titular
    await assert.rejects(
      () =>
        gateway.leerSaldoTitular({
          actorTipo: "pombo",
          titularId: "usr_mama_demo",
          permisosOAuth: ["Consultar"],
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_BALANCE_FORBIDDEN_ACTOR"
    );

    const saldoTitular = await gateway.leerSaldoTitular({
      actorTipo: "padre",
      titularId: "usr_mama_demo",
      permisosOAuth: ["Consultar"],
    });
    assert.equal(saldoTitular.saldos[0]?.unidades_menores, 25000000n);
    assert.equal(saldoTitular.saldos[1]?.unidades_menores, 125000n);

    const holderSession = {
      actorTipo: "padre" as const,
      titularId: "usr_mama_demo",
      permisosOAuth: ["Consultar", "Operar"] as const,
    };

    // 2. Belotag fuera de configuración o monto sobre el tope de configuración se rechazan antes de cotizar
    await assert.rejects(
      () =>
        gateway.cotizarTransferenciaTitular(holderSession, {
          titular_id: "usr_mama_demo",
          belotag_destino: "@desconocido.demo",
          monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
          solicitada_en: "2026-11-28T15:00:00.000Z",
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_TRANSFER_DISALLOWED_BELOTAG"
    );

    await assert.rejects(
      () =>
        gateway.cotizarTransferenciaTitular(holderSession, {
          titular_id: "usr_mama_demo",
          belotag_destino: "@abuela.demo",
          monto: { unidades_menores: 500001, exponente: 2, moneda: "ARS" },
          solicitada_en: "2026-11-28T15:00:00.000Z",
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_TRANSFER_AMOUNT_EXCEEDS_LIMIT"
    );
    assert.equal(previewCalls, 0);

    // 3. Cotización válida se persiste en SQLite junto con su evento de auditoría
    const quote = await gateway.cotizarTransferenciaTitular(holderSession, {
      titular_id: "usr_mama_demo",
      belotag_destino: "@abuela.demo",
      monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
      solicitada_en: "2026-11-28T15:00:00.000Z",
    });
    assert.equal(previewCalls, 1);

    // 4. Otro titular no puede confirmar la cotización de usr_mama_demo
    await assert.rejects(
      () =>
        gateway.confirmarTransferenciaTitular(
          {
            actorTipo: "padre",
            titularId: "usr_otro_padre",
            permisosOAuth: ["Consultar", "Operar"],
          },
          {
            titular_id: "usr_otro_padre",
            referencia_proveedor: quote.referencia_proveedor,
            belotag_destino: quote.belotag_destino,
            monto: quote.monto,
            comision: quote.comision,
            aprobada_en: "2026-11-28T15:00:30.000Z",
          },
          "2026-11-28T15:00:30.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_CONFIRM_TITULAR_MISMATCH"
    );

    // 5. Nunca confirma si cambian los términos
    await assert.rejects(
      () =>
        gateway.confirmarTransferenciaTitular(
          holderSession,
          {
            titular_id: "usr_mama_demo",
            referencia_proveedor: quote.referencia_proveedor,
            belotag_destino: "@abuela.demo",
            monto: { unidades_menores: 400000, exponente: 2, moneda: "ARS" },
            comision: quote.comision,
            aprobada_en: "2026-11-28T15:00:30.000Z",
          },
          "2026-11-28T15:00:30.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_CONFIRM_QUOTE_TERMS_MISMATCH"
    );
    assert.equal(confirmCalls, 0);

    // 6. Confirmar con resultado incierto persiste el estado 'incierta' en SQLite
    nextConfirmUncertain = true;
    const confirmResult = await gateway.confirmarTransferenciaTitular(
      holderSession,
      {
        titular_id: "usr_mama_demo",
        referencia_proveedor: quote.referencia_proveedor,
        belotag_destino: quote.belotag_destino,
        monto: quote.monto,
        comision: quote.comision,
        aprobada_en: "2026-11-28T15:00:30.000Z",
      },
      "2026-11-28T15:00:30.000Z"
    );
    assert.equal(confirmResult.estado, "incierto");
    assert.equal(confirmCalls, 1);

    // 7. Simulamos un reinicio del servicio creando una nueva instancia del gateway sobre la misma base SQLite:
    // tanto cotizar como volver a confirmar están bloqueados hasta conciliar por transactionId
    const restartedGateway = new HolderMcpOrchestratorGateway({
      bridge: fakeBridge,
      db,
      contracts,
      allowedBelotags: ["@abuela.demo"],
      maxTransferMinorUnits: 500000,
    });

    await assert.rejects(
      () =>
        restartedGateway.cotizarTransferenciaTitular(holderSession, {
          titular_id: "usr_mama_demo",
          belotag_destino: "@abuela.demo",
          monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
          solicitada_en: "2026-11-28T15:01:10.000Z",
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError &&
        err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
    );

    await assert.rejects(
      () =>
        restartedGateway.confirmarTransferenciaTitular(
          holderSession,
          {
            titular_id: "usr_mama_demo",
            referencia_proveedor: quote.referencia_proveedor,
            belotag_destino: quote.belotag_destino,
            monto: quote.monto,
            comision: quote.comision,
            aprobada_en: "2026-11-28T15:00:30.000Z",
          },
          "2026-11-28T15:01:15.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError &&
        err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
    );
    assert.equal(confirmCalls, 1);

    // 8. Conciliar por el transactionId guardado resuelve la incertidumbre y la cotización queda consumida
    const reconciliacion = await restartedGateway.conciliarTransferenciaIncierto(
      holderSession,
      quote.referencia_proveedor
    );
    assert.equal(reconciliacion.hallazgo, "encontrada_confirmada");
    assert.equal(reconcileCalls, 1);

    await assert.rejects(
      () =>
        restartedGateway.confirmarTransferenciaTitular(
          holderSession,
          {
            titular_id: "usr_mama_demo",
            referencia_proveedor: quote.referencia_proveedor,
            belotag_destino: quote.belotag_destino,
            monto: quote.monto,
            comision: quote.comision,
            aprobada_en: "2026-11-28T15:00:30.000Z",
          },
          "2026-11-28T15:02:10.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_CONFIRM_QUOTE_ALREADY_USED"
    );

    // 9. La fila pasa a 'confirmando' en SQLite antes de llegar al puente
    assert.deepEqual(estadosDuranteConfirm, ["confirmando"]);

    // 10. No se concilia una transferencia que ya no está incierta
    await assert.rejects(
      () => restartedGateway.conciliarTransferenciaIncierto(holderSession, quote.referencia_proveedor),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_RECONCILE_NOT_UNCERTAIN"
    );
    assert.equal(reconcileCalls, 1);

    // 11. Si el puente lanza (timeout o red caída tras enviar), la fila queda bloqueada como incierta:
    // no se permite otra preview ni un segundo confirm que llegue al puente
    nextConfirmUncertain = false;
    nextConfirmThrows = true;
    const quoteLanza = await restartedGateway.cotizarTransferenciaTitular(holderSession, {
      titular_id: "usr_mama_demo",
      belotag_destino: "@abuela.demo",
      monto: { unidades_menores: 300000, exponente: 2, moneda: "ARS" },
      solicitada_en: "2026-11-28T15:03:00.000Z",
    });
    const aprobacionLanza = {
      titular_id: "usr_mama_demo",
      referencia_proveedor: quoteLanza.referencia_proveedor,
      belotag_destino: quoteLanza.belotag_destino,
      monto: quoteLanza.monto,
      comision: quoteLanza.comision,
      aprobada_en: "2026-11-28T15:03:10.000Z",
    };

    await assert.rejects(
      () =>
        restartedGateway.confirmarTransferenciaTitular(
          holderSession,
          aprobacionLanza,
          "2026-11-28T15:03:10.000Z"
        ),
      /timeout de red/
    );
    assert.equal(confirmCalls, 2);
    assert.deepEqual(estadosDuranteConfirm, ["confirmando", "confirmando"]);
    const filaTrasError = db
      .prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?")
      .get(quoteLanza.referencia_proveedor) as { estado: string };
    assert.equal(filaTrasError.estado, "incierta");

    nextConfirmThrows = false;
    await assert.rejects(
      () =>
        restartedGateway.cotizarTransferenciaTitular(holderSession, {
          titular_id: "usr_mama_demo",
          belotag_destino: "@abuela.demo",
          monto: { unidades_menores: 300000, exponente: 2, moneda: "ARS" },
          solicitada_en: "2026-11-28T15:03:20.000Z",
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError &&
        err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
    );
    await assert.rejects(
      () =>
        restartedGateway.confirmarTransferenciaTitular(
          holderSession,
          aprobacionLanza,
          "2026-11-28T15:03:25.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError &&
        err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
    );
    assert.equal(confirmCalls, 2);

    // 12. Conciliar exige el mismo titular y el permiso 'Consultar'
    await assert.rejects(
      () =>
        restartedGateway.conciliarTransferenciaIncierto(
          { actorTipo: "padre", titularId: "usr_otro_padre", permisosOAuth: ["Consultar", "Operar"] },
          quoteLanza.referencia_proveedor
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_RECONCILE_TITULAR_MISMATCH"
    );
    await assert.rejects(
      () =>
        restartedGateway.conciliarTransferenciaIncierto(
          { actorTipo: "padre", titularId: "usr_mama_demo", permisosOAuth: ["Operar"] },
          quoteLanza.referencia_proveedor
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_RECONCILE_MISSING_CONSULT_SCOPE"
    );
    assert.equal(reconcileCalls, 1);

    const conciliacionLanza = await restartedGateway.conciliarTransferenciaIncierto(
      holderSession,
      quoteLanza.referencia_proveedor
    );
    assert.equal(conciliacionLanza.hallazgo, "encontrada_confirmada");
    assert.equal(reconcileCalls, 2);

    // 13. Una cotización todavía 'cotizada' no se puede conciliar (ni marcar como rechazada)
    const quoteSinConfirmar = await restartedGateway.cotizarTransferenciaTitular(holderSession, {
      titular_id: "usr_mama_demo",
      belotag_destino: "@abuela.demo",
      monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
      solicitada_en: "2026-11-28T15:04:00.000Z",
    });
    await assert.rejects(
      () =>
        restartedGateway.conciliarTransferenciaIncierto(
          holderSession,
          quoteSinConfirmar.referencia_proveedor
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_RECONCILE_NOT_UNCERTAIN"
    );
    assert.equal(reconcileCalls, 2);

    // 14. El bloqueo por incertidumbre se acota al titular: la transferencia incierta de usr_mama_demo
    // no impide que usr_otro_padre cotice
    nextConfirmUncertain = true;
    const confirmIncierto = await restartedGateway.confirmarTransferenciaTitular(
      holderSession,
      {
        titular_id: "usr_mama_demo",
        referencia_proveedor: quoteSinConfirmar.referencia_proveedor,
        belotag_destino: quoteSinConfirmar.belotag_destino,
        monto: quoteSinConfirmar.monto,
        comision: quoteSinConfirmar.comision,
        aprobada_en: "2026-11-28T15:04:10.000Z",
      },
      "2026-11-28T15:04:10.000Z"
    );
    assert.equal(confirmIncierto.estado, "incierto");
    nextConfirmUncertain = false;

    const otroSession = {
      actorTipo: "padre" as const,
      titularId: "usr_otro_padre",
      permisosOAuth: ["Consultar", "Operar"] as const,
    };
    const quoteOtro = await restartedGateway.cotizarTransferenciaTitular(otroSession, {
      titular_id: "usr_otro_padre",
      belotag_destino: "@abuela.demo",
      monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
      solicitada_en: "2026-11-28T15:04:20.000Z",
    });
    assert.ok(quoteOtro.referencia_proveedor);

    // 15. Un 'no_encontrada' de una transferencia ya enviada no la cierra como rechazada: sigue incierta
    nextReconcileHallazgo = "no_encontrada";
    const conciliacionNoEncontrada = await restartedGateway.conciliarTransferenciaIncierto(
      holderSession,
      quoteSinConfirmar.referencia_proveedor
    );
    assert.equal(conciliacionNoEncontrada.hallazgo, "no_encontrada");
    const filaNoEncontrada = db
      .prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?")
      .get(quoteSinConfirmar.referencia_proveedor) as { estado: string };
    assert.equal(filaNoEncontrada.estado, "incierta");
    await assert.rejects(
      () =>
        restartedGateway.cotizarTransferenciaTitular(holderSession, {
          titular_id: "usr_mama_demo",
          belotag_destino: "@abuela.demo",
          monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
          solicitada_en: "2026-11-28T15:04:30.000Z",
        }),
      (err: unknown) =>
        err instanceof ExecutionGuardError &&
        err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
    );
    nextReconcileHallazgo = "encontrada_confirmada";

    // 16. Un 'confirmando' reciente (confirm en curso) no se concilia; uno huérfano (proceso caído) sí
    db.prepare(
      `UPDATE transferencias_titular_belo SET estado = 'confirmando', actualizada_en = ?
       WHERE referencia_proveedor = ?`
    ).run("2026-11-28T15:05:00.000Z", quoteOtro.referencia_proveedor);
    const reconcileCallsAntes = reconcileCalls;
    await assert.rejects(
      () =>
        restartedGateway.conciliarTransferenciaIncierto(
          otroSession,
          quoteOtro.referencia_proveedor,
          "2026-11-28T15:05:30.000Z"
        ),
      (err: unknown) =>
        err instanceof ExecutionGuardError && err.code === "HOLDER_RECONCILE_CONFIRM_IN_PROGRESS"
    );
    assert.equal(reconcileCalls, reconcileCallsAntes);

    const conciliacionHuerfana = await restartedGateway.conciliarTransferenciaIncierto(
      otroSession,
      quoteOtro.referencia_proveedor,
      "2026-11-28T15:08:00.000Z"
    );
    assert.equal(conciliacionHuerfana.hallazgo, "encontrada_confirmada");
    const filaHuerfana = db
      .prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?")
      .get(quoteOtro.referencia_proveedor) as { estado: string };
    assert.equal(filaHuerfana.estado, "confirmada");

    // 17. Una transferencia 'pendiente_proveedor' (p. ej. awaiting_approval) se concilia hasta su estado final
    const quotePendiente = await restartedGateway.cotizarTransferenciaTitular(otroSession, {
      titular_id: "usr_otro_padre",
      belotag_destino: "@abuela.demo",
      monto: { unidades_menores: 100000, exponente: 2, moneda: "ARS" },
      solicitada_en: "2026-11-28T15:09:00.000Z",
    });
    nextConfirmPending = true;
    const confirmPendiente = await restartedGateway.confirmarTransferenciaTitular(
      otroSession,
      {
        titular_id: "usr_otro_padre",
        referencia_proveedor: quotePendiente.referencia_proveedor,
        belotag_destino: quotePendiente.belotag_destino,
        monto: quotePendiente.monto,
        comision: quotePendiente.comision,
        aprobada_en: "2026-11-28T15:04:40.000Z",
      },
      "2026-11-28T15:04:40.000Z"
    );
    nextConfirmPending = false;
    assert.equal(confirmPendiente.estado, "pendiente_proveedor");

    const conciliacionPendiente = await restartedGateway.conciliarTransferenciaIncierto(
      otroSession,
      quotePendiente.referencia_proveedor
    );
    assert.equal(conciliacionPendiente.hallazgo, "encontrada_confirmada");
    const filaPendiente = db
      .prepare("SELECT estado FROM transferencias_titular_belo WHERE referencia_proveedor = ?")
      .get(quotePendiente.referencia_proveedor) as { estado: string };
    assert.equal(filaPendiente.estado, "confirmada");
  } finally {
    db.close();
  }
});

test("Servidor Fastify arranca en memoria y responde GET /health con los 9 esquemas sin exponer banderas internas", async () => {
  const runtime = buildServer({
    rawEnv: {
      APP_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3000",
      BELO_REAL_ENABLED: "false",
    },
    repoRoot: REPO_ROOT,
    sqlitePathOverride: ":memory:",
  });

  try {
    const response = await runtime.app.inject({
      method: "GET",
      url: "/health",
    });
    assert.equal(response.statusCode, 200);
    const body = response.json() as Record<string, unknown>;
    assert.equal(body.status, "ok");
    assert.equal(Array.isArray(body.contracts_loaded), true);
    assert.equal((body.contracts_loaded as string[]).length, 9);
    assert.equal("belo_real_enabled" in body, false);
    assert.equal("pombo_provider" in body, false);
  } finally {
    await runtime.close();
  }
});
