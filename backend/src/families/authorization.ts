export type RolSesion = "padre" | "cotutor" | "hijo" | "pombo";

export type PermisoCotutor = "aprobaciones.decidir" | "billetera.congelar" | "reglas.editar";

export interface ActorSession {
  readonly usuario_id: string;
  readonly familia_id: string;
  readonly rol: RolSesion;
  readonly permisos: ReadonlyArray<string>;
}

export type CodigoErrorDominio =
  | "validacion_esquema"
  | "no_autenticado"
  | "sin_permiso"
  | "billetera_no_encontrada"
  | "propuesta_no_encontrada"
  | "tyc_no_aceptados"
  | "tyc_version_superada"
  | "cotutor_limite_excedido"
  | "billetera_congelada"
  | "saldo_cambiado"
  | "saldo_insuficiente"
  | "idempotency_key_requerida"
  | "idempotency_key_reuse"
  | "hash_no_coincide"
  | "propuesta_en_proceso"
  | "ya_decidida"
  | "aprobacion_expirada"
  | "proveedor_no_disponible"
  | "pombo_no_disponible"
  | "rate_limited"
  | "error_interno";

export interface ErrorEnvelope {
  error: {
    codigo: CodigoErrorDominio;
    mensaje: string;
    reintentable: boolean;
    detalle?: Record<string, unknown>;
  };
}

export class DomainError extends Error {
  public readonly codigo: CodigoErrorDominio;
  public readonly httpStatus: number;
  public readonly reintentable: boolean;
  public readonly detalle?: Record<string, unknown>;

  constructor(params: {
    codigo: CodigoErrorDominio;
    httpStatus: number;
    mensaje: string;
    reintentable?: boolean;
    detalle?: Record<string, unknown>;
  }) {
    super(params.mensaje);
    this.name = "DomainError";
    this.codigo = params.codigo;
    this.httpStatus = params.httpStatus;
    this.reintentable = params.reintentable ?? false;
    this.detalle = params.detalle;
  }

  public toEnvelope(): ErrorEnvelope {
    return {
      error: {
        codigo: this.codigo,
        mensaje: this.message,
        reintentable: this.reintentable,
        ...(this.detalle ? { detalle: this.detalle } : {}),
      },
    };
  }
}

/**
 * Garantiza aislamiento multi-familia: si el recurso pertenece a otra familia,
 * responde 404 billetera_no_encontrada para no filtrar su existencia (04-contratos.md §3).
 */
export function assertSameFamilyOrNotFound(
  actor: ActorSession,
  targetFamiliaId: string,
  billeteraId?: string
): void {
  if (actor.familia_id !== targetFamiliaId) {
    throw new DomainError({
      codigo: "billetera_no_encontrada",
      httpStatus: 404,
      mensaje: "La billetera solicitada no existe o no pertenece a tu familia.",
      ...(billeteraId ? { detalle: { billetera_id: billeteraId } } : {}),
    });
  }
}

export function assertIsTitular(actor: ActorSession, accionDescripcion: string): void {
  if (actor.rol !== "padre") {
    throw new DomainError({
      codigo: "sin_permiso",
      httpStatus: 403,
      mensaje: `Solo el adulto titular (padre) puede ${accionDescripcion}.`,
    });
  }
}

export function assertCanEditPolicy(actor: ActorSession): {
  tipo: "padre" | "cotutor";
  id: string;
} {
  if (actor.rol === "padre") {
    return { tipo: "padre", id: actor.usuario_id };
  }
  if (
    actor.rol === "cotutor" &&
    (actor.permisos.includes("reglas.editar") || actor.permisos.includes("*"))
  ) {
    return { tipo: "cotutor", id: actor.usuario_id };
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje:
      "Solo el titular o un cotutor con permiso 'reglas.editar' puede guardar o modificar reglas.",
  });
}

export function assertCanDecideApproval(actor: ActorSession): {
  tipo: "padre" | "cotutor";
  id: string;
} {
  if (actor.rol === "padre") {
    return { tipo: "padre", id: actor.usuario_id };
  }
  if (
    actor.rol === "cotutor" &&
    (actor.permisos.includes("aprobaciones.decidir") || actor.permisos.includes("*"))
  ) {
    return { tipo: "cotutor", id: actor.usuario_id };
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje:
      "Solo el titular o un cotutor con permiso 'aprobaciones.decidir' puede aprobar o rechazar solicitudes.",
  });
}

export function assertCanFreezeWallet(actor: ActorSession): void {
  if (actor.rol === "padre" || actor.rol === "cotutor") {
    return;
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "Solo el titular o el cotutor pueden congelar una billetera.",
  });
}

/** OQ-8: Solo el titular puede descongelar una billetera congelada. */
export function assertCanUnfreezeWallet(actor: ActorSession): void {
  if (actor.rol === "padre") {
    return;
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "Solo el adulto titular puede descongelar la billetera (OQ-8).",
  });
}

export function assertCanReadWalletAndMovements(
  actor: ActorSession,
  walletFamiliaId: string,
  walletHijoUsuarioId: string,
  billeteraId: string
): void {
  assertSameFamilyOrNotFound(actor, walletFamiliaId, billeteraId);

  if (actor.rol === "padre" || actor.rol === "cotutor") {
    return;
  }

  if (actor.rol === "hijo" && actor.usuario_id === walletHijoUsuarioId) {
    return;
  }

  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "Un perfil Kids solo puede consultar su propia billetera y sus propios movimientos.",
  });
}

/**
 * Matriz de 01-arquitectura §5 ("Pedir una compra o ahorro"): Titular (Sí), Cotutor (No),
 * Hijo (solo en su billetera).
 */
export function assertCanMoveSavings(
  actor: ActorSession,
  walletFamiliaId: string,
  walletHijoUsuarioId: string,
  billeteraId: string
): void {
  assertSameFamilyOrNotFound(actor, walletFamiliaId, billeteraId);

  if (actor.rol === "padre") {
    return;
  }

  if (actor.rol === "hijo" && actor.usuario_id === walletHijoUsuarioId) {
    return;
  }

  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "Solo el titular o el perfil Kids dueño de la billetera pueden separar ahorro para una meta.",
  });
}

/**
 * Matriz de BK-20 en BK-9:
 * - Extractos mensuales: Titular (Sí), Co-tutor (Sí), Hijo (No).
 */
export function assertCanDownloadMonthlyStatement(
  actor: ActorSession,
  walletFamiliaId: string,
  billeteraId: string
): void {
  assertSameFamilyOrNotFound(actor, walletFamiliaId, billeteraId);
  if (actor.rol === "padre" || actor.rol === "cotutor") {
    return;
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "El perfil Kids no tiene permiso para descargar extractos mensuales.",
  });
}

/**
 * Matriz de BK-20 en BK-9:
 * - Reporte anual fiscal: Titular (Sí), Co-tutor (No), Hijo (No).
 */
export function assertCanDownloadAnnualTaxReport(
  actor: ActorSession,
  walletFamiliaId: string,
  billeteraId: string
): void {
  assertSameFamilyOrNotFound(actor, walletFamiliaId, billeteraId);
  if (actor.rol === "padre") {
    return;
  }
  throw new DomainError({
    codigo: "sin_permiso",
    httpStatus: 403,
    mensaje: "Solo el adulto titular puede descargar el reporte anual fiscal.",
  });
}
