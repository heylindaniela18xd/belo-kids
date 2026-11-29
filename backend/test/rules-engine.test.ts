import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ContractRegistry } from "../src/contracts/registry.ts";
import type {
  Aprobacion,
  Decision,
  Politica,
  Propuesta,
  ReglaPolitica,
  Saldo,
} from "../src/contracts/types.ts";
import { evaluateProposalDecision, type EvaluateProposalDecisionInput } from "../src/rules/engine.ts";
import {
  classifyRiskScore,
  evaluateRiskSignals,
  type HistorialIntentoBilletera,
  type RiskDetectionContext,
} from "../src/rules/risk-detector.ts";
import { getLocalTimeInZone, isTimeWithinBlockedWindow } from "../src/rules/timezone.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "contracts", "v1", "examples");

function loadExample<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), "utf8")) as T;
}

const contracts = new ContractRegistry(REPO_ROOT);
const politicaSanti = loadExample<Politica>("politica-santi.json");
const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");
const propPase = loadExample<Propuesta>("propuesta-compra-con-aprobacion.json");
const propCobro = loadExample<Propuesta>("propuesta-cobro-sospechoso.json");
const aprAprobada = loadExample<Aprobacion>("aprobacion-aprobada.json");

/** Contexto de riesgo neutro: comercios y contactos conocidos de Santi, sin historial. */
const CONTEXTO_NEUTRO = {
  historial_reciente: [] as HistorialIntentoBilletera[],
  comercios_conocidos: ["mch_libreria_demo", "mch_juego_demo"],
  contactos_conocidos: ["contacto_abuela"],
};

/** 15:30 hora de Buenos Aires del 27/11, dentro de los períodos de `saldo-antes-del-pase.json`. */
const EVALUADO_TARDE = "2026-11-27T18:30:00.310Z";

function evaluar(overrides: Partial<EvaluateProposalDecisionInput> = {}): Decision {
  return evaluateProposalDecision({
    decision_id: "dec_prueba_01",
    propuesta: propLibro,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: EVALUADO_TARDE,
    riesgo_contexto: CONTEXTO_NEUTRO,
    contracts,
    ...overrides,
  });
}

function conReglas(extra: ReglaPolitica[]): Politica {
  return { ...politicaSanti, reglas: [...politicaSanti.reglas, ...extra] };
}

function motivos(decision: Decision): string[] {
  return decision.motivos.map((m) => m.codigo);
}

function esBloqueoEnCerrado(decision: Decision): void {
  assert.equal(decision.resultado_final, "BLOQUEAR");
  assert.equal(decision.resultado_motor, "BLOQUEAR");
  assert.deepEqual(motivos(decision), ["error_interno"]);
}

function riesgo(ctx: Partial<RiskDetectionContext> & { propuesta?: Propuesta; evaluado_en?: string }) {
  return evaluateRiskSignals({
    politica: politicaSanti,
    propuesta: propLibro,
    evaluado_en: EVALUADO_TARDE,
    ...CONTEXTO_NEUTRO,
    ...ctx,
  } as RiskDetectionContext);
}

function codigosSenales(ctx: Parameters<typeof riesgo>[0]): string[] {
  return riesgo(ctx).riesgo.senales.map((s) => s.codigo);
}

function intento(overrides: Partial<HistorialIntentoBilletera>): HistorialIntentoBilletera {
  return {
    propuesta_id: "prop_previo_01",
    ts: "2026-11-27T18:29:30.000Z",
    monto_unidades_menores: 1200000,
    moneda: "ARS",
    categoria: "libros",
    comercio_id: "mch_libreria_demo",
    comercio_nombre: "Libreria Demo",
    ...overrides,
  };
}

