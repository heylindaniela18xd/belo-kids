import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type {
  BeloAdapter,
  BeloMcpBridge,
  HolderTransferPreviewQuote,
} from "../src/belo/ports.ts";
import type {
  Aprobacion,
  Decision,
  SolicitudEjecucion,
} from "../src/contracts/types.ts";
import {
  ExecutionGuardError,
  HolderMcpOrchestratorGateway,
  executeThroughOrchestratorGuard,
} from "../src/orchestrator/ports.ts";
import { buildServer } from "../src/server.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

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

test("Aislamiento estático: ningún módulo en backend/src/pombo importa belo, db ni config ni alcanza BeloMcpBridge", () => {
  const pomboDir = path.join(REPO_ROOT, "backend", "src", "pombo");
  const pomboFiles = collectTsFiles(pomboDir);
  assert.ok(pomboFiles.length >= 1);

  for (const file of pomboFiles) {
    const source = readFileSync(file, "utf8");
    assert.equal(
      /from\s+["'][^"']*\/belo\//.test(source),
      false,
      `El archivo ${file} no puede importar módulos de belo/`
    );
    assert.equal(
      /BeloMcpBridge|BeloAdapter/.test(source),
      false,
      `El archivo ${file} no puede referenciar BeloMcpBridge ni BeloAdapter`
    );
    assert.equal(
      /from\s+["'][^"']*\/db\//.test(source),
      false,
      `El archivo ${file} no puede importar módulos de db/`
    );
    assert.equal(
      /from\s+["'][^"']*\/config\//.test(source),
      false,
      `El archivo ${file} no puede importar módulos de config/`
    );
  }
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

test("Pasarela BeloMcpBridge: lectura de saldo autorizada, confirm exige aprobación de cotización exacta y resultado incierto se concilia sin otra preview", async () => {
  let previewCalls = 0;
  let confirmCalls = 0;
  let reconcileCalls = 0;
  let nextConfirmUncertain = false;

  const fakeBridge: BeloMcpBridge = {
    async consultarSaldoTitular(titularId) {
      return {
        titular_id: titularId,
        saldos: [{ unidades_menores: 25000000, exponente: 2, moneda: "ARS" }],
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
        hallazgo: "encontrada_confirmada",
        monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
        comision: { unidades_menores: 0, exponente: 2, moneda: "ARS" },
        expira_en: null,
        motivo_rechazo: null,
        consultado_en: "2026-11-28T15:02:00.000Z",
      };
    },
  };

  const gateway = new HolderMcpOrchestratorGateway(fakeBridge);

  // 1. Pombo o un hijo nunca pueden consultar saldo del titular ni operar en BeloMcpBridge
  await assert.rejects(
    () =>
      gateway.leerSaldoTitular({
        actorTipo: "pombo",
        titularId: "usr_mama_demo",
        permisosOAuth: ["Consultar"],
        belotagsPermitidos: ["@abuela.demo"],
      }),
    (err: unknown) =>
      err instanceof ExecutionGuardError && err.code === "HOLDER_BALANCE_FORBIDDEN_ACTOR"
  );

  const saldoTitular = await gateway.leerSaldoTitular({
    actorTipo: "padre",
    titularId: "usr_mama_demo",
    permisosOAuth: ["Consultar"],
    belotagsPermitidos: ["@abuela.demo"],
  });
  assert.equal(saldoTitular.titular_id, "usr_mama_demo");

  // 2. Cotizar exige permiso Operar y belotag permitido
  const holderSession = {
    actorTipo: "padre" as const,
    titularId: "usr_mama_demo",
    permisosOAuth: ["Consultar", "Operar"] as const,
    belotagsPermitidos: ["@abuela.demo"],
  };

  const quote = await gateway.cotizarTransferenciaTitular(holderSession, {
    titular_id: "usr_mama_demo",
    belotag_destino: "@abuela.demo",
    monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
    solicitada_en: "2026-11-28T15:00:00.000Z",
  });
  assert.equal(previewCalls, 1);

  // 3. Nunca confirma si cambian los términos (monto, comisión o destino) o si venció la cotización
  await assert.rejects(
    () =>
      gateway.confirmarTransferenciaTitular(
        holderSession,
        {
          titular_id: "usr_mama_demo",
          referencia_proveedor: quote.referencia_proveedor,
          belotag_destino: "@abuela.demo",
          monto: { unidades_menores: 900000, exponente: 2, moneda: "ARS" },
          comision: quote.comision,
          aprobada_en: "2026-11-28T15:00:30.000Z",
        },
        "2026-11-28T15:00:30.000Z"
      ),
    (err: unknown) =>
      err instanceof ExecutionGuardError && err.code === "HOLDER_CONFIRM_QUOTE_TERMS_MISMATCH"
  );
  assert.equal(confirmCalls, 0);

  // 4. Cuando la confirmación da resultado incierto, bloquea crear otra preview hasta conciliar por transactionId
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

  await assert.rejects(
    () =>
      gateway.cotizarTransferenciaTitular(holderSession, {
        titular_id: "usr_mama_demo",
        belotag_destino: "@abuela.demo",
        monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
        solicitada_en: "2026-11-28T15:01:10.000Z",
      }),
    (err: unknown) =>
      err instanceof ExecutionGuardError &&
      err.code === "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION"
  );
  assert.equal(previewCalls, 1);

  // Conciliar por el transactionId guardado resuelve la incertidumbre sin pedir otra preview
  const reconciliacion = await gateway.conciliarTransferenciaIncierto(
    holderSession,
    quote.referencia_proveedor
  );
  assert.equal(reconciliacion.hallazgo, "encontrada_confirmada");
  assert.equal(reconcileCalls, 1);
  assert.equal(previewCalls, 1);
});

test("Servidor Fastify arranca en memoria y responde GET /health con los 9 esquemas de contracts/v1/ cargados", async () => {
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
    const body = response.json() as {
      status: string;
      belo_real_enabled: boolean;
      contracts_loaded: string[];
    };
    assert.equal(body.status, "ok");
    assert.equal(body.belo_real_enabled, false);
    assert.equal(body.contracts_loaded.length, 9);
  } finally {
    await runtime.close();
  }
});
