#!/usr/bin/env node
// Verificador determinista de las plantillas de Pombo v1 (salida única PomboOutput). No llama a ningún modelo ni usa credenciales.
//
// Uso:
//   AJV_DIR=<carpeta con node_modules que tenga ajv y ajv-formats> \
//   node verificar.mjs [--contratos <carpeta contracts/v1 de BK-6>] [--actualizar-manifest]
//   Sin --contratos usa contracts/v1 en la raíz del repositorio.
//
// Qué comprueba:
//   1. Manifest: cada archivo listado existe y su sha256 coincide; no hay archivos sin listar.
//   2. Los esquemas de entrada y el de PomboOutput compilan junto con los contratos de BK-6.
//   3. Cada ejemplo: entrada y salida válidas, coherencia de decision_sugerida, propuesta, datos_faltantes,
//      mensajes y alerta_riesgo, reglas de contenido (cifras, largo, emojis, frases prohibidas, estados) y,
//      para propuestas, la traducción del backend (monto a unidades menores) valida contra propuesta.schema.json.
//   4. Respuestas de respaldo: arman un PomboOutput válido; largo, emojis, marcadores y frases prohibidas.
//
// Sale con código 0 si todo pasa y 1 si algo falla.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const actualizar = args.includes('--actualizar-manifest');
const dirContratos = arg('--contratos') ?? path.resolve(aqui, '../../../contracts/v1');
if (!fs.existsSync(dirContratos)) { console.error(`No se encontraron los contratos de BK-6 en ${dirContratos}. Usa --contratos <carpeta contracts/v1>.`); process.exit(2); }

const ajvDir = process.env.AJV_DIR || aqui;
const req = createRequire(path.join(path.resolve(ajvDir), 'x.js'));
let Ajv2020, addFormats;
try {
  Ajv2020 = req('ajv/dist/2020').default || req('ajv/dist/2020');
  addFormats = req('ajv-formats').default || req('ajv-formats');
} catch (e) {
  console.error('No se encontró ajv. Instálalo (npm install ajv@8 ajv-formats@3) y apunta AJV_DIR a esa carpeta.');
  process.exit(2);
}

const errores = [];
let pruebas = 0;
const falla = (donde, msg) => errores.push(`${donde}: ${msg}`);
const comprueba = (cond, donde, msg) => { pruebas++; if (!cond) falla(donde, msg); };
const leer = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// == 1. Manifest ==
function listar(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return listar(p, base);
    return [path.relative(base, p).split(path.sep).join('/')];
  });
}
const rutaManifest = path.join(aqui, 'manifest.json');
const archivos = listar(aqui).filter((f) => f !== 'manifest.json' && !f.startsWith('node_modules/') && !f.endsWith('.DS_Store')).sort();
if (actualizar) {
  const m = fs.existsSync(rutaManifest) ? leer(rutaManifest) : { nombre: 'pombo-prompts', version: '1.0.0' };
  m.archivos = Object.fromEntries(archivos.map((f) => [f, sha(path.join(aqui, f))]));
  fs.writeFileSync(rutaManifest, JSON.stringify(m, null, 2) + '\n');
  console.log(`Manifest actualizado (${archivos.length} archivos, versión ${m.version}). Recuerda subir la versión si cambió algún archivo.`);
}
const manifest = leer(rutaManifest);
for (const f of archivos) {
  comprueba(manifest.archivos?.[f] !== undefined, 'manifest', `archivo sin listar: ${f}`);
  if (manifest.archivos?.[f]) comprueba(manifest.archivos[f] === sha(path.join(aqui, f)), 'manifest', `hash distinto en ${f}: sube la versión y ejecuta --actualizar-manifest`);
}
for (const f of Object.keys(manifest.archivos || {})) comprueba(archivos.includes(f), 'manifest', `archivo listado que no existe: ${f}`);
for (const [k, v] of Object.entries(manifest.composicion || {})) {
  const partes = (function recoger(x) { return typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(recoger) : []; })(v.archivos_de_la_plantilla);
  for (const p of partes) comprueba(archivos.includes(p), `manifest.composicion.${k}`, `no existe ${p}`);
}