test("BK-10 reproduce exactamente los 5 vectores de decision-*.json ejecutando el detector de riesgo", () => {
  const expectedPermitir = loadExample<Decision>("decision-permitir.json");
  const expectedPedir = loadExample<Decision>("decision-pedir-aprobacion.json");
  const expectedRiesgoAlto = loadExample<Decision>("decision-bloqueo-riesgo-alto.json");
  const expectedReevalOk = loadExample<Decision>("decision-reevaluacion-ok.json");
  const expectedReevalSaldoCambio = loadExample<Decision>("decision-reevaluacion-saldo-cambio.json");

  // El score base es riesgo de contexto que se suma a las señales; aquí no hay ninguna señal activa.
  assert.deepEqual(
    evaluar({
      decision_id: expectedPermitir.decision_id,
      saldo: { ...saldoAntes, version: 6 },
      evaluado_en: expectedPermitir.evaluado_en,
      riesgo_contexto: { ...CONTEXTO_NEUTRO, score_base: 8 },
    }),
    expectedPermitir
  );

  assert.deepEqual(
    evaluar({
      decision_id: expectedPedir.decision_id,
      propuesta: propPase,
      evaluado_en: expectedPedir.evaluado_en,
      riesgo_contexto: { ...CONTEXTO_NEUTRO, score_base: 12 },
    }),
    expectedPedir
  );

  // 5 cargos de $2.000 en 3 minutos en un comercio nuevo: el 5.º dispara el escalamiento (45 + 30 + 10)
  const historialPrevio4Cargos = ["01", "02", "03", "04"].map((n, i) =>
    intento({
      propuesta_id: `prop_cobro_juego_${n}`,
      ts: ["2026-11-27T20:00:30.000Z", "2026-11-27T20:01:10.000Z", "2026-11-27T20:01:55.000Z", "2026-11-27T20:02:40.000Z"][i],
      monto_unidades_menores: 200000,
      categoria: "juegos",
      comercio_id: "mch_tienda_nueva_demo",
      comercio_nombre: "Tienda Nueva Demo",
    })
  );
  const contextoCobro = {
    ...CONTEXTO_NEUTRO,
    suscripciones_aprobadas: [],
    historial_reciente: historialPrevio4Cargos,
  };
  const detalleRiesgo = riesgo({
    propuesta: propCobro,
    evaluado_en: expectedRiesgoAlto.evaluado_en,
    ...contextoCobro,
  });
  assert.equal(detalleRiesgo.evento_escalamiento_id, "prop_cobro_juego_05");
  assert.equal(detalleRiesgo.riesgo.score, 85);

  assert.deepEqual(
    evaluar({
      decision_id: expectedRiesgoAlto.decision_id,
      propuesta: propCobro,
      saldo: { ...saldoAntes, version: 12 },
      evaluado_en: expectedRiesgoAlto.evaluado_en,
      riesgo_contexto: contextoCobro,
    }),
    expectedRiesgoAlto
  );

  assert.deepEqual(
    evaluar({
      decision_id: expectedReevalOk.decision_id,
      propuesta: propPase,
      momento: "reevaluacion_post_aprobacion",
      aprobacion: aprAprobada,
      evaluado_en: expectedReevalOk.evaluado_en,
      riesgo_contexto: { ...CONTEXTO_NEUTRO, score_base: 12 },
    }),
    expectedReevalOk
  );

  assert.deepEqual(
    evaluar({
      decision_id: expectedReevalSaldoCambio.decision_id,
      propuesta: propPase,
      saldo: loadExample<Saldo>("saldo-tras-cambio-externo.json"),
      momento: "reevaluacion_post_aprobacion",
      aprobacion: aprAprobada,
      evaluado_en: expectedReevalSaldoCambio.evaluado_en,
      riesgo_contexto: { ...CONTEXTO_NEUTRO, score_base: 12 },
    }),
    expectedReevalSaldoCambio
  );
});

