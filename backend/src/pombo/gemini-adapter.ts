import type { PomboOutput } from "../contracts/types.ts";
import { PomboProviderError } from "./errors.ts";
import type { PomboProvider, PomboReadOnlyContext } from "./ports.ts";

/**
 * GeminiAdapter (BK-36): proveedor principal de Pombo contra Google AI Studio.
 *
 * Usa la API REST de Gemini (generativelanguage.googleapis.com, endpoint
 * generateContent) con `fetch` nativo de Node 24 — sin SDK ni dependencias
 * nuevas. El identificador de modelo se confirma contra la documentación
 * oficial y se inyecta por configuración (POMBO_MODEL), no se fija en código.
 *
 * Límites que impone el ticket y que este adaptador respeta:
 *  - La API key se lee del entorno y nunca se registra ni se incluye en errores.
 *  - Pide salida JSON (responseMimeType=application/json) para validarla luego
 *    contra el esquema PomboOutput en el runtime.
 *  - Corta por tiempo de espera con AbortController (POMBO_TIMEOUT_MS).
 *  - No declara herramientas (tools) ni usa MCP: solo genera texto.
 *  - No interpreta ni valida el esquema aquí; eso es responsabilidad del runtime.
 *    Este adaptador solo garantiza "un objeto JSON del modelo o un error tipado".
 */

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

export interface GeminiAdapterOptions {
  /** API key del proyecto. Se toma del entorno; nunca se registra. */
  readonly apiKey: string;
  /** Id de modelo confirmado en la doc oficial (p. ej. "gemini-2.5-flash"). */
  readonly model: string;
  /** Tiempo máximo de espera por la respuesta HTTP, en ms. */
  readonly timeoutMs: number;
  /** Inyectable en pruebas; por defecto el fetch global de Node. */
  readonly fetchFn?: typeof fetch;
  /** Base de la API; se sobreescribe solo en pruebas. */
  readonly apiBase?: string;
}

/** Forma mínima de la respuesta de generateContent que nos interesa leer. */
interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
}

export class GeminiAdapter implements PomboProvider {
  public readonly providerName = "gemini" as const;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly apiBase: string;

  constructor(options: GeminiAdapterOptions) {
    if (!options.apiKey) {
      throw new PomboProviderError(
        "configuracion",
        "GeminiAdapter requiere una API key (desde el entorno/secreto del backend)."
      );
    }
    if (!options.model) {
      throw new PomboProviderError(
        "configuracion",
        "GeminiAdapter requiere POMBO_MODEL con un id de modelo confirmado."
      );
    }
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.fetchFn = options.fetchFn ?? fetch;
    this.apiBase = options.apiBase ?? API_BASE;
  }

  public async generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput> {
    const texto = await this.llamarModelo(contexto);
    return this.parsearJson(texto);
  }

  /**
   * Llama al endpoint generateContent y devuelve el texto JSON crudo del modelo.
   * Traduce toda falla a un PomboProviderError con causa tipada para que el
   * runtime decida el respaldo. Nunca incluye la API key en los mensajes.
   */
  private async llamarModelo(contexto: PomboReadOnlyContext): Promise<string> {
    const url = `${this.apiBase}/models/${encodeURIComponent(this.model)}:generateContent`;
    const cuerpo = this.construirPeticion(contexto);
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), this.timeoutMs);

    let respuesta: Response;
    try {
      respuesta = await this.fetchFn(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // La key viaja en el header, nunca en la URL ni en logs.
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify(cuerpo),
        signal: controlador.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new PomboProviderError(
          "tiempo_de_espera",
          `Gemini superó el tiempo de espera de ${this.timeoutMs} ms.`
        );
      }
      throw new PomboProviderError("red", "No se pudo contactar a Gemini (fallo de red).");
    } finally {
      clearTimeout(temporizador);
    }

    if (!respuesta.ok) {
      throw this.errorDesdeHttp(respuesta.status);
    }

    let payload: GeminiGenerateContentResponse;
    try {
      payload = (await respuesta.json()) as GeminiGenerateContentResponse;
    } catch {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "La respuesta de Gemini no fue JSON válido."
      );
    }

    const texto = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof texto !== "string" || texto.trim().length === 0) {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "La respuesta de Gemini no contenía texto de modelo utilizable."
      );
    }
    return texto;
  }

  /** Convierte el código HTTP del proveedor en una causa de respaldo tipada. */
  private errorDesdeHttp(status: number): PomboProviderError {
    if (status === 429) {
      return new PomboProviderError("cuota_agotada", "Gemini devolvió 429 (cuota agotada).", status);
    }
    if (status >= 500) {
      return new PomboProviderError("error_5xx", `Gemini devolvió un error ${status}.`, status);
    }
    return new PomboProviderError("error_4xx", `Gemini devolvió un error ${status}.`, status);
  }

  private parsearJson(texto: string): PomboOutput {
    try {
      // El runtime valida el esquema; aquí solo garantizamos JSON parseable.
      return JSON.parse(texto) as PomboOutput;
    } catch {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "El texto devuelto por Gemini no es JSON parseable."
      );
    }
  }

  /**
   * Arma el cuerpo de generateContent: instrucción de sistema con el contrato
   * de salida, el contexto de solo lectura del turno como entrada del usuario y
   * la configuración para forzar salida JSON. Sin `tools`: Gemini no tiene
   * capacidades de negocio ni de escritura.
   */
  private construirPeticion(contexto: PomboReadOnlyContext): Record<string, unknown> {
    const instruccionSistema =
      "Eres Pombo, asistente de Belo Kids. Responde únicamente con un objeto JSON que cumpla el " +
      "contrato PomboOutput v1 (decision_sugerida, propuesta, mensaje_nino, mensaje_padre, " +
      "alerta_riesgo, datos_faltantes). No agregues texto fuera del JSON ni campos adicionales.";

    return {
      systemInstruction: {
        parts: [{ text: instruccionSistema }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: JSON.stringify(contexto) }],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
      },
    };
  }
}
