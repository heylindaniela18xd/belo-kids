/**
 * Errores controlados del runtime de Pombo (BK-36).
 *
 * Siguen el mismo patrón que `ConfigValidationError` (config/env.ts) y
 * `ExecutionGuardError` (orchestrator/ports.ts): un `code` estable que las
 * pruebas y el llamador pueden comparar sin depender del texto del mensaje.
 *
 * Toda falla del proveedor principal (Gemini) que deba activar el respaldo se
 * representa como `PomboProviderError` con una `causa` tipada. El runtime la
 * atrapa, registra la causa y responde con el MockFallbackAdapter.
 */

/** Por qué el proveedor principal no entregó una salida usable. */
export type CausaFalloProveedor =
  | "cuota_agotada" // 429 / RESOURCE_EXHAUSTED
  | "tiempo_de_espera" // superó POMBO_TIMEOUT_MS
  | "red" // fallo de conexión / fetch rechazado
  | "error_5xx" // 500..599 del proveedor
  | "error_4xx" // otro 4xx (p. ej. 400, 401, 403)
  | "respuesta_ilegible" // cuerpo no era JSON o faltaba el texto del modelo
  | "entrada_invalida" // la entrada proyectada no cumple su esquema; no se llama a Gemini
  | "configuracion"; // falta API key o modelo requerido

export class PomboProviderError extends Error {
  public readonly code: string;
  public readonly causa: CausaFalloProveedor;
  /** Código HTTP del proveedor, cuando aplica. Nunca incluye cuerpo ni credenciales. */
  public readonly httpStatus?: number;

  constructor(causa: CausaFalloProveedor, message: string, httpStatus?: number) {
    super(message);
    this.name = "PomboProviderError";
    this.code = `POMBO_PROVIDER_${causa.toUpperCase()}`;
    this.causa = causa;
    this.httpStatus = httpStatus;
  }
}

/**
 * La salida (de Gemini o del mock) no cumple el esquema PomboOutput, o el
 * respaldo no pudo armar una respuesta válida. Es un fallo terminal del turno:
 * según BK-36, una salida inválida nunca produce propuesta para el motor.
 */
export class PomboOutputInvalidError extends Error {
  public readonly code = "POMBO_OUTPUT_INVALID";
  public readonly detalles: ReadonlyArray<string>;

  constructor(message: string, detalles: ReadonlyArray<string> = []) {
    super(message);
    this.name = "PomboOutputInvalidError";
    this.detalles = [...detalles];
  }
}