// == 2. Esquemas ==
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
// Esquemas de BK-6, salvo pombo-output: esta carpeta trae su propia copia con el mismo $id (ver más abajo).
for (const f of fs.readdirSync(dirContratos).filter((x) => x.endsWith('.schema.json') && x !== 'pombo-output.schema.json')) ajv.addSchema(leer(path.join(dirContratos, f)));
// La copia de PomboOutput debe ser idéntica a la de BK-6 cuando esos contratos la traen (BK-6 04-contratos 2.1: la copia se reemplaza cuando cambia).
const salidaBK6 = path.join(dirContratos, 'pombo-output.schema.json');
if (fs.existsSync(salidaBK6)) comprueba(JSON.stringify(leer(salidaBK6)) === JSON.stringify(leer(path.join(aqui, 'esquemas', 'pombo-output.schema.json'))), 'esquemas/pombo-output', 'la copia difiere de contracts/v1/pombo-output.schema.json de BK-6: reemplázala por esa');
const nombresEsquemas = ['interpretacion-entrada', 'explicacion-entrada', 'pombo-output'];
const val = {};
for (const n of nombresEsquemas) {
  try {
    const s = leer(path.join(aqui, 'esquemas', n + '.schema.json'));
    ajv.addSchema(s);
    val[n] = ajv.getSchema(s.$id);
    comprueba(!!val[n], `esquemas/${n}`, 'no compila');
  } catch (e) { falla(`esquemas/${n}`, e.message); }
}
const propuestaBK6 = ajv.getSchema('https://contracts.belo-kids.invalid/v1/propuesta.schema.json');
comprueba(!!propuestaBK6, 'contratos', 'no se encontró propuesta.schema.json en la carpeta de contratos');
const valida = (n, dato, donde) => {
  const ok = val[n]?.(dato);
  comprueba(ok, donde, ok ? '' : `no cumple ${n}: ${ajv.errorsText(val[n].errors, { separator: '; ' })}`);
  return !!ok;
};

// == Reglas de contenido ==
// == Reglas de contenido ==
const LIMITE_PALABRAS = { cachorro: 24, junior: 45, urbano: 70 };
const EMOJIS = {
  cachorro: new Set(['🐜', '🪙', '🚲', '🎉', '🛑', '🌙']),
  junior: new Set(['🐜', '🎮', '💡', '⏳', '🚲', '🛑', '🛡']),
  urbano: new Set(['💡', '🛡', '📈', '🔒', '🛑', '🐜']),
};
const MAX_EMOJIS = { cachorro: 2, junior: 2, urbano: 1 };
const PROHIBIDAS = [
  [/[—–]/u, 'raya larga o media raya'], [/--/, 'doble guion'],
  [/gastaste mal|eres imprudente|debes obedecer|no deberías haber/i, 'tono de regaño'],
  [/seguro que (te |tu |lo |ella |él )?(dice|dicen|aprueba|aprueban|da|dan)/i, 'promesa de decisión'],
  [/\bscore\b|puntaje|señales? de riesgo/i, 'mención de puntaje o señales'],
  [/aprovecha|no te lo pierdas|oferta imperdible|compra ya/i, 'presión a comprar'],
  [/\b(congelé|bloqueé|aprobé|rechacé|he congelado|he bloqueado)\b/i, 'Pombo se atribuye una acción del sistema'],
];
const palabras = (t) => t.split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x)).length;
const emojis = (t) => (t.match(/\p{Extended_Pictographic}/gu) || []);
const numeros = (t) => (t.match(/\d[\d.,:]*\d|\d/g) || []);