test("Reevaluación: sin el objeto aprobación, o con una aprobación vencida, ajena, de otro hash o rechazada, nunca se permite", () => {
  const reevaluar = (aprobacion: Aprobacion | null | undefined, extra: Partial<EvaluateProposalDecisionInput> = {}) =>
    evaluar({
      propuesta: propPase,
      momento: "reevaluacion_post_aprobacion",
      aprobacion,
      evaluado_en: "2026-11-27T19:18:42.510Z",
      ...extra,
    });

  // Caso del revisor: $45.000 sobre el umbral de $30.000 con solo un id de aprobación
  esBloqueoEnCerrado(reevaluar(undefined));
  esBloqueoEnCerrado(reevaluar(null));

  const invalidas: Array<[string, Aprobacion]> = [
    ["vencida", { ...aprAprobada, expira_en: "2026-11-27T19:18:00.000Z" }],
    ["de otra propuesta", { ...aprAprobada, propuesta_id: "prop_otra_01" }],
    ["con otro hash", { ...aprAprobada, hash_propuesta: "0".repeat(64) }],
    ["rechazada", { ...aprAprobada, estado: "rechazada", decision: { ...aprAprobada.decision!, resultado: "rechazar" } }],
  ];
  for (const [caso, aprobacion] of invalidas) {
    const decision = reevaluar(aprobacion);
    assert.equal(decision.resultado_final, "BLOQUEAR", caso);
    assert.ok(decision.motivos.every((m) => !m.cubierto_por_aprobacion), caso);
  }

  // Con aprobación válida, un bloqueo de regla (horario nocturno) o un riesgo alto siguen bloqueando
  const noche = reevaluar(aprAprobada, { evaluado_en: "2026-11-27T19:39:00.000Z", politica: conReglas([
    { regla_id: "regla_horario_tarde", tipo: "horario_bloqueado", activa: true, desde: "16:00", hasta: "17:00", accion: "bloquear" },
  ]) });
  assert.equal(noche.resultado_final, "BLOQUEAR");
  assert.ok(motivos(noche).includes("horario_bloqueado"));

  const riesgoAlto = reevaluar(aprAprobada, {
    riesgo_contexto: { ...CONTEXTO_NEUTRO, comercios_conocidos: [], score_base: 40 },
  });
  assert.equal(riesgoAlto.resultado_riesgo, "BLOQUEAR");
  assert.equal(riesgoAlto.resultado_final, "BLOQUEAR");
});

