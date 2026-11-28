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
  Saldo,
} from "../src/contracts/types.ts";
import { evaluateProposalDecision } from "../src/rules/engine.ts";
import { evaluateRiskSignals } from "../src/rules/risk-detector.ts";
import { getLocalTimeInZone, isTimeWithinBlockedWindow } from "../src/rules/timezone.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "contracts", "v1", "examples");

function loadExample<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), "utf8")) as T;
}

test("BK-10 reproduce exactamente los 5 vectores de decision-*.json en contracts/v1/examples/", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const saldoCambio = loadExample<Saldo>("saldo-tras-cambio-externo.json");

  const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");
  const propPase = loadExample<Propuesta>("propuesta-compra-con-aprobacion.json");
  const propCobro = loadExample<Propuesta>("propuesta-cobro-sospechoso.json");
  const aprAprobada = loadExample<Aprobacion>("aprobacion-aprobada.json");

  const expectedPermitir = loadExample<Decision>("decision-permitir.json");
  const expectedPedir = loadExample<Decision>("decision-pedir-aprobacion.json");
  const expectedRiesgoAlto = loadExample<Decision>("decision-bloqueo-riesgo-alto.json");
  const expectedReevalOk = loadExample<Decision>("decision-reevaluacion-ok.json");
  const expectedReevalSaldoCambio = loadExample<Decision>("decision-reevaluacion-saldo-cambio.json");

  // 1. decision-permitir.json
  const decPermitir = evaluateProposalDecision({
    decision_id: expectedPermitir.decision_id,
    propuesta: propLibro,
    politica: politicaSanti,
    saldo: { ...saldoAntes, version: 6 },
    momento: "evaluacion_inicial",
    evaluado_en: expectedPermitir.evaluado_en,
    riesgo_contexto: { score_base: 8 },
    contracts,
  });
  assert.deepEqual(decPermitir, expectedPermitir);

  // 2. decision-pedir-aprobacion.json
  const decPedir = evaluateProposalDecision({
    decision_id: expectedPedir.decision_id,
    propuesta: propPase,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: expectedPedir.evaluado_en,
    riesgo_contexto: { score_base: 12 },
    contracts,
  });
  assert.deepEqual(decPedir, expectedPedir);

  // 3. decision-bloqueo-riesgo-alto.json (5 micropagos de $2.000 en 3 minutos en comercio nuevo; el 5to evento prop_cobro_juego_05 dispara el escalamiento)
  const historialPrevio4Cargos = [
    {
      propuesta_id: "prop_cobro_juego_01",
      ts: "2026-11-27T20:00:30.000Z",
      monto_unidades_menores: 200000,
      moneda: "ARS",
      categoria: "juegos",
      comercio_id: "mch_tienda_nueva_demo",
      comercio_nombre: "Tienda Nueva Demo",
    },
    {
      propuesta_id: "prop_cobro_juego_02",
      ts: "2026-11-27T20:01:10.000Z",
      monto_unidades_menores: 200000,
      moneda: "ARS",
      categoria: "juegos",
      comercio_id: "mch_tienda_nueva_demo",
      comercio_nombre: "Tienda Nueva Demo",
    },
    {
      propuesta_id: "prop_cobro_juego_03",
      ts: "2026-11-27T20:01:55.000Z",
      monto_unidades_menores: 200000,
      moneda: "ARS",
      categoria: "juegos",
      comercio_id: "mch_tienda_nueva_demo",
      comercio_nombre: "Tienda Nueva Demo",
    },
    {
      propuesta_id: "prop_cobro_juego_04",
      ts: "2026-11-27T20:02:40.000Z",
      monto_unidades_menores: 200000,
      moneda: "ARS",
      categoria: "juegos",
      comercio_id: "mch_tienda_nueva_demo",
      comercio_nombre: "Tienda Nueva Demo",
    },
  ];

  const riskDetail = evaluateRiskSignals({
    propuesta: propCobro,
    politica: politicaSanti,
    evaluado_en: expectedRiesgoAlto.evaluado_en,
    comercios_conocidos: ["mch_libreria_demo", "mch_juego_demo"],
    suscripciones_aprobadas: [],
    historial_reciente: historialPrevio4Cargos,
  });
  assert.equal(riskDetail.evento_escalamiento_id, "prop_cobro_juego_05");

  const decRiesgoAlto = evaluateProposalDecision({
    decision_id: expectedRiesgoAlto.decision_id,
    propuesta: propCobro,
    politica: politicaSanti,
    saldo: { ...saldoAntes, version: 12 },
    momento: "evaluacion_inicial",
    evaluado_en: expectedRiesgoAlto.evaluado_en,
    riesgo_contexto: {
      comercios_conocidos: ["mch_libreria_demo", "mch_juego_demo"],
      suscripciones_aprobadas: [],
      historial_reciente: historialPrevio4Cargos,
    },
    contracts,
  });
  assert.deepEqual(decRiesgoAlto, expectedRiesgoAlto);

  // 4. decision-reevaluacion-ok.json
  const decReevalOk = evaluateProposalDecision({
    decision_id: expectedReevalOk.decision_id,
    propuesta: propPase,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "reevaluacion_post_aprobacion",
    aprobacion: aprAprobada,
    evaluado_en: expectedReevalOk.evaluado_en,
    riesgo_contexto: { score_base: 12 },
    contracts,
  });
  assert.deepEqual(decReevalOk, expectedReevalOk);

  // 5. decision-reevaluacion-saldo-cambio.json
  const decReevalBlock = evaluateProposalDecision({
    decision_id: expectedReevalSaldoCambio.decision_id,
    propuesta: propPase,
    politica: politicaSanti,
    saldo: saldoCambio,
    momento: "reevaluacion_post_aprobacion",
    aprobacion: aprAprobada,
    evaluado_en: expectedReevalSaldoCambio.evaluado_en,
    riesgo_contexto: { score_base: 12 },
    contracts,
  });
  assert.deepEqual(decReevalBlock, expectedReevalSaldoCambio);
});

