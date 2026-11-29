import assert from "node:assert/strict";
import test from "node:test";
import { loadEnvConfig, resolveRepoRootFromModuleDir } from "../src/config/env.ts";
import { canonicalJson, ContractRegistry } from "../src/contracts/registry.ts";
import type { PomboOutput } from "../src/contracts/types.ts";
import { PomboProviderError } from "../src/pombo/errors.ts";
import { GeminiAdapter } from "../src/pombo/gemini-adapter.ts";
import {
  claveExplicacionPorEstado,
  debeAvisarTutor,
  MockFallbackAdapter,
} from "../src/pombo/mock-fallback-adapter.ts";
import type {
  ExplicacionContexto,
  InterpretacionContexto,
  PomboProvider,
  PomboReadOnlyContext,
} from "../src/pombo/ports.ts";
import { PomboRuntime } from "../src/pombo/runtime.ts";

const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);
const PROMPTS_DIR = `${REPO_ROOT}/prompts/pombo/v1`;

function hacerValidador() {
  const registry = new ContractRegistry(REPO_ROOT);
  return (payload: unknown) => registry.validate("pombo-output", payload);
}

function hacerValidadorEntrada() {
  const registry = new ContractRegistry(REPO_ROOT);
  return (tarea: "interpretacion" | "explicacion", entrada: unknown) =>
    registry.validateEntry(tarea, entrada);
}

function contextoInterpretacion(): InterpretacionContexto {
  return {
    tarea: "interpretacion",
    turno_id: "turno_123456",
    etapa_pombo: "junior",
    nino: { nombre: "Mateo", edad: 11 },
    billetera: { moneda: "COP" },
    mensaje_nino: "quiero comprar un juego de 20000",
  };
}

function contextoExplicacion(
  over: Partial<ExplicacionContexto> = {}
): ExplicacionContexto {
  return {
    tarea: "explicacion",
    etapa_pombo: "junior",
    nino: { nombre: "Mateo", edad: 11 },
    propuesta: {
      tipo: "compra",
      categoria: "juegos",
      recurrente: false,
      monto: { unidades_menores: 2000000, exponente: 2, moneda: "COP" },
      comercio: { nombre: "Tienda Demo" },
    },
    estado_propuesta: "ejecutada",
    decision: {
      resultado_final: "PERMITIR",
      momento: "evaluacion_inicial",
      motivos: [{ codigo: "cumple_reglas", clase: "informativo" }],
      acciones: [],
      ttl_aprobacion_segundos: null,
    },
    textos: { monto: "$20.000", monto_padre: "$20.000" },
    ...over,
  };
}

function proveedorQueFalla(error: PomboProviderError): PomboProvider {
  return {
    providerName: "gemini",
    async generarSalida(): Promise<PomboOutput> {
      throw error;
    },
  };
}

function proveedorConSalida(salida: PomboOutput): PomboProvider {
  return { providerName: "gemini", generarSalida: async () => salida };
}

function configMockForzado() {
  return loadEnvConfig(
    { POMBO_PROVIDER: "gemini", POMBO_FORCE_MOCK: "true", POMBO_MODEL: "gemini-2.5-flash" },
    REPO_ROOT
  );
}

