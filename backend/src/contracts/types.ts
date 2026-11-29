export type Moneda = string;
export type TimestampUtc = string;
export type HashSha256 = string;

export type TipoActor =
  | "hijo"
  | "padre"
  | "cotutor"
  | "pombo"
  | "motor"
  | "detector"
  | "sistema"
  | "proveedor";

export interface Actor {
  tipo: TipoActor;
  id: string;
}

export interface Monto {
  unidades_menores: number;
  exponente: number;
  moneda: Moneda;
}

export type ResultadoDecision = "PERMITIR" | "PEDIR_APROBACION" | "BLOQUEAR";

export type EstadoPropuesta =
  | "recibida"
  | "en_evaluacion"
  | "bloqueada"
  | "pendiente_aprobacion"
  | "aprobada"
  | "rechazada"
  | "expirada"
  | "cancelada"
  | "reservada"
  | "ejecutando"
  | "ejecutada"
  | "fallida"
  | "incierta"
  | "pendiente_proveedor"
  | "requiere_revision";

export type Categoria =
  | "juegos"
  | "comida"
  | "transporte"
  | "libros"
  | "educacion"
  | "apuestas"
  | "cripto"
  | "adultos"
  | "prestamos"
  | "divisas"
  | "otros";

export type CodigoMotivo =
  | "categoria_prohibida"
  | "divisas_cripto_menor_16"
  | "saldo_insuficiente"
  | "billetera_congelada"
  | "limite_periodo_excedido"
  | "horario_bloqueado"
  | "comercio_bloqueado"
  | "p2p_contacto_no_aprobado"
  | "riesgo_alto"
  | "limite_transaccion_excedido"
  | "umbral_aprobacion_superado"
  | "categoria_no_permitida"
  | "suscripcion_nueva"
  | "aprobacion_obligatoria_por_edad"
  | "riesgo_medio"
  | "tipo_no_soportado"
  | "error_interno"
  | "cumple_reglas";

export type ClaseMotivo =
  | "bloqueo_duro"
  | "bloqueo_regla"
  | "requiere_aprobacion"
  | "riesgo"
  | "informativo";

export type PlantillaEdad = "6_9" | "10_13" | "14_17";

export type ReglaPolitica =
  | {
      regla_id: string;
      tipo: "limite_transaccion" | "limite_diario" | "limite_semanal" | "limite_mensual";
      activa: boolean;
      max: Monto;
      accion: "pedir_aprobacion" | "bloquear";
    }
  | {
      regla_id: string;
      tipo: "categorias_bloqueadas";
      activa: boolean;
      valores: Categoria[];
      accion: "bloquear";
    }
  | {
      regla_id: string;
      tipo: "categorias_permitidas";
      activa: boolean;
      valores: Categoria[];
      accion: "pedir_aprobacion";
    }
  | {
      regla_id: string;
      tipo: "comercios_bloqueados";
      activa: boolean;
      valores: string[];
      accion: "bloquear";
    }
  | {
      regla_id: string;
      tipo: "contactos_p2p_aprobados";
      activa: boolean;
      valores: string[];
      accion: "bloquear";
    }
  | {
      regla_id: string;
      tipo: "horario_bloqueado";
      activa: boolean;
      desde: string;
      hasta: string;
      accion: "bloquear";
    }
  | {
      regla_id: string;
      tipo: "ahorro_automatico";
      activa: boolean;
      porcentaje: number;
      meta_id: string;
    };

export interface Politica {
  schema_version: "1.1.0" | "1.2.0";
  voz_pombo_habilitada?: boolean;
  billetera_id: string;
  familia_id: string;
  version: number;
  plantilla_edad: PlantillaEdad;
  zona_horaria: string;
  moneda: Moneda;
  exponente: number;
  reglas: ReglaPolitica[];
  vigente_desde: TimestampUtc;
  editada_por: {
    tipo: "padre" | "cotutor";
    id: string;
  };
}

export interface Propuesta {
  schema_version: "1.1.0";
  propuesta_id: string;
  idempotency_key: string;
  familia_id: string;
  billetera_id: string;
  origen: "nino" | "cobro" | "pombo" | "planificador";
  tipo: "compra" | "suscripcion" | "transferencia_p2p" | "ahorro_meta" | "mesada";
  solicitada_por: Actor;
  monto: Monto;
  categoria: Categoria;
  recurrente: boolean;
  comercio?: {
    id?: string;
    nombre: string;
  };
  contraparte?: {
    contacto_id: string;
    nombre?: string;
  };
  precio_original?: {
    monto: Monto;
    tipo_cambio: {
      par: string;
      tasa: string;
      obtenido_en: TimestampUtc;
      fuente: "exchange.fx";
    };
  };
  contexto?: {
    resumen_para_padre?: string;
    solicitud_nino?: string;
  };
  creada_en: TimestampUtc;
}

export type CodigoSenalRiesgo =
  | "micropagos_repetidos"
  | "comercio_nuevo"
  | "monto_atipico"
  | "cargo_recurrente_no_aprobado"
  | "transferencia_a_desconocido"
  | "patron_estafa"
  | "intentos_repetidos_de_bloqueo"
  | "horario_o_dispositivo_nuevo"
  | "posible_duplicado";