function reglasMensaje(donde, mensaje, { etapa, destinatario, riesgo = false, estado, tokensPermitidos }) {
  for (const [re, que] of PROHIBIDAS) comprueba(!re.test(mensaje), donde, `contiene ${que}`);
  if (destinatario === 'padre') {
    comprueba(mensaje.length <= 400, donde, `el mensaje al tutor tiene ${mensaje.length} caracteres (máximo 400)`);
    const e = emojis(mensaje);
    comprueba(e.every((x) => x === '⚠'), donde, 'el mensaje al tutor solo admite ⚠️');
    comprueba(e.length === 0 || riesgo, donde, '⚠️ solo se usa en una alerta de riesgo');
    comprueba(!/hormiguita/i.test(mensaje), donde, 'el mensaje al tutor no usa hormiguitas');
  } else {
    const n = palabras(mensaje);
    comprueba(n <= LIMITE_PALABRAS[etapa], donde, `${n} palabras (máximo ${LIMITE_PALABRAS[etapa]} en ${etapa})`);
    const e = emojis(mensaje);
    comprueba(e.length <= MAX_EMOJIS[etapa], donde, `${e.length} emojis (máximo ${MAX_EMOJIS[etapa]} en ${etapa})`);
    comprueba(e.every((x) => EMOJIS[etapa].has(x)), donde, `emoji fuera de la lista de ${etapa}: ${e.join(' ')}`);
    if (etapa === 'cachorro') {
      comprueba(!/\$|%/.test(mensaje), donde, 'cachorro no usa "$" ni porcentajes');
      comprueba(!/\b(umbral|saldo|límite)\b/i.test(mensaje), donde, 'cachorro no usa umbral, saldo ni límite');
    }
    if (etapa === 'urbano') comprueba(!/hormiguita/i.test(mensaje), donde, 'urbano no usa hormiguitas como unidad');
  }
  if (estado && estado !== 'ejecutada') comprueba(!/\b(pagad[oa]|pagaste|completad[oa]|acreditad[oa]|acreditamos)\b/i.test(mensaje), donde, `dice que se pagó o acreditó con estado ${estado}`);
  if (tokensPermitidos) {
    for (const t of numeros(mensaje)) comprueba(tokensPermitidos.has(t), donde, `la cifra "${t}" no está en la entrada`);
  }
}

// Convierte un texto de cifra a unidades menores (exponente 2) para cruzarlo con el monto estructurado.
function aUnidades(texto, exponente) {
  const f = 10 ** exponente;
  let m = texto.match(/^\$\s?([\d.]+)(?:,(\d+))?$/);
  if (m) return Math.round((parseInt(m[1].replace(/\./g, ''), 10) + (m[2] ? parseInt(m[2], 10) / 10 ** m[2].length : 0)) * f);
  m = texto.match(/^(\d+) hormiguitas?$/);
  if (m) return parseInt(m[1], 10) * 1000 * f; // 1 hormiguita = $1.000 (valor asumido en el README)
  return undefined;
}

// Categorías para las que la interpretación sugiere BLOQUEAR (el motor decide igual).
const CATEGORIAS_BLOQUEADAS = ['apuestas', 'cripto', 'adultos', 'prestamos', 'divisas'];
const ORDEN_DATOS = ['monto', 'comercio', 'categoria'];
const EXPONENTE = 2; // ARS en los ejemplos. En producción lo aporta la billetera del backend.
const ALERTA_NULA = { es_sospechoso: false, score: 0, motivo: '' };
const RIESGO_DE_MOTIVO = { riesgo_alto: 0.9, riesgo_medio: 0.6 };

// Revisa mensaje_padre y alerta_riesgo de un PomboOutput (iguales en las dos tareas).
function reglasAvisoYAlerta(d, sa, { estado, tokens }) {
  const a = sa.alerta_riesgo;
  if (a.es_sospechoso) {
    comprueba(typeof sa.mensaje_padre === 'string', d, 'una alerta sospechosa exige mensaje_padre');
    comprueba(a.motivo.length > 0 && !/\bscore\b|puntaje/i.test(a.motivo), d, 'el motivo de la alerta debe ser un hecho y no mencionar el puntaje');
  } else {
    comprueba(a.score === 0 && a.motivo === '', d, 'sin alerta, score debe ser 0 y motivo vacío');
  }
  if (sa.mensaje_padre !== null) {
    reglasMensaje(`${d} mensaje_padre`, sa.mensaje_padre, { destinatario: 'padre', riesgo: a.es_sospechoso, estado, tokensPermitidos: tokens });
    comprueba(a.es_sospechoso === sa.mensaje_padre.startsWith('⚠'), d, 'mensaje_padre empieza con ⚠ si y solo si hay alerta sospechosa');
  }
}

