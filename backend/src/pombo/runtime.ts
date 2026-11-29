import type { PomboOutput } from "../contracts/types.ts";
import { PomboOutputInvalidError, PomboProviderError } from "./errors.ts";
import { GeminiAdapter, type PomboEntryValidator } from "./gemini-adapter.ts";
import { MockFallbackAdapter, type MotivoRespaldo } from "./mock-fallback-adapter.ts";
import type { PomboProvider, PomboReadOnlyContext } from "./ports.ts";

/**
 * Runtime del agente Pombo (BK-36): coordina al proveedor principal (Gemini)
 * con el respaldo determinista (MockFallbackAdapter) y valida toda salida
 * contra el esquema único PomboOutput.
 *
 * Aislamiento (test architecture-isolation): pombo/ no puede alcanzar config/,
 * contracts/registry.ts, belo/, orchestrator/ ni db/ en el grafo de
 * dependencias. Por eso el runtime no importa la config ni el ContractRegistry:
 * recibe una config mínima propia (PomboRuntimeConfig) y un validador
 * (PomboOutputValidator) inyectados por quien lo construye (el servidor, que sí
 * puede ver esas capas). Solo importa contracts/types.ts, que no importa nada.
 *
 * Reglas del ticket que implementa:
 *  - Gemini es el proveedor principal de la demo.
 *  - El mock responde SOLO ante cuota agotada, tiempo de espera, caída, red,
 *    error 5xx/4xx o salida inválida.
 *  - Con forceMock, o sin credenciales/modelo, se usa el mock desde el inicio,
 *    sin tocar la red (cubre pruebas y CI sin red ni secretos).
 *  - La salida válida e inválida se valida contra pombo-output; se rechazan
 *    campos extra (lo garantiza additionalProperties:false del esquema).
 *  - Una salida inválida no produce propuesta para el motor: se usa el respaldo.
 *  - decision_sugerida queda como dato auditable; el runtime no toma decisiones
 *    de negocio con ella.
 */

/** De dónde salió la respuesta final que se entrega al orquestador. */
export type OrigenRespuesta = "gemini" | "mock";

/**
 * Validador de salida inyectado. Lo satisface ContractRegistry.validate sin que
 * pombo/ tenga que importar el registry (que vive sobre config/). El servidor
 * pasa `(payload) => registry.validate("pombo-output", payload)`.
 */
export interface PomboOutputValidator {
  (payload: unknown): { valid: boolean; errors: ReadonlyArray<{ instancePath?: string; message?: string }> };
}

/** Subconjunto de la configuración que el runtime necesita (sin importar config/). */
export interface PomboRuntimeConfig {
  readonly pomboProvider: "mock" | "gemini";
  readonly pomboModel: string | null;
  readonly pomboTimeoutMs: number;
  readonly pomboForceMock: boolean;
}

export interface PomboTurnResult {
  readonly salida: PomboOutput;
  readonly origen: OrigenRespuesta;
  /** Presente solo cuando se usó el respaldo: por qué se recurrió a él. */
  readonly motivoRespaldo?: MotivoRespaldo;
  /** Código del error del proveedor que activó el respaldo, para auditoría. */
  readonly causaProveedor?: string;
}

export interface PomboRuntimeDeps {
  /** Valida PomboOutput contra el esquema. Obligatorio. */
  readonly validarSalida: PomboOutputValidator;
  /** Valida la entrada proyectada por tarea antes de llamar a Gemini. */
  readonly validarEntrada?: PomboEntryValidator;
  /** API key de Gemini (desde el secreto del backend). */
  readonly apiKey?: string | null;
  /** Ruta absoluta del respaldo, cuando el mock por defecto no la resuelve. */
  readonly repoRoot?: string;
  /** Reemplaza el proveedor principal en pruebas (evita red). */
  readonly geminiProvider?: PomboProvider;
  /** Reemplaza el respaldo en pruebas. */
  readonly mockProvider?: MockFallbackAdapter;
}

export class PomboRuntime {
  private readonly config: PomboRuntimeConfig;
  private readonly validarSalida: PomboOutputValidator;
  private readonly mock: MockFallbackAdapter;
  private readonly gemini: PomboProvider | null;