export interface SenalRiesgo {
  codigo: CodigoSenalRiesgo;
  peso: number;
}

export interface MotivoDecision {
  codigo: CodigoMotivo;
  clase: ClaseMotivo;
  regla_id?: string;
  detalle: string;
  cubierto_por_aprobacion?: boolean;
}

export type AccionDecision =
  | "congelar_billetera"
  | "alertar_padre"
  | "alertar_ambos"
  | "revision_padres";

export interface Decision {
  schema_version: "1.1.0";
  decision_id: string;
  propuesta_id: string;
  hash_propuesta: HashSha256;
  momento: "evaluacion_inicial" | "reevaluacion_post_aprobacion";
  resultado_motor: ResultadoDecision;
  resultado_riesgo: ResultadoDecision;
  resultado_final: ResultadoDecision;
  motivos: MotivoDecision[];
  riesgo: {
    score: number;
    nivel: "bajo" | "medio" | "alto";
    senales: SenalRiesgo[];
  };
  acciones: AccionDecision[];
  version_reglas: number;
  saldo_version: number;
  ttl_aprobacion_segundos: number | null;
  aprobacion_id: string | null;
  evaluado_en: TimestampUtc;
}

export interface Aprobacion {
  schema_version: "1.1.0";
  aprobacion_id: string;
  propuesta_id: string;
  hash_propuesta: HashSha256;
  estado: "pendiente" | "aprobada" | "rechazada" | "expirada" | "cancelada";
  solicitada_en: TimestampUtc;
  expira_en: TimestampUtc;
  ttl_segundos: number;
  notificada_a: string[];
  explicacion_pombo: {
    para_padre: string;
    generada_en: TimestampUtc;
    origen_texto: "llm" | "plantilla";
  };
  decision: {
    resultado: "aprobar" | "rechazar";
    decidido_por: Actor;
    decidido_en: TimestampUtc;
    canal: "app_padre" | "notificacion_push";
    comentario?: string;
  } | null;
  cancelacion: {
    motivo: "billetera_congelada" | "propuesta_retirada";
    cancelada_en: TimestampUtc;
  } | null;
}

export interface ReservaActiva {
  propuesta_id: string;
  unidades_menores: number;
  creada_en: TimestampUtc;
  estado_ejecucion: "reservada" | "ejecutando" | "incierta" | "requiere_revision";
}

export interface PeriodoSaldo {
  tipo: "dia" | "semana" | "mes";
  zona_horaria: string;
  desde: TimestampUtc;
  hasta: TimestampUtc;
  gastado: number;
  reservado: number;
  limite: number | null;
}

export interface Saldo {
  schema_version: "1.1.0";
  billetera_id: string;
  familia_id: string;
  estado_billetera: "activa" | "congelada";
  moneda: Moneda;
  exponente: number;
  total: number;
  reservado: number;
  ahorrado_en_metas: number;
  disponible: number;
  reservas_activas: ReservaActiva[];
  periodos: PeriodoSaldo[];
  version: number;
  as_of: TimestampUtc;
  fuente: "ledger" | "proveedor";
  conciliado_con_proveedor_en: TimestampUtc | null;
}

export type AccionAuditoria =
  | "propuesta_recibida"
  | "propuesta_rechazada_por_validacion"
  | "evaluacion_motor"
  | "evaluacion_riesgo"
  | "decision_emitida"
  | "aprobacion_solicitada"
  | "notificacion_encolada"
  | "aprobacion_decidida"
  | "aprobacion_expirada"
  | "aprobacion_cancelada"
  | "reevaluacion_emitida"
  | "reserva_creada"
  | "reserva_liberada"
  | "ejecucion_solicitada"
  | "cotizacion_recibida"
  | "ejecucion_pendiente"
  | "ejecucion_confirmada"
  | "ejecucion_rechazada"
  | "ejecucion_incierta"
  | "conciliacion_resuelta"
  | "conciliacion_agotada"
  | "resolucion_manual"
  | "billetera_congelada"
  | "billetera_descongelada"
  | "tarjeta_gestionada"
  | "explicacion_generada"
  | "cobro_registrado"
  | "revision_padres_solicitada"
  | "regla_modificada";

export interface EventoAuditoria {
  schema_version: "1.1.0";
  evento_id: string;
  secuencia: number;
  ts: TimestampUtc;
  familia_id: string;
  billetera_id: string;
  propuesta_id: string | null;
  correlacion_id: string;
  actor: Actor;
  accion: AccionAuditoria;
  de_estado: EstadoPropuesta | null;
  a_estado: EstadoPropuesta | null;
  motivos: CodigoMotivo[];
  comision?: Monto | null;
  payload: Record<string, unknown>;
  explicacion: {
    para_padre: string;
    para_nino: string;
    origen_texto: "llm" | "plantilla";
  } | null;
  hash_previo: HashSha256 | null;
  hash: HashSha256;
}

