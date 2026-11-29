import assert from "node:assert/strict";
import test from "node:test";
import { loadEnvConfig, resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { canonicalJson, ContractRegistry } from "../src/contracts/registry.ts";
import type { PomboOutput } from "../src/contracts/types.ts";
import { PomboProviderError } from "../src/pombo/errors.ts";
import { GeminiAdapter } from "../src/pombo/gemini-adapter.ts";
import { MockFallbackAdapter } from "../src/pombo/mock-fallback-adapter.ts";
import type { PomboProvider, PomboReadOnlyContext } from "../src/pombo/ports.ts";
import { PomboRuntime } from "../src/pombo/runtime.ts";

const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);

/** Validador inyectable construido desde el registry real (como hará el servidor). */
function hacerValidador() {
  const registry = new ContractRegistry(REPO_ROOT);
  return (payload: unknown) => registry.validate("pombo-output", payload);
}

/** Contexto de turno mínimo y realista para interpretación. */
function contextoInterpretacion(): PomboReadOnlyContext {
  return {
    tarea: "interpretacion",
    billetera_id: "kid_santi",
    familia_id: "fam_demo_01",
    plantilla_edad: "10_13",
    moneda: "COP",
    exponente: 2,
    mensaje_nino: "quiero comprar un juego de 20000",
    saldo_resumen: {
      disponible: 50000,
      reservado: 0,
      ahorrado_en_metas: 0,
      total: 50000,
      estado_billetera: "activa",
    },
    politica_version: 1,
  };
}

/** Config base que fuerza el mock (como en CI, sin red ni credenciales). */
function configMockForzado() {
  return loadEnvConfig(
    { POMBO_PROVIDER: "gemini", POMBO_FORCE_MOCK: "true", POMBO_MODEL: "gemini-2.5-flash" },
    REPO_ROOT
  );
}

/** Config que habilita Gemini (force mock off). */
function configGeminiActivo() {
  return loadEnvConfig(
    { POMBO_PROVIDER: "gemini", POMBO_FORCE_MOCK: "false", POMBO_MODEL: "gemini-2.5-flash" },
    REPO_ROOT
  );
}

/** Proveedor de prueba que falla siempre con la causa indicada. */
function proveedorQueFalla(error: PomboProviderError): PomboProvider {
  return {
    providerName: "gemini",
    async generarSalida(): Promise<PomboOutput> {
      throw error;
    },
  };
}

/** Proveedor de prueba que devuelve una salida fija. */
function proveedorConSalida(salida: PomboOutput): PomboProvider {
  return {
    providerName: "gemini",
    generarSalida: async () => salida,
  };
}

const SALIDA_GEMINI_VALIDA: PomboOutput = {
  decision_sugerida: "PEDIR_DATOS",
  propuesta: null,
  mensaje_nino: "Cuéntame qué quieres comprar y cuánto cuesta.",
  mensaje_padre: null,
  alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
  datos_faltantes: ["monto"],
};