// == 3. Ejemplos ==
const dirEj = (n) => path.join(aqui, 'ejemplos', n);
const cubre = { tipo: new Set(), tema: new Set(), etapa: new Set(), resultado: new Set(), golden: new Set(), padre: new Set() };
const soloJson = (dir) => fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort();

for (const f of soloJson(dirEj('interpretacion'))) {
  const d = `ejemplos/interpretacion/${f}`;
  const ej = leer(path.join(dirEj('interpretacion'), f));
  const okE = valida('interpretacion-entrada', ej.entrada, `${d} entrada`);
  const okS = valida('pombo-output', ej.salida, `${d} salida`);
  if (!okE || !okS) continue;
  const { entrada: en, salida: sa } = ej;
  comprueba(sa.decision_sugerida === ej.decision_sugerida, d, 'decision_sugerida declarada distinta de la de la salida');
  comprueba(en.etapa_pombo === ej.etapa, d, 'etapa declarada distinta de la de la entrada');
  cubre.tema.add(ej.tema); cubre.etapa.add(ej.etapa); if (ej.golden) cubre.golden.add(ej.golden);
  const tokens = new Set(numeros(JSON.stringify(en)));
  comprueba(typeof sa.mensaje_nino === 'string', d, 'mensaje_nino es obligatorio en interpretación');
  if (typeof sa.mensaje_nino === 'string') reglasMensaje(`${d} mensaje_nino`, sa.mensaje_nino, { etapa: en.etapa_pombo, destinatario: 'nino', tokensPermitidos: tokens });
  reglasAvisoYAlerta(d, sa, { tokens });

  const dec = sa.decision_sugerida;
  comprueba(dec !== 'PERMITIR', d, 'la interpretación nunca sugiere PERMITIR: no conoce saldo ni reglas');
  const conPropuesta = ['PEDIR_APROBACION', 'BLOQUEAR'].includes(dec);
  comprueba((sa.propuesta !== null) === conPropuesta, d, `con ${dec} la propuesta ${conPropuesta ? 'es obligatoria' : 'debe ser null'}`);
  comprueba(dec === 'PEDIR_DATOS' ? sa.datos_faltantes.length > 0 : sa.datos_faltantes.length === 0, d, 'datos_faltantes solo va con PEDIR_DATOS, y entonces no puede estar vacío');
  if (dec === 'PEDIR_DATOS') {
    comprueba(sa.datos_faltantes.every((x) => ORDEN_DATOS.includes(x)), d, `datos_faltantes solo admite ${ORDEN_DATOS.join(', ')}`);
    comprueba(JSON.stringify(sa.datos_faltantes) === JSON.stringify(ORDEN_DATOS.filter((x) => sa.datos_faltantes.includes(x))), d, 'datos_faltantes debe seguir el orden monto, comercio, categoria');
  }
  if (dec === 'RECHAZAR_FUERA_DE_ALCANCE' || dec === 'INFORMATIVA' || dec === 'PEDIR_DATOS') comprueba(sa.propuesta === null, d, 'sin propuesta en esta decisión');
  if (conPropuesta) {
    const p = sa.propuesta;
    comprueba(dec === (CATEGORIAS_BLOQUEADAS.includes(p.categoria) ? 'BLOQUEAR' : 'PEDIR_APROBACION'), d, `categoria ${p.categoria} no corresponde a ${dec}`);
    const tipo = p.tipo ?? 'compra';
    const recurrente = p.recurrente ?? (tipo === 'suscripcion');
    cubre.tipo.add(tipo);
    comprueba(tipo !== 'suscripcion' || recurrente === true, d, 'una suscripción es recurrente');
    if (tipo === 'transferencia_p2p') {
      comprueba(p.comercio === null, d, 'una transferencia a una persona va con comercio null');
      const agenda = en.contactos_conocidos || [];
      const c = agenda.find((x) => x.contacto_id === p.contraparte?.contacto_id);
      comprueba(!!c, d, 'la contraparte debe salir de contactos_conocidos');
      if (c && p.contraparte.nombre) comprueba(p.contraparte.nombre === c.nombre, d, 'el nombre de la contraparte debe ser el de la agenda');
    } else comprueba(p.comercio !== null, d, 'sin comercio no hay propuesta: debe ser PEDIR_DATOS');
    const centavos = p.monto * 10 ** EXPONENTE;
    comprueba(Math.abs(centavos - Math.round(centavos)) < 1e-6, d, `monto ${p.monto} tiene más decimales que el exponente ${EXPONENTE}: salida inválida para el backend`);
    if (ej.comprobacion) comprueba(p.monto === ej.comprobacion.importe_en_pesos, d, `monto ${p.monto} no equivale a ${ej.comprobacion.importe_en_pesos} pesos`);
    const quien = p.comercio ?? p.contraparte?.nombre;
    if (quien) {
      const base = quien.toLowerCase().split(' ')[0];
      const contexto = [en.mensaje_nino, ...(en.historial || []).filter((h) => h.rol === 'nino').map((h) => h.texto)].join(' ').toLowerCase();
      comprueba(contexto.includes(base), d, `"${quien}" no aparece en lo que dijo el niño`);
    }
    // Traducción que hace el backend (BK-6 sección 2.1): monto a unidades menores, tipo y recurrente con sus valores por defecto, contraparte, concepto a solicitud_nino.
    // schema_version se toma del propio contrato para no quedar atado a una versión.
    const completo = {
      schema_version: propuestaBK6.schema.properties.schema_version.const, propuesta_id: 'prop_demo_' + ej.etapa, idempotency_key: ('idem_' + en.turno_id + '_demo_0000').slice(0, 64),
      familia_id: 'fam_demo', billetera_id: 'kid_demo', origen: 'nino', solicitada_por: { tipo: 'hijo', id: 'kid_demo' },
      tipo, monto: { unidades_menores: Math.round(centavos), exponente: EXPONENTE, moneda: en.billetera.moneda },
      categoria: p.categoria, recurrente, ...(p.comercio ? { comercio: { nombre: p.comercio } } : {}), ...(p.contraparte ? { contraparte: p.contraparte } : {}), contexto: { solicitud_nino: p.concepto },
      creada_en: '2026-01-15T14:00:00.000Z',
    };
    const okP = propuestaBK6?.(completo);
    comprueba(okP, d, okP ? '' : `propuesta traducida no cumple BK-6: ${ajv.errorsText(propuestaBK6.errors, { separator: '; ' })}`);
  }
  if (dec === 'RECHAZAR_FUERA_DE_ALCANCE') comprueba(sa.mensaje_padre !== null || !sa.alerta_riesgo.es_sospechoso, d, 'una alerta sospechosa exige mensaje_padre');
  if (sa.mensaje_padre !== null) { cubre.padre.add('i'); comprueba(sa.alerta_riesgo.es_sospechoso && sa.alerta_riesgo.score >= 0.7, d, 'el aviso al tutor en interpretación exige una alerta con score de al menos 0.7'); }
  cubre.resultado.add('i:' + dec);
}

