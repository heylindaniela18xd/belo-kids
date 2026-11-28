#!/usr/bin/env node
// Verificador determinista de las plantillas de Pombo v1. No llama a ningún modelo ni usa credenciales.
//
// Uso:
//   AJV_DIR=<carpeta con node_modules que tenga ajv y ajv-formats> \
//   node verificar.mjs [--contratos <carpeta contracts/v1 de BK-6>] [--actualizar-manifest]
//   Sin --contratos usa contracts/v1 en la raíz del repositorio.
//
// Qué comprueba:
//   1. Manifest: cada archivo listado existe y su sha256 coincide; no hay archivos sin listar.
//   2. Esquemas de entrada y salida compilan junto con los contratos de BK-6.
//   3. Cada ejemplo: entrada y salida válidas, reglas de contenido (cifras, largo, emojis, frases
//      prohibidas, estados) y, para propuestas, el documento completo valida contra propuesta.schema.json.
//   4. Respuestas de respaldo: largo, emojis, marcadores y frases prohibidas.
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
for (const f of fs.readdirSync(dirContratos).filter((x) => x.endsWith('.schema.json'))) ajv.addSchema(leer(path.join(dirContratos, f)));
const nombresEsquemas = ['interpretacion-entrada', 'interpretacion-salida', 'explicacion-entrada', 'explicacion-salida'];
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

const orden = ['monto', 'comercio', 'categoria'];
function primerFaltante(p) {
  if (!p.monto) return 'monto';
  if (p.tipo === 'transferencia_p2p') return p.contraparte ? (p.categoria ? null : 'categoria') : 'contacto';
  if (!p.comercio) return 'comercio';
  if (!p.categoria) return 'categoria';
  return null;
}

// == 3. Ejemplos ==
const dirEj = (n) => path.join(aqui, 'ejemplos', n);
const cubre = { tema: new Set(), etapa: new Set(), resultado: new Set(), golden: new Set() };

for (const f of fs.readdirSync(dirEj('interpretacion')).filter((x) => x.endsWith('.json')).sort()) {
  const d = `ejemplos/interpretacion/${f}`;
  const ej = leer(path.join(dirEj('interpretacion'), f));
  const okE = valida('interpretacion-entrada', ej.entrada, `${d} entrada`);
  const okS = valida('interpretacion-salida', ej.salida, `${d} salida`);
  if (!okE || !okS) continue;
  const { entrada: en, salida: sa } = ej;
  comprueba(sa.resultado === ej.resultado, d, 'resultado declarado distinto del de la salida');
  comprueba(en.etapa_pombo === ej.etapa, d, 'etapa declarada distinta de la de la entrada');
  cubre.tema.add(ej.tema); cubre.etapa.add(ej.etapa); if (ej.golden) cubre.golden.add(ej.golden);
  const tokens = new Set(numeros(JSON.stringify(en)));
  reglasMensaje(`${d} mensaje_nino`, sa.mensaje_nino, { etapa: en.etapa_pombo, destinatario: 'nino', tokensPermitidos: tokens });

  const acumulado = sa.resultado === 'propuesta_lista' ? sa.propuesta : sa.pedido_parcial;
  for (const [k, v] of Object.entries(en.pedido_parcial || {})) {
    comprueba(JSON.stringify(acumulado?.[k]) === JSON.stringify(v), d, `no conserva pedido_parcial.${k}`);
  }
  if (sa.resultado === 'propuesta_lista') {
    const p = sa.propuesta;
    comprueba(p.monto.moneda === en.billetera.moneda && p.monto.exponente === en.billetera.exponente, d, 'monto no usa la moneda y el exponente de la billetera');
    comprueba(Number.isInteger(p.monto.unidades_menores) && p.monto.unidades_menores > 0, d, 'unidades_menores debe ser entero positivo');
    if (ej.comprobacion) comprueba(p.monto.unidades_menores === ej.comprobacion.importe_en_pesos * 10 ** p.monto.exponente, d, `unidades_menores ${p.monto.unidades_menores} no equivale a ${ej.comprobacion.importe_en_pesos} pesos`);
    if (p.tipo === 'transferencia_p2p') comprueba((en.contactos_conocidos || []).some((c) => c.contacto_id === p.contraparte.contacto_id), d, 'contacto_id fuera de contactos_conocidos');
    if (p.contexto?.solicitud_nino) comprueba(p.contexto.solicitud_nino === en.mensaje_nino, d, 'solicitud_nino debe ser el texto del niño');
    // Documento completo como lo arma el backend; debe cumplir propuesta.schema.json de BK-6.
    const completo = {
      schema_version: '1.0.0', propuesta_id: 'prop_demo_' + ej.etapa, idempotency_key: ('idem_' + en.turno_id + '_demo_0000').slice(0, 64),
      familia_id: 'fam_demo', billetera_id: 'kid_demo', origen: 'nino', solicitada_por: { tipo: 'hijo', id: 'kid_demo' },
      ...p, creada_en: '2026-01-15T14:00:00.000Z',
    };
    const okP = propuestaBK6?.(completo);
    comprueba(okP, d, okP ? '' : `propuesta completa no cumple BK-6: ${ajv.errorsText(propuestaBK6.errors, { separator: '; ' })}`);
  }
  if (sa.resultado === 'falta_dato') {
    comprueba(primerFaltante(sa.pedido_parcial) === sa.dato_faltante, d, `dato_faltante debería ser "${primerFaltante(sa.pedido_parcial)}" por el orden monto, comercio o contacto, categoría`);
  }
  if (sa.resultado === 'fuera_de_alcance') {
    const debeAvisar = ['datos_personales', 'posible_engano'].includes(sa.motivo);
    comprueba(sa.sugerir_aviso_padre === debeAvisar, d, `sugerir_aviso_padre debe ser ${debeAvisar} para ${sa.motivo}`);
  }
  cubre.resultado.add('i:' + sa.resultado);
}