test("Fallo en cerrado ante entradas inválidas: montos, saldo, reglas desconocidas, períodos ausentes o vencidos y moneda de la regla", () => {
  const conMonto = (unidades: unknown) =>
    evaluar({ propuesta: { ...propLibro, monto: { ...propLibro.monto, unidades_menores: unidades as number } } });
  for (const unidades of [Number.NaN, undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    esBloqueoEnCerrado(conMonto(unidades));
  }

  const { disponible: _sinDisponible, ...saldoSinDisponible } = saldoAntes;
  esBloqueoEnCerrado(evaluar({ saldo: saldoSinDisponible as Saldo }));
  esBloqueoEnCerrado(evaluar({ saldo: { ...saldoAntes, disponible: -5 } }));

  esBloqueoEnCerrado(
    evaluar({
      politica: conReglas([{ regla_id: "regla_rara", tipo: "regla_inventada", activa: true } as unknown as ReglaPolitica]),
    })
  );

  // Límite semanal activo sin período en el saldo, o con un período ya vencido
  esBloqueoEnCerrado(evaluar({ saldo: { ...saldoAntes, periodos: saldoAntes.periodos.filter((p) => p.tipo !== "semana") } }));
  esBloqueoEnCerrado(evaluar({ evaluado_en: "2026-12-02T15:00:00.000Z" }));

  // Regla con otra moneda o exponente
  esBloqueoEnCerrado(
    evaluar({
      politica: {
        ...politicaSanti,
        reglas: politicaSanti.reglas.map((r) =>
          r.tipo === "limite_transaccion" ? { ...r, max: { ...r.max, exponente: 0 } } : r
        ),
      },
    })
  );

  esBloqueoEnCerrado(evaluar({ edad_menor: 3 }));
  // Sin reloj oculto: con evaluado_en ilegible, la decisión en cerrado usa una fecha fija
  const sinFecha = evaluar({ evaluado_en: "no-es-fecha" });
  esBloqueoEnCerrado(sinFecha);
  assert.equal(sinFecha.evaluado_en, "1970-01-01T00:00:00.000Z");
});

test("Detector: cada una de las 9 señales se activa con su caso y no se activa en su borde", () => {
  // micropagos_repetidos: 5 cargos (4 previos + el actual) en 3 minutos; 4 no alcanzan; el borde de la ventana cuenta
  const cargos = (n: number, separacionMs: number) =>
    Array.from({ length: n }, (_, i) =>
      intento({
        propuesta_id: `prop_cargo_${i}`,
        ts: new Date(Date.parse(EVALUADO_TARDE) - separacionMs * (i + 1)).toISOString(),
        monto_unidades_menores: 1000 + i,
      })
    );
  assert.ok(codigosSenales({ historial_reciente: cargos(4, 30_000) }).includes("micropagos_repetidos"));
  assert.ok(!codigosSenales({ historial_reciente: cargos(3, 30_000) }).includes("micropagos_repetidos"));
  assert.ok(codigosSenales({ historial_reciente: cargos(4, 45_000) }).includes("micropagos_repetidos"));
  assert.ok(!codigosSenales({ historial_reciente: cargos(4, 45_001) }).includes("micropagos_repetidos"));
  assert.ok(
    codigosSenales({
      historial_reciente: cargos(2, 30_000),
      micropagos_config: { ventana_ms: 120_000, cantidad_minima: 3, peso: 45 },
    }).includes("micropagos_repetidos")
  );

  // comercio_nuevo, con nombres normalizados (tildes, espacios y mayúsculas)
  assert.ok(codigosSenales({ comercios_conocidos: [] }).includes("comercio_nuevo"));
  assert.ok(
    !codigosSenales({
      comercios_conocidos: ["  LIBRERÍA   demo "],
      propuesta: { ...propLibro, comercio: { nombre: "Libreria Demo" } },
    }).includes("comercio_nuevo")
  );

  // cargo_recurrente_no_aprobado
  const suscripcion: Propuesta = { ...propLibro, tipo: "suscripcion", recurrente: true };
  assert.ok(codigosSenales({ propuesta: suscripcion }).includes("cargo_recurrente_no_aprobado"));
  assert.ok(
    !codigosSenales({ propuesta: suscripcion, suscripciones_aprobadas: ["mch_libreria_demo"] }).includes(
      "cargo_recurrente_no_aprobado"
    )
  );

  // monto_atipico: tres veces el promedio
  assert.ok(codigosSenales({ promedio_monto_unidades_menores: 400000 }).includes("monto_atipico"));
  assert.ok(!codigosSenales({ promedio_monto_unidades_menores: 400001 }).includes("monto_atipico"));

  // transferencia_a_desconocido
  const p2p = (contacto: string): Propuesta => {
    const { comercio: _sinComercio, ...base } = propLibro;
    return { ...base, tipo: "transferencia_p2p", categoria: "otros", contraparte: { contacto_id: contacto, nombre: "X" } } as Propuesta;
  };
  assert.ok(codigosSenales({ propuesta: p2p("contacto_extrano") }).includes("transferencia_a_desconocido"));
  assert.ok(!codigosSenales({ propuesta: p2p("contacto_abuela") }).includes("transferencia_a_desconocido"));

  // intentos_repetidos_de_bloqueo y patron_estafa
  const bloqueados = [
    intento({ propuesta_id: "prop_b1", ts: "2026-11-27T18:25:00.000Z", resultado_decision: "BLOQUEAR", categoria: "apuestas", monto_unidades_menores: 1200000 }),
    intento({ propuesta_id: "prop_b2", ts: "2026-11-27T18:26:00.000Z", resultado_decision: "BLOQUEAR", monto_unidades_menores: 9 }),
  ];
  const senalesBloqueo = codigosSenales({ historial_reciente: bloqueados });
  assert.ok(senalesBloqueo.includes("intentos_repetidos_de_bloqueo"));
  assert.ok(senalesBloqueo.includes("patron_estafa"));
  assert.ok(!codigosSenales({ historial_reciente: bloqueados.slice(1) }).includes("intentos_repetidos_de_bloqueo"));

  // horario_o_dispositivo_nuevo: 04:59 local sí, 05:00 no, o dispositivo nuevo
  assert.ok(codigosSenales({ evaluado_en: "2026-11-27T07:59:00.000Z" }).includes("horario_o_dispositivo_nuevo"));
  assert.ok(!codigosSenales({ evaluado_en: "2026-11-27T08:00:00.000Z" }).includes("horario_o_dispositivo_nuevo"));
  assert.ok(codigosSenales({ dispositivo_nuevo: true }).includes("horario_o_dispositivo_nuevo"));

  // posible_duplicado: mismo monto y comercio en 60 s (§5); a 61 s ya no
  const previo = (ms: number) => [intento({ ts: new Date(Date.parse(EVALUADO_TARDE) - ms).toISOString() })];
  assert.ok(codigosSenales({ historial_reciente: previo(60_000) }).includes("posible_duplicado"));
  assert.ok(!codigosSenales({ historial_reciente: previo(61_000) }).includes("posible_duplicado"));
});

test("Detector: la propia propuesta no cuenta como historial, el score base suma sin tapar señales y los datos inválidos degradan a riesgo medio", () => {
  // Caso del revisor: el intento previo de la misma propuesta 80 s antes no dispara duplicado ni micropagos
  const propio = intento({
    propuesta_id: propPase.propuesta_id,
    ts: "2026-11-27T19:08:40.000Z",
    monto_unidades_menores: propPase.monto.unidades_menores,
    categoria: propPase.categoria,
    comercio_id: "mch_juego_demo",
    comercio_nombre: "Juego Demo",
  });
  const conPropio = riesgo({ propuesta: propPase, evaluado_en: "2026-11-27T19:10:00.280Z", historial_reciente: [propio] });
  assert.deepEqual(conPropio.riesgo.senales, []);
  assert.equal(conPropio.resultado_riesgo, "PERMITIR");

  // score_base 0 con dos señales activas (30 + 40) queda en riesgo alto: la base no reemplaza la suma
  const dosSenales = riesgo({
    comercios_conocidos: [],
    score_base: 0,
    historial_reciente: [intento({ comercio_id: "mch_libreria_demo", ts: "2026-11-27T18:29:50.000Z" })],
  });
  assert.equal(dosSenales.riesgo.score, 70);
  assert.equal(dosSenales.riesgo.nivel, "alto");

  const degradados: Array<[string, Parameters<typeof riesgo>[0]]> = [
    ["sin historial", { historial_reciente: undefined }],
    ["sin comercios conocidos", { comercios_conocidos: undefined }],
    ["sin contactos conocidos", { contactos_conocidos: undefined }],
    ["ventana NaN", { micropagos_config: { ventana_ms: Number.NaN } }],
    ["ts ilegible", { historial_reciente: [intento({ ts: "ayer" })] }],
    ["score_base fuera de rango", { score_base: 101 }],
    ["score_base NaN", { score_base: Number.NaN }],
  ];
  for (const [caso, ctx] of degradados) {
    const salida = riesgo(ctx);
    assert.equal(salida.degrado_por_error, true, caso);
    assert.equal(salida.resultado_riesgo, "PEDIR_APROBACION", caso);
  }

  // Sin contexto de riesgo, el motor nunca permite: degrada a PEDIR_APROBACION
  const sinContexto = evaluar({ riesgo_contexto: undefined });
  assert.equal(sinContexto.resultado_final, "PEDIR_APROBACION");
});

test("Clasificación de riesgo en los bordes 39/40 y 69/70, tope 100 y score inválido", () => {
  assert.equal(classifyRiskScore(39, []).riesgo.nivel, "bajo");
  assert.equal(classifyRiskScore(40, []).riesgo.nivel, "medio");
  assert.equal(classifyRiskScore(69, []).riesgo.nivel, "medio");
  const alto = classifyRiskScore(70, []);
  assert.equal(alto.riesgo.nivel, "alto");
  assert.deepEqual(alto.acciones, ["congelar_billetera", "alertar_ambos", "revision_padres"]);
  assert.equal(classifyRiskScore(130, []).riesgo.score, 100);
  for (const invalido of [Number.NaN, 1.5, -1]) {
    assert.throws(() => classifyRiskScore(invalido, []));
  }
});

test("Reglas: umbral exacto, OQ-3 (no cuentan ahorro ni mesada), horario 21:59/22:00/06:59/07:00 y franja de día completo", () => {
  const conMonto = (unidades: number, extra: Partial<Propuesta> = {}): Propuesta => ({
    ...propLibro,
    ...extra,
    monto: { ...propLibro.monto, unidades_menores: unidades },
  });

  assert.equal(evaluar({ propuesta: conMonto(3000000) }).resultado_final, "PERMITIR");
  const encima = evaluar({ propuesta: conMonto(3000001) });
  assert.equal(encima.resultado_final, "PEDIR_APROBACION");
  assert.ok(motivos(encima).includes("umbral_aprobacion_superado"));

  // Límite semanal de $100.000 con $12.000 gastados: una compra de $88.000,01 lo supera
  const saldoAmplio: Saldo = { ...saldoAntes, total: 50000000, disponible: 50000000 - saldoAntes.reservado - saldoAntes.ahorrado_en_metas };
  assert.ok(motivos(evaluar({ propuesta: conMonto(8800001), saldo: saldoAmplio })).includes("limite_periodo_excedido"));
  assert.ok(!motivos(evaluar({ propuesta: conMonto(8800000), saldo: saldoAmplio })).includes("limite_periodo_excedido"));
  for (const tipo of ["ahorro_meta", "mesada"] as const) {
    const decision = evaluar({ propuesta: conMonto(9000000, { tipo }), saldo: saldoAmplio });
    assert.ok(!motivos(decision).includes("limite_periodo_excedido"), tipo);
  }

  // Franja 22:00-07:00 en Buenos Aires (UTC-3)
  const horario = (iso: string) => motivos(evaluar({ evaluado_en: iso })).includes("horario_bloqueado");
  assert.equal(horario("2026-11-28T00:59:00.000Z"), false); // 21:59
  assert.equal(horario("2026-11-28T01:00:00.000Z"), true); // 22:00
  assert.equal(horario("2026-11-27T09:59:00.000Z"), true); // 06:59
  assert.equal(horario("2026-11-27T10:00:00.000Z"), false); // 07:00

  // desde == hasta bloquea el día completo (documentado en timezone.ts)
  const diaCompleto = conReglas([
    { regla_id: "regla_dia_completo", tipo: "horario_bloqueado", activa: true, desde: "10:00", hasta: "10:00", accion: "bloquear" },
  ]);
  assert.ok(motivos(evaluar({ politica: diaCompleto })).includes("horario_bloqueado"));
});

test("Categorías y comercios: divisas solo para menores de 16 (edad desconocida = menor) y comercio bloqueado normalizado", () => {
  const divisas: Propuesta = { ...propLibro, categoria: "divisas" };
  assert.ok(!motivos(evaluar({ propuesta: divisas, edad_menor: 16 })).includes("categoria_prohibida"));
  assert.ok(!motivos(evaluar({ propuesta: divisas, edad_menor: 16 })).includes("divisas_cripto_menor_16"));
  assert.ok(motivos(evaluar({ propuesta: divisas, edad_menor: 15 })).includes("divisas_cripto_menor_16"));
  assert.ok(
    motivos(evaluar({ propuesta: divisas, politica: { ...politicaSanti, plantilla_edad: "14_17" } })).includes(
      "divisas_cripto_menor_16"
    )
  );

  const casino = conReglas([
    { regla_id: "regla_casino", tipo: "comercios_bloqueados", activa: true, valores: ["Casino Oscuro"], accion: "bloquear" },
  ]);
  for (const nombre of ["Casino Oscuro ", "Casino  Oscuro", "CASINO OSCÚRO"]) {
    const decision = evaluar({ politica: casino, propuesta: { ...propLibro, comercio: { nombre } } });
    assert.ok(motivos(decision).includes("comercio_bloqueado"), nombre);
  }
});

test("D16 y D17: la sugerencia de Pombo nunca cambia la decisión y la revisión de cobro solo agrega revision_padres", () => {
  const cobroBajo = { ...CONTEXTO_NEUTRO, comercios_conocidos: ["mch_tienda_nueva_demo"] };
  const base = evaluar({ propuesta: propCobro, riesgo_contexto: cobroBajo });

  const sospechoso = evaluar({ propuesta: propCobro, riesgo_contexto: cobroBajo, revision_cobro_pombo: { es_sospechoso: true } });
  assert.equal(sospechoso.resultado_final, base.resultado_final);
  assert.equal(sospechoso.resultado_motor, base.resultado_motor);
  assert.ok(sospechoso.acciones.includes("revision_padres"));

  const noSospechoso = evaluar({ propuesta: propCobro, riesgo_contexto: cobroBajo, revision_cobro_pombo: { es_sospechoso: false } });
  assert.deepEqual(noSospechoso, base);

  // Fuera de un cobro, la revisión de Pombo no agrega nada
  const compra = evaluar({ revision_cobro_pombo: { es_sospechoso: true } });
  assert.ok(!compra.acciones.includes("revision_padres"));

  for (const sugerida of ["PERMITIR", "BLOQUEAR", "PEDIR_APROBACION"] as const) {
    assert.deepEqual(evaluar({ propuesta: propPase, decision_sugerida_pombo: sugerida }), evaluar({ propuesta: propPase }));
  }
});

test("Motor evalúa todas las reglas sin cortocircuitar y acumula motivos; contactos P2P fuera de la agenda se bloquean", () => {
  const todas = evaluar({
    propuesta: { ...propPase, categoria: "apuestas" },
    saldo: { ...saldoAntes, estado_billetera: "congelada" },
    evaluado_en: "2026-11-28T01:30:00.000Z",
  });
  const codigos = motivos(todas);
  for (const esperado of ["billetera_congelada", "categoria_prohibida", "umbral_aprobacion_superado", "horario_bloqueado"]) {
    assert.ok(codigos.includes(esperado), esperado);
  }
  assert.equal(todas.resultado_final, "BLOQUEAR");

  const agenda = conReglas([
    { regla_id: "regla_agenda", tipo: "contactos_p2p_aprobados", activa: true, valores: ["contacto_abuela"], accion: "bloquear" },
  ]);
  const { comercio: _sinComercio, ...sinComercio } = propLibro;
  const p2p = (contacto: string) =>
    ({ ...sinComercio, tipo: "transferencia_p2p", categoria: "otros", contraparte: { contacto_id: contacto, nombre: "X" } }) as Propuesta;
  assert.ok(motivos(evaluar({ politica: agenda, propuesta: p2p("contacto_extrano") })).includes("p2p_contacto_no_aprobado"));
  assert.ok(!motivos(evaluar({ politica: agenda, propuesta: p2p("contacto_abuela") })).includes("p2p_contacto_no_aprobado"));
});

test("Horarios bloqueados con cruce de medianoche (hasta < desde) en la zona IANA de la familia", () => {
  const local = getLocalTimeInZone("2026-11-28T02:30:00.000Z", "America/Argentina/Buenos_Aires");
  assert.equal(local.hhmm, "23:30");
  assert.equal(isTimeWithinBlockedWindow(local.minutesOfDay, "22:00", "07:00"), true);
  assert.equal(isTimeWithinBlockedWindow(7 * 60, "22:00", "07:00"), false);
  assert.equal(isTimeWithinBlockedWindow(12 * 60, "10:00", "10:00"), true);
});