test("Valores límite de umbral: compra exactamente en el umbral ($30.000) es PERMITIR y justo por encima ($30.000,01) es PEDIR_APROBACION", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");

  const enUmbral = evaluateProposalDecision({
    decision_id: "dec_umbral_exacto",
    propuesta: {
      ...propLibro,
      monto: { unidades_menores: 3000000, exponente: 2, moneda: "ARS" },
    },
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    contracts,
  });
  assert.equal(enUmbral.resultado_final, "PERMITIR");
  assert.equal(enUmbral.motivos[0]?.codigo, "cumple_reglas");

  const sobreUmbral = evaluateProposalDecision({
    decision_id: "dec_sobre_umbral",
    propuesta: {
      ...propLibro,
      monto: { unidades_menores: 3000001, exponente: 2, moneda: "ARS" },
    },
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    contracts,
  });
  assert.equal(sobreUmbral.resultado_final, "PEDIR_APROBACION");
  assert.equal(sobreUmbral.motivos[0]?.codigo, "umbral_aprobacion_superado");
});

test("OQ-3: límites por período suman gastado + reservado, pero NO cuentan ahorros a meta ni mesadas", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");

  // Si gastado (60.000) + reservado (35.000) = 95.000 de 100.000 semanales, una compra de 10.000 se bloquea por limite_periodo_excedido
  const saldoCasiAgotado: Saldo = {
    ...saldoAntes,
    disponible: 5000000,
    total: 14500000,
    reservado: 3500000,
    periodos: saldoAntes.periodos.map((p) =>
      p.tipo === "semana" ? { ...p, gastado: 6000000, reservado: 3500000, limite: 10000000 } : p
    ),
  };

  const compraBloqueadaPorSemana = evaluateProposalDecision({
    decision_id: "dec_semana_agotada",
    propuesta: {
      ...propLibro,
      monto: { unidades_menores: 1000000, exponente: 2, moneda: "ARS" },
    },
    politica: politicaSanti,
    saldo: saldoCasiAgotado,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    contracts,
  });
  assert.equal(compraBloqueadaPorSemana.resultado_final, "BLOQUEAR");
  assert.ok(
    compraBloqueadaPorSemana.motivos.some((m) => m.codigo === "limite_periodo_excedido")
  );

  // En cambio, separar 20.000 a ahorro_meta o recibir una mesada de 50.000 NO cuenta contra el límite semanal de gasto (OQ-3)
  const ahorroPermitido = evaluateProposalDecision({
    decision_id: "dec_ahorro_no_cuenta_limite",
    propuesta: {
      schema_version: "1.1.0",
      propuesta_id: "prop_ahorro_bici_01",
      idempotency_key: "idem_ahorro_bici_0001",
      familia_id: "fam_demo_01",
      billetera_id: "kid_santi",
      origen: "planificador",
      tipo: "ahorro_meta",
      solicitada_por: { tipo: "sistema", id: "planificador" },
      monto: { unidades_menores: 2000000, exponente: 2, moneda: "ARS" },
      categoria: "otros",
      recurrente: false,
      creada_en: "2026-11-27T18:30:00.000Z",
    },
    politica: politicaSanti,
    saldo: saldoCasiAgotado,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    contracts,
  });
  assert.equal(ahorroPermitido.resultado_final, "PERMITIR");
});