export type MotivoRechazoProveedor =
  | "fondos_insuficientes_proveedor"
  | "cuenta_bloqueada_proveedor"
  | "operacion_invalida"
  | "limite_proveedor"
  | "sin_permiso_proveedor"
  | "aprobacion_proveedor_rechazada"
  | "aprobacion_proveedor_vencida";

export type CausaPendienteProveedor = "liquidacion" | "aprobacion_titular";
export type CausaIncertidumbreProveedor =
  | "timeout"
  | "conexion_cortada"
  | "respuesta_ilegible"
  | "error_5xx";

export interface SolicitudEjecucion {
  schema_version: "1.1.0";
  tipo_mensaje: "solicitud_ejecucion";
  operacion: "transferir" | "pagar_comercio";
  fase: "cotizar" | "confirmar";
  referencia_proveedor?: string;
  clave_idempotencia: string;
  referencia_externa: string;
  propuesta_id: string;
  billetera_id: string;
  monto: Monto;
  comercio?: {
    id?: string;
    nombre: string;
  };
  contraparte?: {
    contacto_id: string;
    nombre?: string;
  };
  intento: number;
  plazo_ms: number;
  solicitada_en: TimestampUtc;
}

export interface CotizacionEjecucion {
  schema_version: "1.1.0";
  tipo_mensaje: "cotizacion";
  clave_idempotencia: string;
  propuesta_id: string;
  referencia_proveedor: string;
  monto: Monto;
  comision: Monto | null;
  debits: Monto[];
  expira_en: TimestampUtc;
  recibido_en: TimestampUtc;
}

export interface ResultadoEjecucion {
  schema_version: "1.1.0";
  tipo_mensaje: "resultado_ejecucion";
  clave_idempotencia: string;
  propuesta_id: string;
  resultado: "confirmado" | "rechazado" | "incierto" | "pendiente_proveedor";
  referencia_proveedor: string | null;
  motivo_rechazo: MotivoRechazoProveedor | null;
  causa_pendiente?: CausaPendienteProveedor | null;
  expira_en?: TimestampUtc | null;
  comision?: Monto | null;
  causa_incertidumbre: CausaIncertidumbreProveedor | null;
  reintentable: boolean;
  recibido_en: TimestampUtc;
}

export interface ConsultaReferencia {
  schema_version: "1.1.0";
  tipo_mensaje: "consulta_referencia";
  operacion: "consultar_operacion";
  referencia_externa: string;
  referencia_proveedor?: string | null;
  billetera_id: string;
  desde: TimestampUtc;
  plazo_ms: number;
}

export interface RespuestaConsulta {
  schema_version: "1.1.0";
  tipo_mensaje: "respuesta_consulta";
  referencia_externa: string;
  hallazgo:
    | "encontrada_confirmada"
    | "encontrada_rechazada"
    | "encontrada_pendiente"
    | "no_encontrada"
    | "consulta_fallida";
  motivo_rechazo?: MotivoRechazoProveedor | null;
  expira_en?: TimestampUtc | null;
  comision?: Monto | null;
  referencia_proveedor: string | null;
  monto: Monto | null;
  consultado_en: TimestampUtc;
}

export interface SolicitudTarjeta {
  schema_version: "1.1.0";
  tipo_mensaje: "solicitud_tarjeta";
  operacion: "gestionar_tarjeta";
  clave_idempotencia: string;
  billetera_id: string;
  accion: "emitir_virtual" | "congelar" | "descongelar";
  motivo: "riesgo_alto" | "pedido_titular" | "alta_billetera";
  solicitada_en: TimestampUtc;
}

export interface ResultadoTarjeta {
  schema_version: "1.1.0";
  tipo_mensaje: "resultado_tarjeta";
  clave_idempotencia: string;
  billetera_id: string;
  resultado: "aplicado" | "ya_aplicado" | "rechazado" | "incierto";
  estado_tarjeta: "activa" | "congelada" | "desconocido";
  reintentable: boolean;
  recibido_en: TimestampUtc;
}

export type MensajeEjecucion =
  | SolicitudEjecucion
  | CotizacionEjecucion
  | ResultadoEjecucion
  | ConsultaReferencia
  | RespuestaConsulta
  | SolicitudTarjeta
  | ResultadoTarjeta;

export interface PomboOutput {
  decision_sugerida:
    | "PERMITIR"
    | "PEDIR_APROBACION"
    | "BLOQUEAR"
    | "PEDIR_DATOS"
    | "INFORMATIVA"
    | "RECHAZAR_FUERA_DE_ALCANCE";
  propuesta: {
    monto: number;
    comercio: string | null;
    categoria: Categoria;
    concepto: string;
    tipo?: "compra" | "suscripcion" | "transferencia_p2p";
    recurrente?: boolean;
    contraparte?: {
      contacto_id: string;
      nombre?: string;
    };
  } | null;
  mensaje_nino: string | null;
  mensaje_padre: string | null;
  alerta_riesgo: {
    es_sospechoso: boolean;
    score: number;
    motivo: string;
  };
  datos_faltantes: string[];
}