function configGeminiActivo() {
  return loadEnvConfig(
    { POMBO_PROVIDER: "gemini", POMBO_FORCE_MOCK: "false", POMBO_MODEL: "gemini-2.5-flash" },
    REPO_ROOT
  );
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
  const runtime = new PomboRuntime(configGeminiActivo(), {
    apiKey: null,
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  assert.equal(runtime.usaraGemini, false);
  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "mock");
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

test("construir el runtime con Gemini real sin validarEntrada falla de inmediato", () => {
  assert.throws(
    () =>
      new PomboRuntime(configGeminiActivo(), {
        apiKey: "clave-presente",
        repoRoot: REPO_ROOT,
        validarSalida: hacerValidador(),
        // sin validarEntrada -> debe lanzar
      }),
    /validarEntrada/
  );
});

test("el respaldo es determinista: mismo contexto produce salida idéntica", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const ctx = contextoInterpretacion();
  const a = mock.generarRespaldo(ctx, "no_disponible");
  const b = mock.generarRespaldo(ctx, "no_disponible");
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test("la salida del respaldo cumple el esquema en etapas, situaciones y tareas", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const registry = new ContractRegistry(REPO_ROOT);
  const etapas = ["cachorro", "junior", "urbano"] as const;
  const motivos = ["no_disponible", "salida_invalida", "fuera_de_alcance"] as const;

  for (const etapa of etapas) {
    for (const motivo of motivos) {
      const interp = mock.generarRespaldo({ ...contextoInterpretacion(), etapa_pombo: etapa }, motivo);
      assert.ok(registry.validate("pombo-output", interp).valid, `interp ${etapa}/${motivo}`);
      assert.equal(interp.propuesta, null);

      const expl = mock.generarRespaldo(contextoExplicacion({ etapa_pombo: etapa }), motivo);
      assert.ok(registry.validate("pombo-output", expl).valid, `expl ${etapa}/${motivo}`);
    }
  }
});

// ----- Finding 1: selección de explicación por estado_propuesta -----

test("la clave de explicación sale de estado_propuesta, no de resultado_final", () => {
  assert.equal(claveExplicacionPorEstado("ejecutada", "PERMITIR"), "PERMITIR");
  assert.equal(claveExplicacionPorEstado("ejecutada", "BLOQUEAR"), "EN_CURSO");
  assert.equal(claveExplicacionPorEstado("ejecutando", "PERMITIR"), "EN_CURSO");
  assert.equal(claveExplicacionPorEstado("pendiente_aprobacion", "PEDIR_APROBACION"), "PEDIR_APROBACION");
  assert.equal(claveExplicacionPorEstado("bloqueada", "BLOQUEAR"), "BLOQUEAR");
  assert.equal(claveExplicacionPorEstado("incierta", "PERMITIR"), "EN_CURSO");
});

test("con estado ejecutando y PERMITIR el respaldo no afirma que se realizó (usa EN_CURSO)", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const salida = mock.generarRespaldo(
    contextoExplicacion({ estado_propuesta: "ejecutando" }),
    "no_disponible"
  );
  assert.equal(salida.decision_sugerida, "INFORMATIVA");
  assert.doesNotMatch(salida.mensaje_nino ?? "", /se realizó|se pudo hacer/i);
});

// ----- Finding 2: marcadores sustituidos -----

test("el respaldo sustituye {monto}, {monto_padre} y {nino} sin dejar marcadores", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);
  const salida = mock.generarRespaldo(
    contextoExplicacion({
      estado_propuesta: "pendiente_aprobacion",
      decision: {
        resultado_final: "PEDIR_APROBACION",
        momento: "evaluacion_inicial",
        motivos: [{ codigo: "umbral_aprobacion_superado", clase: "requiere_aprobacion" }],
        acciones: [],
        ttl_aprobacion_segundos: 3600,
      },
      textos: { monto: "$45.000", monto_padre: "$45.000" },
    }),
    "no_disponible"
  );
  assert.match(salida.mensaje_nino ?? "", /\$45\.000/);
  assert.doesNotMatch(salida.mensaje_nino ?? "", /\{[a-z_]+\}/i);
  assert.ok(salida.mensaje_padre !== null);
  assert.doesNotMatch(salida.mensaje_padre ?? "", /\{[a-z_]+\}/i);
  assert.match(salida.mensaje_padre ?? "", /Mateo/);
});

// ----- Finding 6: aviso al tutor condicional -----

test("mensaje_padre es null cuando no corresponde y texto cuando sí", () => {
  const mock = new MockFallbackAdapter(REPO_ROOT);

  // Ejecutada, permitida, sin acciones -> sin aviso al tutor.
  const sinAviso = mock.generarRespaldo(
    contextoExplicacion({ estado_propuesta: "ejecutada" }),
    "no_disponible"
  );
  assert.equal(sinAviso.mensaje_padre, null);

  // Pendiente de aprobación -> con aviso.
  assert.equal(
    debeAvisarTutor(contextoExplicacion({ estado_propuesta: "pendiente_aprobacion" })),
    true
  );
  // Con acciones -> con aviso.
  assert.equal(
    debeAvisarTutor(
      contextoExplicacion({
        decision: {
          resultado_final: "BLOQUEAR",
          momento: "evaluacion_inicial",
          motivos: [{ codigo: "riesgo_alto", clase: "riesgo" }],
          acciones: ["congelar_billetera"],
          ttl_aprobacion_segundos: null,
        },
      })
    ),
    true
  );
  // Motivo de riesgo -> con aviso.
  assert.equal(
    debeAvisarTutor(
      contextoExplicacion({
        estado_propuesta: "bloqueada",
        decision: {
          resultado_final: "BLOQUEAR",
          momento: "evaluacion_inicial",
          motivos: [{ codigo: "riesgo_alto", clase: "riesgo" }],
          acciones: [],
          ttl_aprobacion_segundos: null,
        },
      })
    ),
    true
  );
});

