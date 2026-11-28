export const BACKEND_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS familias (
  familia_id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  pais TEXT NOT NULL CHECK (pais IN ('AR', 'BR', 'MX', 'CO')),
  zona_horaria TEXT NOT NULL,
  moneda TEXT NOT NULL,
  exponente INTEGER NOT NULL CHECK (exponente >= 0 AND exponente <= 4),
  creada_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usuarios (
  usuario_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  rol TEXT NOT NULL CHECK (rol IN ('padre', 'hijo', 'cotutor')),
  nombre TEXT NOT NULL,
  edad INTEGER,
  plantilla_edad TEXT CHECK (plantilla_edad IS NULL OR plantilla_edad IN ('6_9', '10_13', '14_17')),
  permisos_json TEXT NOT NULL DEFAULT '[]',
  creado_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS billeteras (
  billetera_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  hijo_usuario_id TEXT NOT NULL REFERENCES usuarios(usuario_id),
  estado_billetera TEXT NOT NULL CHECK (estado_billetera IN ('activa', 'congelada')),
  moneda TEXT NOT NULL,
  exponente INTEGER NOT NULL CHECK (exponente >= 0 AND exponente <= 4),
  total INTEGER NOT NULL CHECK (total >= 0),
  reservado INTEGER NOT NULL CHECK (reservado >= 0),
  ahorrado_en_metas INTEGER NOT NULL CHECK (ahorrado_en_metas >= 0),
  disponible INTEGER NOT NULL CHECK (disponible >= 0 AND disponible = total - reservado - ahorrado_en_metas),
  reservas_activas_json TEXT NOT NULL DEFAULT '[]',
  periodos_json TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 0),
  as_of TEXT NOT NULL,
  fuente TEXT NOT NULL CHECK (fuente IN ('ledger', 'proveedor')),
  conciliado_con_proveedor_en TEXT
);

CREATE TABLE IF NOT EXISTS metas_ahorro (
  meta_id TEXT NOT NULL,
  billetera_id TEXT NOT NULL REFERENCES billeteras(billetera_id) ON DELETE CASCADE,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  objetivo INTEGER NOT NULL CHECK (objetivo >= 0),
  acumulado INTEGER NOT NULL CHECK (acumulado >= 0),
  porcentaje_mesada INTEGER NOT NULL DEFAULT 0 CHECK (porcentaje_mesada >= 0 AND porcentaje_mesada <= 100),
  activa INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0, 1)),
  creada_en TEXT NOT NULL,
  PRIMARY KEY (billetera_id, meta_id)
);

CREATE TABLE IF NOT EXISTS politicas (
  billetera_id TEXT NOT NULL REFERENCES billeteras(billetera_id) ON DELETE CASCADE,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  plantilla_edad TEXT NOT NULL CHECK (plantilla_edad IN ('6_9', '10_13', '14_17')),
  zona_horaria TEXT NOT NULL,
  moneda TEXT NOT NULL,
  exponente INTEGER NOT NULL CHECK (exponente >= 0 AND exponente <= 4),
  vigente_desde TEXT NOT NULL,
  editada_por_tipo TEXT NOT NULL CHECK (editada_por_tipo IN ('padre', 'cotutor')),
  editada_por_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (billetera_id, version)
);

CREATE TABLE IF NOT EXISTS movimientos_historial (
  movimiento_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  billetera_id TEXT NOT NULL REFERENCES billeteras(billetera_id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('mesada', 'ahorro_meta', 'compra', 'transferencia_p2p')),
  etiqueta TEXT NOT NULL,
  unidades_menores INTEGER NOT NULL CHECK (unidades_menores >= 0),
  moneda TEXT NOT NULL,
  exponente INTEGER NOT NULL CHECK (exponente >= 0 AND exponente <= 4),
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transferencias_titular_belo (
  referencia_proveedor TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  billetera_id TEXT NOT NULL,
  titular_id TEXT NOT NULL REFERENCES usuarios(usuario_id),
  belotag_destino TEXT NOT NULL,
  monto_json TEXT NOT NULL,
  comision_json TEXT,
  expira_en TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('cotizada', 'confirmando', 'confirmada', 'pendiente_proveedor', 'rechazada', 'incierta')),
  creada_en TEXT NOT NULL,
  actualizada_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS eventos_auditoria (
  evento_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  billetera_id TEXT NOT NULL,
  propuesta_id TEXT,
  correlacion_id TEXT NOT NULL,
  secuencia INTEGER NOT NULL CHECK (secuencia >= 1),
  ts TEXT NOT NULL,
  accion TEXT NOT NULL,
  hash_previo TEXT,
  hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (familia_id, secuencia)
);

CREATE TABLE IF NOT EXISTS claves_idempotencia (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  creada_en TEXT NOT NULL,
  PRIMARY KEY (scope, idempotency_key)
);
`;