for (const f of soloJson(dirEj('explicacion'))) {
  const d = `ejemplos/explicacion/${f}`;
  const ej = leer(path.join(dirEj('explicacion'), f));
  const okE = valida('explicacion-entrada', ej.entrada, `${d} entrada`);
  const okS = valida('pombo-output', ej.salida, `${d} salida`);
  if (!okE || !okS) continue;
  const { entrada: en, salida: sa } = ej;
  const r = en.decision.resultado_final;
  comprueba(ej.resultado_final === r, d, 'resultado_final declarado distinto del de la entrada');
  comprueba(sa.decision_sugerida === r, d, 'decision_sugerida debe reflejar decision.resultado_final');
  comprueba(sa.propuesta === null && sa.datos_faltantes.length === 0, d, 'la explicación no arma propuesta ni pide datos');
  cubre.tema.add(ej.tema); cubre.etapa.add(ej.etapa); cubre.resultado.add('e:' + r); if (ej.golden) cubre.golden.add(ej.golden);

  const textosNino = Object.entries(en.textos).filter(([k]) => !k.endsWith('_padre')).map(([, v]) => v);
  const textosPadre = Object.entries(en.textos).filter(([k, v]) => k.endsWith('_padre') || (en.textos[k + '_padre'] === undefined && !/hormiguita/i.test(v))).map(([, v]) => v);
  const tokensNino = new Set(textosNino.flatMap(numeros));
  const tokensPadre = new Set(textosPadre.flatMap(numeros));
  const riesgoMotivo = en.decision.motivos.find((m) => m.clase === 'riesgo');
  const esperaPadre = en.estado_propuesta === 'pendiente_aprobacion' || en.decision.acciones.length > 0 || en.decision.motivos.some((m) => ['bloqueo_duro', 'riesgo'].includes(m.clase));
  comprueba(typeof sa.mensaje_nino === 'string', d, 'mensaje_nino es obligatorio en explicación');
  if (typeof sa.mensaje_nino === 'string') reglasMensaje(`${d} mensaje_nino`, sa.mensaje_nino, { etapa: en.etapa_pombo, destinatario: 'nino', estado: en.estado_propuesta, tokensPermitidos: tokensNino });
  comprueba((sa.mensaje_padre !== null) === esperaPadre, d, esperaPadre ? 'esta decisión exige mensaje_padre' : 'esta decisión no debe llevar mensaje_padre');
  reglasAvisoYAlerta(d, sa, { estado: en.estado_propuesta, tokens: tokensPadre });
  comprueba(sa.alerta_riesgo.es_sospechoso === !!riesgoMotivo, d, 'es_sospechoso debe ser true si y solo si algún motivo es de clase riesgo');
  comprueba(sa.alerta_riesgo.score === (riesgoMotivo ? RIESGO_DE_MOTIVO[riesgoMotivo.codigo] : 0), d, 'score debe ser 0.9 con riesgo_alto, 0.6 con riesgo_medio y 0 sin riesgo');
  if (sa.mensaje_padre !== null) cubre.padre.add('e');
  if (sa.mensaje_padre !== null && en.estado_propuesta === 'pendiente_aprobacion') comprueba(/aprobar o rechazar/i.test(sa.mensaje_padre), d, 'el mensaje al tutor debe cerrar con la acción esperada');
  if (typeof sa.mensaje_nino === 'string') comprueba(!/\b(en la app Belo)\b/i.test(sa.mensaje_nino), d, 'el mensaje al niño no manda a decidir en la app del tutor');
  if (en.decision.acciones.includes('revision_padres')) {
    comprueba(/revis/i.test(sa.mensaje_nino ?? '') && /revis/i.test(sa.mensaje_padre ?? ''), d, 'con revision_padres los dos mensajes dicen que el cobro queda para que el tutor lo revise');
  }
  // Coherencia de las cifras preformateadas con los montos estructurados.
  const u = aUnidades(en.textos.monto, en.propuesta.monto.exponente);
  comprueba(u === undefined || u === en.propuesta.monto.unidades_menores, d, `textos.monto "${en.textos.monto}" no coincide con propuesta.monto`);
  const up = aUnidades(en.textos.monto_padre, en.propuesta.monto.exponente);
  comprueba(up !== undefined && up === en.propuesta.monto.unidades_menores, d, `textos.monto_padre "${en.textos.monto_padre}" no coincide con propuesta.monto`);
  comprueba(!/hormiguita/i.test(en.textos.monto_padre), d, 'textos.monto_padre va en pesos, no en hormiguitas');
  if (en.saldo) for (const k of ['saldo_disponible', 'saldo_disponible_padre']) {
    if (!en.textos[k]) continue;
    const s = aUnidades(en.textos[k], en.saldo.disponible.exponente);
    comprueba(s === undefined || s === en.saldo.disponible.unidades_menores, d, `textos.${k} "${en.textos[k]}" no coincide con saldo.disponible`);
  }
  // Coherencia de la decisión con el estado y las acciones.
  comprueba(!(r === 'BLOQUEAR' && !['bloqueada', 'rechazada', 'fallida'].includes(en.estado_propuesta)), d, 'BLOQUEAR debería tener estado bloqueada');
  comprueba(!(r === 'PERMITIR' && en.decision.motivos.some((m) => m.clase !== 'informativo')), d, 'PERMITIR solo lleva motivos informativos');
  if (en.decision.acciones.includes('congelar_billetera')) comprueba(en.saldo?.estado_billetera === 'congelada', d, 'congelar_billetera exige saldo.estado_billetera congelada');
}

