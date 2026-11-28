// Valida los esquemas v1 y sus ejemplos, y recomputa hashes (hash_propuesta y cadena de auditoría).
// Uso: node validar-contratos.mjs <carpeta contracts/v1>   (requiere ajv y ajv-formats instalados junto al script)
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
addFormats(ajv);
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const schemas = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.schema.json'))) {
  const s = read(join(dir, f));
  ajv.addSchema(s);
  schemas[f.replace('.schema.json', '')] = s.$id;
}
const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  : JSON.stringify(v);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const hashPropuesta = (p) => {
  const o = {};
  for (const k of ['billetera_id', 'tipo', 'monto', 'categoria', 'recurrente', 'comercio', 'contraparte']) if (p[k] !== undefined) o[k] = p[k];
  return sha(canon(o));
};

const target = (name) => {
  if (name.startsWith('propuesta-')) return schemas.propuesta;
  if (name.startsWith('decision-')) return schemas.decision;
  if (name.startsWith('aprobacion-')) return schemas.aprobacion;
  if (name.startsWith('saldo-')) return schemas.saldo;
  if (name.startsWith('auditoria-')) return schemas.auditoria;
  if (name.startsWith('ejecucion-')) return schemas.ejecucion;
  if (name.startsWith('politica-')) return schemas.politica;
  throw new Error('sin esquema para ' + name);
};

let fallos = 0;
const ok = (m) => console.log('OK    ' + m);
const ko = (m) => { fallos++; console.log('FALLA ' + m); };
for (const id of Object.values(schemas)) ajv.getSchema(id) ? ok('esquema compila: ' + id) : ko('esquema no compila: ' + id);

const ejemplos = join(dir, 'examples');
const porNombre = {};
for (const f of readdirSync(ejemplos).filter((x) => x.endsWith('.json')).sort()) {
  const doc = read(join(ejemplos, f));
  porNombre[f] = doc;
  const validate = ajv.getSchema(target(f));
  for (const [i, item] of (Array.isArray(doc) ? doc : [doc]).entries()) {
    validate(item) ? ok(`${f}${Array.isArray(doc) ? '[' + i + ']' : ''} valida`) : ko(`${f}[${i}] ${JSON.stringify(validate.errors)}`);
  }
}

// Contraejemplos: deben ser rechazados.
const negativos = [
  ['propuesta con importe decimal', schemas.propuesta, { ...porNombre['propuesta-compra-permitida.json'], monto: { unidades_menores: 120.5, exponente: 2, moneda: 'ARS' } }],
  ['propuesta con campo desconocido', schemas.propuesta, { ...porNombre['propuesta-compra-permitida.json'], aprobada: true }],
  ['propuesta p2p sin contraparte', schemas.propuesta, { ...porNombre['propuesta-compra-permitida.json'], tipo: 'transferencia_p2p' }],
  ['decision PERMITIR pese a riesgo BLOQUEAR', schemas.decision, { ...porNombre['decision-bloqueo-riesgo-alto.json'], resultado_final: 'PERMITIR' }],
  ['decision PEDIR sin ttl', schemas.decision, { ...porNombre['decision-pedir-aprobacion.json'], ttl_aprobacion_segundos: null }],
  ['reevaluacion sin aprobacion_id', schemas.decision, { ...porNombre['decision-reevaluacion-ok.json'], aprobacion_id: null }],
  ['aprobacion aprobada por pombo', schemas.aprobacion, { ...porNombre['aprobacion-aprobada.json'], decision: { ...porNombre['aprobacion-aprobada.json'].decision, decidido_por: { tipo: 'pombo', id: 'pombo_agente' } } }],
  ['aprobacion expirada con decision', schemas.aprobacion, { ...porNombre['aprobacion-expirada.json'], decision: porNombre['aprobacion-aprobada.json'].decision }],
  ['ejecucion incierta marcada no reintentable', schemas.ejecucion, { ...porNombre['ejecucion-resultado-incierto.json'], reintentable: false }],
  ['ejecucion confirmada sin referencia', schemas.ejecucion, { ...porNombre['ejecucion-resultado-confirmado.json'], referencia_proveedor: null }],
  ['politica editada por pombo', schemas.politica, { ...porNombre['politica-santi.json'], editada_por: { tipo: 'pombo', id: 'pombo_agente' } }],
  ['politica con categorias que piden aprobacion', schemas.politica, { ...porNombre['politica-santi.json'], reglas: [{ regla_id: 'regla_x', tipo: 'categorias_bloqueadas', activa: true, valores: ['juegos'], accion: 'pedir_aprobacion' }] }],
  ['politica con limite sin monto', schemas.politica, { ...porNombre['politica-santi.json'], reglas: [{ regla_id: 'regla_x', tipo: 'limite_semanal', activa: true, accion: 'bloquear' }] }]
];
for (const [nombre, id, doc] of negativos) {
  const v = ajv.getSchema(id);
  v(doc) ? ko('contraejemplo aceptado: ' + nombre) : ok('contraejemplo rechazado: ' + nombre);
}