test("D16 y D17: decision_sugerida_pombo nunca cambia el resultado del motor y revision_cobro_pombo solo agrega revision_padres", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propCobro = loadExample<Propuesta>("propuesta-cobro-sospechoso.json");

  // Un cobro aislado sin ráfaga (motor PERMITIR, riesgo bajo PERMITIR), pero Pombo marca alerta_riesgo.es_sospechoso=true
  // y además Pombo sugiere BLOQUEAR -> resultado_final sigue siendo PERMITIR (D17) y acciones agrega revision_padres (D16).
  const dec = evaluateProposalDecision({
    decision_id: "dec_d16_d17_cobro",
    propuesta: propCobro,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    decision_sugerida_pombo: "BLOQUEAR",
    revision_cobro_pombo: { es_sospechoso: true },
    contracts,
  });

  assert.equal(dec.resultado_motor, "PERMITIR");
  assert.equal(dec.resultado_riesgo, "PERMITIR");
  assert.equal(dec.resultado_final, "PERMITIR");
  assert.deepEqual(dec.acciones, ["revision_padres"]);
});

test("Motor evalúa todas las reglas sin cortocircuitar y acumula múltiples motivos de bloqueo y aprobación", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaBase = loadExample<Politica>("politica-santi.json");
  const saldoBase = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propBase = loadExample<Propuesta>("propuesta-compra-con-aprobacion.json");

  const politicaExtendida: Politica = {
    ...politicaBase,
    plantilla_edad: "6_9",
    reglas: [
      ...politicaBase.reglas,
      {
        regla_id: "regla_comercio_malo",
        tipo: "comercios_bloqueados",
        activa: true,
        valores: ["mch_casino_oscuro"],
        accion: "bloquear",
      },
      {
        regla_id: "regla_cat_libros",
        tipo: "categorias_permitidas",
        activa: true,
        valores: ["libros"],
        accion: "pedir_aprobacion",
      },
    ],
  };

  const decision = evaluateProposalDecision({
    decision_id: "dec_multi_motivos_01",
    propuesta: {
      ...propBase,
      tipo: "suscripcion",
      recurrente: true,
      categoria: "cripto",
      monto: { unidades_menores: 15000000, exponente: 2, moneda: "ARS" },
      comercio: { id: "mch_casino_oscuro", nombre: "Casino Oscuro" },
    },
    politica: politicaExtendida,
    saldo: {
      ...saldoBase,
      estado_billetera: "congelada",
      disponible: 1000000,
    },
    momento: "evaluacion_inicial",
    edad_menor: 9,
    evaluado_en: "2026-11-28T02:30:00.000Z",
    contracts,
  });

  assert.equal(decision.resultado_final, "BLOQUEAR");
  const codigos = new Set(decision.motivos.map((m) => m.codigo));
  assert.ok(codigos.has("billetera_congelada"));
  assert.ok(codigos.has("saldo_insuficiente"));
  assert.ok(codigos.has("categoria_prohibida"));
  assert.ok(codigos.has("divisas_cripto_menor_16"));
  assert.ok(codigos.has("umbral_aprobacion_superado"));
  assert.ok(codigos.has("limite_periodo_excedido"));
  assert.ok(codigos.has("horario_bloqueado"));
  assert.ok(codigos.has("comercio_bloqueado"));
  assert.ok(codigos.has("categoria_no_permitida"));
  assert.ok(codigos.has("suscripcion_nueva"));
  assert.ok(codigos.has("aprobacion_obligatoria_por_edad"));
});

test("Horarios bloqueados soportan rangos nocturnos que cruzan medianoche (hasta < desde) en la zona IANA de la familia", () => {
  const noche = getLocalTimeInZone("2026-11-28T02:15:00.000Z", "America/Argentina/Buenos_Aires");
  assert.equal(noche.hhmm, "23:15");
  assert.equal(isTimeWithinBlockedWindow(noche.minutesOfDay, "22:00", "07:00"), true);

  const madrugada = getLocalTimeInZone("2026-11-28T09:30:00.000Z", "America/Argentina/Buenos_Aires");
  assert.equal(madrugada.hhmm, "06:30");
  assert.equal(isTimeWithinBlockedWindow(madrugada.minutesOfDay, "22:00", "07:00"), true);

  const mediodia = getLocalTimeInZone("2026-11-28T15:00:00.000Z", "America/Argentina/Buenos_Aires");
  assert.equal(mediodia.hhmm, "12:00");
  assert.equal(isTimeWithinBlockedWindow(mediodia.minutesOfDay, "22:00", "07:00"), false);
});