for (const f of fs.readdirSync(dirEj('explicacion')).filter((x) => x.endsWith('.json')).sort()) {
  const d = `ejemplos/explicacion/${f}`;
  const ej = leer(path.join(dirEj('explicacion'), f));
  const okE = valida('explicacion-entrada', ej.entrada, `${d} entrada`);
  const okS = valida('explicacion-salida', ej.salida, `${d} salida`);
  if (!okE || !okS) continue;
  const { entrada: en, salida: sa } = ej;
  comprueba(sa.destinatario === en.destinatario, d, 'el destinatario de la salida debe ser el de la entrada');
  comprueba(ej.resultado_final === en.decision.resultado_final, d, 'resultado_final declarado distinto del de la entrada');
  cubre.tema.add(ej.tema); cubre.etapa.add(ej.etapa); cubre.resultado.add('e:' + ej.resultado_final); if (ej.golden) cubre.golden.add(ej.golden);
  const tokens = new Set(Object.values(en.textos).flatMap(numeros));
  const riesgo = en.decision.motivos.some((m) => m.clase === 'riesgo');
  reglasMensaje(`${d} mensaje`, sa.mensaje, { etapa: en.etapa_pombo, destinatario: en.destinatario, riesgo, estado: en.estado_propuesta, tokensPermitidos: tokens });
  // Coherencia de las cifras preformateadas con los montos estructurados.
  const u = aUnidades(en.textos.monto, en.propuesta.monto.exponente);
  comprueba(u === undefined || u === en.propuesta.monto.unidades_menores, d, `textos.monto "${en.textos.monto}" no coincide con propuesta.monto`);
  if (en.saldo && en.textos.saldo_disponible) {
    const s = aUnidades(en.textos.saldo_disponible, en.saldo.disponible.exponente);
    comprueba(s === undefined || s === en.saldo.disponible.unidades_menores, d, `textos.saldo_disponible "${en.textos.saldo_disponible}" no coincide con saldo.disponible`);
  }
  // Coherencia de la decisión con el estado y las acciones.
  const r = en.decision.resultado_final;
  comprueba(!(r === 'BLOQUEAR' && !['bloqueada', 'rechazada', 'fallida'].includes(en.estado_propuesta)), d, 'BLOQUEAR debería tener estado bloqueada');
  comprueba(!(r === 'PERMITIR' && en.decision.motivos.some((m) => m.clase !== 'informativo')), d, 'PERMITIR solo lleva motivos informativos');
  if (en.decision.acciones.includes('congelar_billetera')) comprueba(en.saldo?.estado_billetera === 'congelada', d, 'congelar_billetera exige saldo.estado_billetera congelada');
  if (en.destinatario === 'nino') comprueba(!/\b(en la app Belo)\b/i.test(sa.mensaje), d, 'el mensaje al niño no manda a decidir en la app del tutor');
  if (en.destinatario === 'padre' && en.estado_propuesta === 'pendiente_aprobacion') comprueba(/aprobar o rechazar/i.test(sa.mensaje), d, 'el mensaje al tutor debe cerrar con la acción esperada');
}