// Hashes.
const propuestas = {
  [porNombre['propuesta-compra-con-aprobacion.json'].propuesta_id]: hashPropuesta(porNombre['propuesta-compra-con-aprobacion.json']),
  [porNombre['propuesta-compra-permitida.json'].propuesta_id]: hashPropuesta(porNombre['propuesta-compra-permitida.json']),
  [porNombre['propuesta-cobro-sospechoso.json'].propuesta_id]: hashPropuesta(porNombre['propuesta-cobro-sospechoso.json'])
};
for (const f of Object.keys(porNombre).filter((x) => x.startsWith('decision-') || x.startsWith('aprobacion-'))) {
  const d = porNombre[f];
  d.hash_propuesta === propuestas[d.propuesta_id] ? ok('hash_propuesta coincide en ' + f) : ko('hash_propuesta no coincide en ' + f);
}
const cadena = porNombre['auditoria-recorrido-pase.json'];
cadena.forEach((ev, i) => {
  const { hash, ...resto } = ev;
  sha(canon(resto)) === hash ? ok('hash del evento ' + ev.secuencia) : ko('hash incorrecto en evento ' + ev.secuencia);
  if (i > 0) {
    ev.hash_previo === cadena[i - 1].hash ? ok('encadenado ' + ev.secuencia) : ko('cadena rota en ' + ev.secuencia);
    ev.secuencia === cadena[i - 1].secuencia + 1 ? ok('secuencia sin huecos ' + ev.secuencia) : ko('hueco en ' + ev.secuencia);
  }
});

// Invariantes de saldo.
for (const f of Object.keys(porNombre).filter((x) => x.startsWith('saldo-'))) {
  const s = porNombre[f];
  const sumaReservas = s.reservas_activas.reduce((a, r) => a + r.unidades_menores, 0);
  s.disponible === s.total - s.reservado - s.ahorrado_en_metas ? ok('disponible = total - reservado - metas en ' + f) : ko('invariante de disponible en ' + f);
  s.reservado === sumaReservas ? ok('reservado = suma de reservas en ' + f) : ko('reservado no cuadra en ' + f);
}

// Coherencia entre política, decisiones y saldo.
const pol = porNombre['politica-santi.json'];
const idsReglas = new Set(pol.reglas.map((r) => r.regla_id));
for (const f of Object.keys(porNombre).filter((x) => x.startsWith('decision-'))) {
  const d = porNombre[f];
  d.version_reglas === pol.version ? ok('version_reglas = version de la política en ' + f) : ko('version_reglas distinta en ' + f);
  for (const m of d.motivos) if (m.regla_id) idsReglas.has(m.regla_id) ? ok(`regla ${m.regla_id} existe en la política (${f})`) : ko(`regla ${m.regla_id} no está en la política (${f})`);
}
const semanal = pol.reglas.find((r) => r.tipo === 'limite_semanal');
for (const f of Object.keys(porNombre).filter((x) => x.startsWith('saldo-'))) {
  const p = porNombre[f].periodos.find((x) => x.tipo === 'semana');
  p.limite === semanal.max.unidades_menores ? ok('límite semanal del saldo = política en ' + f) : ko('límite semanal distinto en ' + f);
}

console.log(fallos === 0 ? '\nRESULTADO: todo correcto' : `\nRESULTADO: ${fallos} falla(s)`);
process.exit(fallos === 0 ? 0 : 1);