test("Regla contactos_p2p_aprobados bloquea transferencias P2P a destinatarios fuera de la agenda aprobada", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaBase = loadExample<Politica>("politica-santi.json");
  const saldoBase = loadExample<Saldo>("saldo-antes-del-pase.json");

  const politicaP2P: Politica = {
    ...politicaBase,
    reglas: [
      ...politicaBase.reglas,
      {
        regla_id: "regla_agenda_p2p",
        tipo: "contactos_p2p_aprobados",
        activa: true,
        valores: ["contacto_abuela"],
        accion: "bloquear",
      },
    ],
  };

  const propDesconocido: Propuesta = {
    schema_version: "1.1.0",
    propuesta_id: "prop_p2p_desconocido_01",
    idempotency_key: "idem_p2p_desconocido_0001",
    familia_id: "fam_demo_01",
    billetera_id: "kid_santi",
    origen: "nino",
    tipo: "transferencia_p2p",
    solicitada_por: { tipo: "hijo", id: "kid_santi" },
    monto: { unidades_menores: 500000, exponente: 2, moneda: "ARS" },
    categoria: "otros",
    recurrente: false,
    contraparte: { contacto_id: "contacto_extrano_99", nombre: "Extraño" },
    creada_en: "2026-11-27T18:00:00.000Z",
  };

  const dec = evaluateProposalDecision({
    decision_id: "dec_p2p_block_01",
    propuesta: propDesconocido,
    politica: politicaP2P,
    saldo: saldoBase,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:00:01.000Z",
    contracts,
  });

  assert.equal(dec.resultado_final, "BLOQUEAR");
  assert.ok(dec.motivos.some((m) => m.codigo === "p2p_contacto_no_aprobado"));
});

test("Riesgo medio (40..69) eleva una compra permitida por reglas a PEDIR_APROBACION y micropagos_config permite parametrizar ventana y cantidad", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");

  const dec = evaluateProposalDecision({
    decision_id: "dec_riesgo_medio_01",
    propuesta: propLibro,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    riesgo_contexto: {
      comercios_conocidos: ["mch_otro_comercio"],
      promedio_monto_unidades_menores: 300000,
    },
    contracts,
  });

  assert.equal(dec.resultado_motor, "PERMITIR");
  assert.equal(dec.resultado_riesgo, "PEDIR_APROBACION");
  assert.equal(dec.resultado_final, "PEDIR_APROBACION");
  assert.equal(dec.riesgo.score, 55);
  assert.equal(dec.riesgo.nivel, "medio");

  // Con micropagos_config personalizado (cantidad_minima: 3 en ventana de 60s y peso: 75) el 3er cargo dispara riesgo alto
  const customRisk = evaluateRiskSignals({
    propuesta: propLibro,
    politica: politicaSanti,
    evaluado_en: "2026-11-27T18:30:50.000Z",
    micropagos_config: { ventana_ms: 60_000, cantidad_minima: 3, peso: 75 },
    historial_reciente: [
      {
        propuesta_id: "p1",
        ts: "2026-11-27T18:30:10.000Z",
        monto_unidades_menores: 100000,
        moneda: "ARS",
        categoria: "libros",
      },
      {
        propuesta_id: "p2",
        ts: "2026-11-27T18:30:30.000Z",
        monto_unidades_menores: 100000,
        moneda: "ARS",
        categoria: "libros",
      },
    ],
  });
  assert.equal(customRisk.riesgo.nivel, "alto");
  assert.equal(customRisk.evento_escalamiento_id, propLibro.propuesta_id);
});

test("Fail-closed: fallo en detector de riesgo degrada a PEDIR_APROBACION y fallo en motor de reglas degrada a BLOQUEAR (error_interno)", () => {
  const contracts = new ContractRegistry(REPO_ROOT);
  const politicaSanti = loadExample<Politica>("politica-santi.json");
  const saldoAntes = loadExample<Saldo>("saldo-antes-del-pase.json");
  const propLibro = loadExample<Propuesta>("propuesta-compra-permitida.json");

  const decRiesgoFallo = evaluateProposalDecision({
    decision_id: "dec_fail_risk_01",
    propuesta: propLibro,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    riesgo_contexto: {
      simular_fallo_interno: true,
    },
    contracts,
  });
  assert.equal(decRiesgoFallo.resultado_riesgo, "PEDIR_APROBACION");
  assert.equal(decRiesgoFallo.resultado_final, "PEDIR_APROBACION");
  assert.ok(decRiesgoFallo.motivos.some((m) => m.codigo === "riesgo_medio"));

  const decMotorFallo = evaluateProposalDecision({
    decision_id: "dec_fail_engine_01",
    propuesta: propLibro,
    politica: politicaSanti,
    saldo: saldoAntes,
    momento: "evaluacion_inicial",
    evaluado_en: "2026-11-27T18:30:00.310Z",
    simular_fallo_motor: true,
    contracts,
  });
  assert.equal(decMotorFallo.resultado_motor, "BLOQUEAR");
  assert.equal(decMotorFallo.resultado_final, "BLOQUEAR");
  assert.equal(decMotorFallo.motivos[0]?.codigo, "error_interno");
});