  constructor(config: PomboRuntimeConfig, deps: PomboRuntimeDeps) {
    this.config = config;
    this.validarSalida = deps.validarSalida;
    this.mock = deps.mockProvider ?? new MockFallbackAdapter(deps.repoRoot);
    this.gemini = this.resolverGemini(deps);
  }

  /**
   * Decide el proveedor principal al construir el runtime. Devuelve null cuando
   * no se debe llamar a Gemini (mock forzado, proveedor no gemini, o faltan
   * credenciales/modelo). En esos casos el runtime trabaja solo con el respaldo.
   */
  private resolverGemini(deps: PomboRuntimeDeps): PomboProvider | null {
    if (deps.geminiProvider) {
      return deps.geminiProvider;
    }
    if (this.config.pomboForceMock || this.config.pomboProvider !== "gemini") {
      return null;
    }
    const apiKey = deps.apiKey ?? process.env.GEMINI_API_KEY ?? null;
    if (!apiKey || !this.config.pomboModel) {
      // Sin secreto o sin modelo: no se intenta la red; se usa el respaldo.
      return null;
    }
    // Observación de revisión: al construir el proveedor real de Gemini, la
    // validación de entrada es obligatoria, para que no se omita en silencio
    // desde otro punto de entrada que arme el runtime sin inyectarla.
    if (!deps.validarEntrada) {
      throw new Error(
        "PomboRuntime con Gemini exige deps.validarEntrada para validar la entrada antes de la llamada."
      );
    }
    return new GeminiAdapter({
      apiKey,
      model: this.config.pomboModel,
      timeoutMs: this.config.pomboTimeoutMs,
      validarEntrada: deps.validarEntrada,
    });
  }

  /** True si este runtime intentará llamar a Gemini antes del respaldo. */
  public get usaraGemini(): boolean {
    return this.gemini !== null;
  }

  /**
   * Procesa un turno de Pombo. Intenta Gemini (si está configurado), valida su
   * salida, y ante cualquier fallo del proveedor o salida inválida cae al
   * respaldo determinista, también validado antes de entregarse.
   */
  public async procesarTurno(contexto: PomboReadOnlyContext): Promise<PomboTurnResult> {
    if (!this.gemini) {
      return this.responderConRespaldo(contexto, "no_disponible");
    }

    let salidaCruda: PomboOutput;
    try {
      salidaCruda = await this.gemini.generarSalida(contexto);
    } catch (error) {
      if (error instanceof PomboProviderError) {
        // Una entrada mal formada (p. ej. turno_id inválido, >10 turnos) es un
        // error del backend, no del niño: se usa la situación no_disponible, no
        // salida_invalida (que el README reserva para la salida y que invitaría
        // al niño a reintentar en vano). La causa propia queda para auditoría.
        if (error.causa === "entrada_invalida") {
          return this.responderConRespaldo(contexto, "no_disponible", "POMBO_INPUT_INVALID");
        }
        return this.responderConRespaldo(contexto, "no_disponible", error.code);
      }
      throw error;
    }

    const validacion = this.validarSalida(salidaCruda);
    if (!validacion.valid) {
      // Salida inválida: no se produce propuesta para el motor; se usa respaldo.
      return this.responderConRespaldo(contexto, "salida_invalida", "POMBO_OUTPUT_INVALID");
    }

    return { salida: salidaCruda, origen: "gemini" };
  }

  /**
   * Arma la respuesta de respaldo para el motivo dado y la valida contra el
   * esquema antes de entregarla. Si el propio respaldo resultara inválido, es un
   * fallo terminal del turno: se lanza PomboOutputInvalidError (nunca se entrega
   * una salida no conforme al motor).
   */
  private responderConRespaldo(
    contexto: PomboReadOnlyContext,
    motivo: MotivoRespaldo,
    causaProveedor?: string
  ): PomboTurnResult {
    const salida = this.mock.generarRespaldo(contexto, motivo);
    const validacion = this.validarSalida(salida);
    if (!validacion.valid) {
      throw new PomboOutputInvalidError(
        "El respaldo determinista produjo una salida que no cumple PomboOutput.",
        validacion.errors.map((e) => `${e.instancePath || "/"} ${e.message ?? "inválido"}`)
      );
    }
    return { salida, origen: "mock", motivoRespaldo: motivo, causaProveedor };
  }
}