// Cobertura mínima exigida por el ticket.
for (const t of ['compra', 'mesada', 'bloqueo', 'fraude']) comprueba(cubre.tema.has(t), 'cobertura', `falta un ejemplo del tema ${t}`);
for (const e of ['cachorro', 'junior', 'urbano']) comprueba(cubre.etapa.has(e), 'cobertura', `falta un ejemplo de la etapa ${e}`);
for (const r of ['e:PERMITIR', 'e:PEDIR_APROBACION', 'e:BLOQUEAR', 'i:propuesta_lista', 'i:falta_dato', 'i:sin_pedido', 'i:fuera_de_alcance']) comprueba(cubre.resultado.has(r), 'cobertura', `falta un ejemplo del resultado ${r}`);

for (const g of ['Test-01', 'Test-02', 'Test-03', 'Test-04']) comprueba(cubre.golden.has(g), 'cobertura', `falta el caso ${g} de la ficha BK-16`);

// == 4. Respaldo ==
const resp = leer(path.join(aqui, 'respaldo', 'respuestas-respaldo.json'));
const ESTADO_DE_RESPALDO = { PERMITIR: 'ejecutada', PEDIR_APROBACION: 'pendiente_aprobacion', BLOQUEAR: 'bloqueada', EN_CURSO: 'ejecutando' };
const revisarRespaldo = (donde, texto, etapa, destinatario, clave) => {
  const marcadores = [...texto.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  comprueba(marcadores.every((x) => ['monto', 'nino'].includes(x)), donde, `marcador desconocido: ${marcadores.join(', ')}`);
  const plano = texto.replace(/\{\w+\}/g, '');
  comprueba(numeros(plano).length === 0, donde, 'el respaldo no puede traer cifras propias');
  const estado = ESTADO_DE_RESPALDO[clave];
  reglasMensaje(donde, plano, { etapa, destinatario, estado });
  if (clave && clave !== 'PERMITIR') comprueba(!/(?<!no )(se realizó|se pudo hacer|operación realizada|realizada por)/i.test(plano), donde, `el texto de ${clave} afirma que la operación se hizo`);
  if (clave === 'EN_CURSO') comprueba(!/sigue igual|intacto|no cambia|no se mueve|no se movió|ya está con|todavía no se sabe/i.test(plano), donde, 'EN_CURSO no puede afirmar ni negar el movimiento de dinero ni el estado de la aprobación');
};
for (const [sit, def] of Object.entries(resp.situaciones)) {
  for (const [e, t] of Object.entries(def.interpretacion || {})) revisarRespaldo(`respaldo.${sit}.interpretacion.${e}`, t, e, 'nino');
  for (const [r, porDest] of Object.entries(def.explicacion || {})) {
    comprueba(['PERMITIR', 'PEDIR_APROBACION', 'BLOQUEAR', 'EN_CURSO'].includes(r), `respaldo.${sit}.explicacion`, `resultado desconocido ${r}`);
    for (const [k, t] of Object.entries(porDest)) revisarRespaldo(`respaldo.${sit}.explicacion.${r}.${k}`, t, k === 'padre' ? 'junior' : k, k === 'padre' ? 'padre' : 'nino', r);
    for (const k of ['cachorro', 'junior', 'urbano', 'padre']) comprueba(!!porDest[k], `respaldo.${sit}.explicacion.${r}`, `falta ${k}`);
  }
  if (def.interpretacion) for (const e of ['cachorro', 'junior', 'urbano']) comprueba(!!def.interpretacion[e], `respaldo.${sit}.interpretacion`, `falta ${e}`);
}
for (const sit of ['no_disponible', 'salida_invalida', 'fuera_de_alcance']) comprueba(!!resp.situaciones[sit], 'respaldo', `falta la situación ${sit}`);

// == Resultado ==
if (errores.length) {
  console.error(`FALLÓ: ${errores.length} problema(s) en ${pruebas} comprobaciones.\n`);
  for (const e of errores) console.error('  - ' + e);
  process.exit(1);
}
console.log(`OK: ${pruebas} comprobaciones, 0 problemas. Ejemplos de interpretación y explicación validados sin credenciales ni modelo.`);