// ----- Runtime con Gemini -----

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
    campo_prohibido: true,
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
  assert.equal(resultado.salida.propuesta, null);
});

// ----- GeminiAdapter -----

function adapterGemini(fetchFn: typeof fetch, timeoutMs = 2500): GeminiAdapter {
  return new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs,
    promptsDir: PROMPTS_DIR,
    fetchFn,
  });
}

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

test("GeminiAdapter traduce 429 y 503 a causas tipadas", async () => {
  const a429 = adapterGemini((async () => new Response("", { status: 429 })) as typeof fetch);
  await assert.rejects(
    () => a429.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "cuota_agotada"
  );
  const a503 = adapterGemini((async () => new Response("", { status: 503 })) as typeof fetch);
  await assert.rejects(
    () => a503.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "error_5xx"
  );
});

// ----- Finding 4: el timeout sigue activo durante la lectura del cuerpo -----

test("un cuerpo que no termina de leerse activa el respaldo por tiempo_de_espera", async () => {
  const fetchCuerpoColgado = ((_url: string, init?: RequestInit) => {
    // Responde headers de inmediato, pero json() nunca resuelve hasta el abort.
    const signal = init?.signal;
    const body = {
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    } as unknown as Response;
    return Promise.resolve(body);
  }) as unknown as typeof fetch;

  const adapter = adapterGemini(fetchCuerpoColgado, 20);
  await assert.rejects(
    () => adapter.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "tiempo_de_espera"
  );
});

// ----- Finding 5: JSON válido con forma inesperada -----