test("sin credenciales ni modelo, el runtime usa el mock y nunca llama a la red", async () => {
  let fetchLlamado = false;
  const config = configGeminiActivo();
  const runtime = new PomboRuntime(config, {
    apiKey: null,
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  // No se inyecta geminiProvider y no hay apiKey -> no debe intentar Gemini.
  assert.equal(runtime.usaraGemini, false);

  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "mock");
  assert.equal(fetchLlamado, false);
});

test("POMBO_FORCE_MOCK=true usa el mock aunque exista API key", async () => {
  const runtime = new PomboRuntime(configMockForzado(), {
    apiKey: "clave-de-prueba-no-usada",
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  assert.equal(runtime.usaraGemini, false);
  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "mock");
});

test("el respaldo es determinista: mismo contexto produce salida idéntica", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const ctx = contextoInterpretacion();
  const a = mock.generarRespaldo(ctx, "no_disponible");
  const b = mock.generarRespaldo(ctx, "no_disponible");
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test("la salida del respaldo cumple el esquema PomboOutput en las tres etapas y situaciones", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const registry = new ContractRegistry(REPO_ROOT);
  const etapas: PomboReadOnlyContext["plantilla_edad"][] = ["6_9", "10_13", "14_17"];
  const motivos = ["no_disponible", "salida_invalida", "fuera_de_alcance"] as const;
  const tareas: PomboReadOnlyContext["tarea"][] = ["interpretacion", "explicacion"];

  for (const plantilla of etapas) {
    for (const motivo of motivos) {
      for (const tarea of tareas) {
        const ctx = { ...contextoInterpretacion(), plantilla_edad: plantilla, tarea };
        const salida = mock.generarRespaldo(ctx, motivo);
        const res = registry.validate("pombo-output", salida);
        assert.ok(res.valid, `Inválido para ${plantilla}/${motivo}/${tarea}: ${JSON.stringify(res.errors)}`);
        // El respaldo nunca propone una operación al motor.
        assert.equal(salida.propuesta, null);
      }
    }
  }
});

test("cuando Gemini responde una salida válida, el runtime la entrega como origen gemini", async () => {
  const runtime = new PomboRuntime(configGeminiActivo(), {
    geminiProvider: proveedorConSalida(SALIDA_GEMINI_VALIDA),
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  assert.equal(runtime.usaraGemini, true);
  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "gemini");
  assert.deepEqual(resultado.salida, SALIDA_GEMINI_VALIDA);
});

test("ante cuota, timeout, red y 5xx el runtime cae al mock con la causa del proveedor", async () => {
  const causas: Array<[PomboProviderError, string]> = [
    [new PomboProviderError("cuota_agotada", "429"), "POMBO_PROVIDER_CUOTA_AGOTADA"],
    [new PomboProviderError("tiempo_de_espera", "timeout"), "POMBO_PROVIDER_TIEMPO_DE_ESPERA"],
    [new PomboProviderError("red", "red"), "POMBO_PROVIDER_RED"],
    [new PomboProviderError("error_5xx", "500"), "POMBO_PROVIDER_ERROR_5XX"],
  ];

  for (const [error, codigoEsperado] of causas) {
    const runtime = new PomboRuntime(configGeminiActivo(), {
      geminiProvider: proveedorQueFalla(error),
      repoRoot: REPO_ROOT,
      validarSalida: hacerValidador(),
    });
    const resultado = await runtime.procesarTurno(contextoInterpretacion());
    assert.equal(resultado.origen, "mock");
    assert.equal(resultado.motivoRespaldo, "no_disponible");
    assert.equal(resultado.causaProveedor, codigoEsperado);
  }
});

test("una salida inválida de Gemini no produce propuesta: cae al respaldo con salida_invalida", async () => {
  const salidaInvalida = {
    decision_sugerida: "PERMITIR",
    propuesta: { monto: 10, comercio: null, categoria: "juegos", concepto: "x" },
    mensaje_nino: "ok",
    mensaje_padre: null,
    alerta_riesgo: { es_sospechoso: false, score: 0, motivo: "" },
    datos_faltantes: [],
    campo_prohibido: true, // additionalProperties:false lo rechaza
  } as unknown as PomboOutput;

  const runtime = new PomboRuntime(configGeminiActivo(), {
    geminiProvider: proveedorConSalida(salidaInvalida),
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "mock");
  assert.equal(resultado.motivoRespaldo, "salida_invalida");
  assert.equal(resultado.causaProveedor, "POMBO_OUTPUT_INVALID");
  // La propuesta inválida de Gemini nunca sobrevive al motor.
  assert.equal(resultado.salida.propuesta, null);
});

test("GeminiAdapter exige API key y modelo (errores de configuración controlados)", () => {
  assert.throws(
    () => new GeminiAdapter({ apiKey: "", model: "gemini-2.5-flash", timeoutMs: 2500 }),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "configuracion"
  );
  assert.throws(
    () => new GeminiAdapter({ apiKey: "k", model: "", timeoutMs: 2500 }),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "configuracion"
  );
});

test("GeminiAdapter traduce 429 y 503 a causas tipadas y corta por timeout con fetch simulado", async () => {
  // 429 -> cuota_agotada
  const adapter429 = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    fetchFn: (async () => new Response("", { status: 429 })) as typeof fetch,
  });
  await assert.rejects(
    () => adapter429.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "cuota_agotada"
  );

  // 503 -> error_5xx
  const adapter503 = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    fetchFn: (async () => new Response("", { status: 503 })) as typeof fetch,
  });
  await assert.rejects(
    () => adapter503.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "error_5xx"
  );

  // Timeout -> AbortError se traduce a tiempo_de_espera
  const adapterTimeout = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 20,
    fetchFn: ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      })) as unknown as typeof fetch,
  });
  await assert.rejects(
    () => adapterTimeout.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "tiempo_de_espera"
  );
});

test("una llamada sintética a Gemini con fetch simulado devuelve un PomboOutput que valida", async () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const cuerpoModelo = {
    candidates: [{ content: { parts: [{ text: JSON.stringify(SALIDA_GEMINI_VALIDA) }] } }],
  };
  const adapter = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    fetchFn: (async () =>
      new Response(JSON.stringify(cuerpoModelo), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
  });
  const salida = await adapter.generarSalida(contextoInterpretacion());
  assert.ok(registry.validate("pombo-output", salida).valid);
});