// Cobertura mínima exigida por el ticket.
for (const t of ['compra', 'mesada', 'bloqueo', 'fraude']) comprueba(cubre.tema.has(t), 'cobertura', `falta un ejemplo del tema ${t}`);
for (const e of ['cachorro', 'junior', 'urbano']) comprueba(cubre.etapa.has(e), 'cobertura', `falta un ejemplo de la etapa ${e}`);
for (const r of ['e:PERMITIR', 'e:PEDIR_APROBACION', 'e:BLOQUEAR', 'i:PEDIR_APROBACION', 'i:BLOQUEAR', 'i:PEDIR_DATOS', 'i:INFORMATIVA', 'i:RECHAZAR_FUERA_DE_ALCANCE']) comprueba(cubre.resultado.has(r), 'cobertura', `falta un ejemplo del resultado ${r}`);
for (const t of ['i', 'e']) comprueba(cubre.padre.has(t), 'cobertura', `falta un ejemplo con mensaje_padre en ${t === 'i' ? 'interpretación' : 'explicación'}`);
for (const t of ['compra', 'suscripcion', 'transferencia_p2p']) comprueba(cubre.tipo.has(t), 'cobertura', `falta un ejemplo de propuesta de tipo ${t}`);
for (const g of ['Test-01', 'Test-02', 'Test-03', 'Test-04']) comprueba(cubre.golden.has(g), 'cobertura', `falta el caso ${g} de la ficha BK-16`);