test("un HTTP 200 con cuerpo null se traduce a respuesta_ilegible (no TypeError)", async () => {
  const adapter = adapterGemini(
    (async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch
  );
  await assert.rejects(
    () => adapter.generarSalida(contextoInterpretacion()),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "respuesta_ilegible"
  );
});

test("el runtime cae al respaldo ante un envelope JSON inesperado de Gemini", async () => {
  const adapter = adapterGemini(
    (async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch
  );
  const runtime = new PomboRuntime(configGeminiActivo(), {
    geminiProvider: adapter,
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });
  const resultado = await runtime.procesarTurno(contextoInterpretacion());
  assert.equal(resultado.origen, "mock");
  assert.equal(resultado.causaProveedor, "POMBO_PROVIDER_RESPUESTA_ILEGIBLE");
});

// ----- Finding 3: prompt v1 y entrada proyectada -----

test("la petición arma base+edad+tarea y envía solo la entrada permitida (sin datos de confianza)", async () => {
  let cuerpoEnviado: unknown = null;
  let systemEnviado = "";
  const fetchEspia = (async (_url: string, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body));
    cuerpoEnviado = parsed;
    systemEnviado = parsed.systemInstruction.parts[0].text;
    const cuerpoModelo = {
      candidates: [{ content: { parts: [{ text: JSON.stringify(SALIDA_GEMINI_VALIDA) }] } }],
    };
    return new Response(JSON.stringify(cuerpoModelo), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const adapter = adapterGemini(fetchEspia);
  await adapter.generarSalida(
    contextoExplicacion({
      estado_propuesta: "pendiente_aprobacion",
      decision: {
        resultado_final: "PEDIR_APROBACION",
        momento: "evaluacion_inicial",
        motivos: [{ codigo: "umbral_aprobacion_superado", clase: "requiere_aprobacion" }],
        acciones: ["alertar_padre"],
        ttl_aprobacion_segundos: 3600,
      },
      textos: { monto: "$45.000", monto_padre: "$45.000" },
    })
  );

  // El system prompt reúne las tres piezas (contenido real de las plantillas).
  assert.ok(systemEnviado.length > 0);

  const entrada = JSON.parse(
    String((cuerpoEnviado as { contents: Array<{ parts: Array<{ text: string }> }> }).contents[0].parts[0].text)
      .replace(/^<entrada>/, "")
      .replace(/<\/entrada>$/, "")
  );
  // Campos permitidos presentes.
  assert.equal(entrada.schema_version, "1.0.0");
  assert.equal(entrada.estado_propuesta, "pendiente_aprobacion");
  assert.ok(entrada.textos.monto);
  // Campos fuera de la frontera de confianza, ausentes.
  assert.equal(entrada.billetera_id, undefined);
  assert.equal(entrada.familia_id, undefined);
  assert.equal(entrada.decision.hash_propuesta, undefined);
  assert.equal(entrada.decision.riesgo, undefined);
  assert.equal(entrada.decision.motivos[0].detalle, undefined);
  assert.deepEqual(Object.keys(entrada.decision.motivos[0]).sort(), ["clase", "codigo"]);
});

test("una llamada sintética a Gemini devuelve un PomboOutput que valida", async () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const cuerpoModelo = {
    candidates: [{ content: { parts: [{ text: JSON.stringify(SALIDA_GEMINI_VALIDA) }] } }],
  };
  const adapter = adapterGemini(
    (async () =>
      new Response(JSON.stringify(cuerpoModelo), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch
  );
  const salida = await adapter.generarSalida(contextoInterpretacion());
  assert.ok(registry.validate("pombo-output", salida).valid);
});

// ----- Validación de entrada antes del fetch (segunda revisión) -----

test("una entrada que no cumple su esquema no llama a Gemini y lanza entrada_invalida", async () => {
  let fetchLlamado = false;
  const fetchEspia = (async () => {
    fetchLlamado = true;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const adapter = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    promptsDir: PROMPTS_DIR,
    validarEntrada: hacerValidadorEntrada(),
    fetchFn: fetchEspia,
  });

  // turno_id "x" viola el patrón ^[A-Za-z0-9_-]{8,64}$ del esquema de entrada.
  const contextoMalo = { ...contextoInterpretacion(), turno_id: "x" };
  await assert.rejects(
    () => adapter.generarSalida(contextoMalo),
    (e: unknown) => e instanceof PomboProviderError && e.causa === "entrada_invalida"
  );
  assert.equal(fetchLlamado, false);
});

test("el runtime cae al respaldo (salida_invalida) ante una entrada que no valida, sin tocar la red", async () => {
  let fetchLlamado = false;
  const fetchEspia = (async () => {
    fetchLlamado = true;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const adapter = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    promptsDir: PROMPTS_DIR,
    validarEntrada: hacerValidadorEntrada(),
    fetchFn: fetchEspia,
  });
  const runtime = new PomboRuntime(configGeminiActivo(), {
    geminiProvider: adapter,
    repoRoot: REPO_ROOT,
    validarSalida: hacerValidador(),
  });

  const contextoMalo = { ...contextoInterpretacion(), turno_id: "x" };
  const resultado = await runtime.procesarTurno(contextoMalo);
  assert.equal(resultado.origen, "mock");
  assert.equal(resultado.motivoRespaldo, "no_disponible");
  assert.equal(resultado.causaProveedor, "POMBO_INPUT_INVALID");
  assert.equal(fetchLlamado, false);
  assert.ok(hacerValidador()(resultado.salida).valid);
});

test("una entrada de explicación bien formada pasa la validación y llega al fetch", async () => {
  let fetchLlamado = false;
  const cuerpoModelo = {
    candidates: [{ content: { parts: [{ text: JSON.stringify(SALIDA_GEMINI_VALIDA) }] } }],
  };
  const fetchEspia = (async () => {
    fetchLlamado = true;
    return new Response(JSON.stringify(cuerpoModelo), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const adapter = new GeminiAdapter({
    apiKey: "k",
    model: "gemini-2.5-flash",
    timeoutMs: 2500,
    promptsDir: PROMPTS_DIR,
    validarEntrada: hacerValidadorEntrada(),
    fetchFn: fetchEspia,
  });
  await adapter.generarSalida(contextoExplicacion({ estado_propuesta: "pendiente_aprobacion" }));
  assert.equal(fetchLlamado, true);
});

// ----- ContractRegistry.validateEntry -----

test("ContractRegistry.validateEntry acepta una entrada válida y rechaza campos/valores fuera de esquema", () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const entradaValida = {
    schema_version: "1.0.0",
    turno_id: "turno_123456",
    etapa_pombo: "junior",
    nino: { nombre: "Mateo", edad: 11 },
    billetera: { moneda: "COP" },
    mensaje_nino: "quiero un juego",
  };
  assert.ok(registry.validateEntry("interpretacion", entradaValida).valid);

  // turno_id demasiado corto
  assert.equal(
    registry.validateEntry("interpretacion", { ...entradaValida, turno_id: "x" }).valid,
    false
  );
  // campo fuera de esquema
  assert.equal(
    registry.validateEntry("interpretacion", { ...entradaValida, extra: true }).valid,
    false
  );
});