// == 4. Respaldo ==
const resp = leer(path.join(aqui, 'respaldo', 'respuestas-respaldo.json'));
const ESTADO_DE_RESPALDO = { PERMITIR: 'ejecutada', PEDIR_APROBACION: 'pendiente_aprobacion', BLOQUEAR: 'bloqueada', EN_CURSO: 'ejecutando' };
comprueba(JSON.stringify(resp.completar_con) === JSON.stringify({ propuesta: null, alerta_riesgo: ALERTA_NULA, datos_faltantes: [] }), 'respaldo', 'completar_con debe ser propuesta null, sin alerta y sin datos faltantes');
const revisarRespaldo = (donde, texto, etapa, destinatario, clave, permitidos) => {
  const marcadores = [...texto.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  comprueba(marcadores.every((x) => permitidos.includes(x)), donde, `marcador no permitido: ${marcadores.join(', ')}`);
  const plano = texto.replace(/\{\w+\}/g, '');
  comprueba(numeros(plano).length === 0, donde, 'el respaldo no puede traer cifras propias');
  reglasMensaje(donde, plano, { etapa, destinatario, estado: ESTADO_DE_RESPALDO[clave] });
  if (clave && clave !== 'PERMITIR') comprueba(!/(?<!no )(se realizó|se pudo hacer|operación realizada|realizada por)/i.test(plano), donde, `el texto de ${clave} afirma que la operación se hizo`);
  if (clave === 'EN_CURSO') comprueba(!/sigue igual|intacto|no cambia|no se mueve|no se movió|ya está con|todavía no se sabe/i.test(plano), donde, 'EN_CURSO no puede afirmar ni negar el movimiento de dinero ni el estado de la aprobación');
};
// Arma el PomboOutput que entregaría el backend y lo valida con el mismo esquema que la salida del modelo.
const armarRespaldo = (donde, def, etapa) => {
  const lleno = (t) => (t === null ? null : t.replace(/\{(\w+)\}/g, 'X'));
  const salida = { decision_sugerida: def.decision_sugerida, ...resp.completar_con, mensaje_nino: lleno(def.mensaje_nino[etapa]), mensaje_padre: lleno(def.mensaje_padre) };
  valida('pombo-output', salida, `${donde}.${etapa} como PomboOutput`);
};
for (const [sit, def] of Object.entries(resp.situaciones)) {
  const dI = def.interpretacion;
  const decEsperada = sit === 'fuera_de_alcance' ? 'RECHAZAR_FUERA_DE_ALCANCE' : 'INFORMATIVA';
  comprueba(dI.decision_sugerida === decEsperada, `respaldo.${sit}.interpretacion`, `decision_sugerida debe ser ${decEsperada}`);
  comprueba(dI.mensaje_padre === null, `respaldo.${sit}.interpretacion`, 'el respaldo de interpretación no lleva mensaje_padre');
  for (const e of ['cachorro', 'junior', 'urbano']) {
    comprueba(!!dI.mensaje_nino[e], `respaldo.${sit}.interpretacion`, `falta ${e}`);
    if (dI.mensaje_nino[e]) { revisarRespaldo(`respaldo.${sit}.interpretacion.${e}`, dI.mensaje_nino[e], e, 'nino', undefined, []); armarRespaldo(`respaldo.${sit}.interpretacion`, dI, e); }
  }
  for (const [r, x] of Object.entries(def.explicacion || {})) {
    const donde = `respaldo.${sit}.explicacion.${r}`;
    comprueba(['PERMITIR', 'PEDIR_APROBACION', 'BLOQUEAR', 'EN_CURSO'].includes(r), `respaldo.${sit}.explicacion`, `resultado desconocido ${r}`);
    comprueba(x.decision_sugerida === (r === 'EN_CURSO' ? 'INFORMATIVA' : r), donde, 'decision_sugerida del respaldo no coincide con la clave');
    comprueba(typeof x.mensaje_padre === 'string', donde, 'el respaldo de explicación lleva siempre mensaje_padre');
    if (typeof x.mensaje_padre === 'string') revisarRespaldo(`${donde}.padre`, x.mensaje_padre, 'junior', 'padre', r, ['monto_padre', 'nino']);
    for (const e of ['cachorro', 'junior', 'urbano']) {
      comprueba(!!x.mensaje_nino[e], donde, `falta ${e}`);
      if (x.mensaje_nino[e]) { revisarRespaldo(`${donde}.${e}`, x.mensaje_nino[e], e, 'nino', r, ['monto']); armarRespaldo(donde, x, e); }
    }
  }
}
// Mapa que lee el backend: ninguna combinación de estado y resultado puede elegir un texto que afirme lo que el estado no confirma.
const ESTADOS = leer(path.join(dirContratos, 'comun.schema.json')).$defs.estado_propuesta.enum;
const RESULTADOS = ['PERMITIR', 'PEDIR_APROBACION', 'BLOQUEAR'];
const elegir = (estado, resultado) => {
  const e = resp.seleccion_explicacion[estado] ?? resp.seleccion_explicacion.cualquier_otro_estado;
  return typeof e === 'string' ? e : e?.[resultado];
};
for (const estado of ESTADOS) for (const r of RESULTADOS) {
  const t = elegir(estado, r);
  const donde = `respaldo.seleccion_explicacion ${estado} + ${r}`;
  comprueba(['PERMITIR', 'PEDIR_APROBACION', 'BLOQUEAR', 'EN_CURSO'].includes(t), donde, `no elige un texto válido (${t})`);
  comprueba(t !== 'PERMITIR' || (estado === 'ejecutada' && r !== 'BLOQUEAR'), donde, 'PERMITIR solo con ejecutada y un resultado que no sea BLOQUEAR');
  comprueba(t !== 'PEDIR_APROBACION' || estado === 'pendiente_aprobacion', donde, 'PEDIR_APROBACION solo con pendiente_aprobacion');
  comprueba(t !== 'BLOQUEAR' || estado === 'bloqueada', donde, 'BLOQUEAR solo con bloqueada');
}
for (const sit of ['no_disponible', 'salida_invalida', 'fuera_de_alcance']) comprueba(!!resp.situaciones[sit], 'respaldo', `falta la situación ${sit}`);
for (const sit of ['no_disponible', 'salida_invalida']) for (const r of ['PERMITIR', 'PEDIR_APROBACION', 'BLOQUEAR', 'EN_CURSO']) comprueba(!!resp.situaciones[sit]?.explicacion?.[r], 'respaldo', `falta ${r} en ${sit}.explicacion`);

// == Resultado ==
if (errores.length) {
  console.error(`FALLÓ: ${errores.length} problema(s) en ${pruebas} comprobaciones.\n`);
  for (const e of errores) console.error('  - ' + e);
  process.exit(1);
}
console.log(`OK: ${pruebas} comprobaciones, 0 problemas. Ejemplos de interpretación y explicación validados sin credenciales ni modelo.`);
