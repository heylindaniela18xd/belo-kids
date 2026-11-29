import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PomboOutput } from "../contracts/types.ts";
import { PomboProviderError } from "./errors.ts";
import type {
  ExplicacionContexto,
  InterpretacionContexto,
  PomboProvider,
  PomboReadOnlyContext,
} from "./ports.ts";

/**
 * GeminiAdapter (BK-36): proveedor principal de Pombo contra Google AI Studio.
 *
 * Usa la API REST de Gemini (generativelanguage.googleapis.com, endpoint
 * generateContent) con `fetch` nativo de Node 24 — sin SDK ni dependencias
 * nuevas. El id de modelo se confirma en la doc oficial y se inyecta por
 * configuración (POMBO_MODEL), no se fija en código.
 *
 * Respeta el contrato de prompts v1 (prompts/pombo/v1/README.md):
 *  - El prompt de sistema se arma uniendo base + edad + tarea.
 *  - El mensaje de usuario lleva solo la entrada proyectada y permitida por
 *    tarea dentro de <entrada>. NUNCA se envían identificadores, hashes,
 *    puntaje/señales de riesgo ni motivos[].detalle (Pombo está fuera de la
 *    frontera de confianza).
 * Y los límites del ticket:
 *  - La API key se lee del entorno y nunca se registra ni va en errores.
 *  - Pide salida JSON (responseMimeType=application/json).
 *  - Corta por tiempo de espera con AbortController que sigue activo hasta
 *    terminar de leer el cuerpo.
 *  - No declara herramientas (tools) ni usa MCP.
 */

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const SCHEMA_VERSION_ENTRADA = "1.0.0";

export interface GeminiAdapterOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly timeoutMs: number;
  /** Ruta de prompts/pombo/v1; se resuelve desde el repo si se omite. */
  readonly promptsDir?: string;
  /**
   * Valida la entrada proyectada contra el esquema de la tarea ANTES del fetch.
   * El README exige rechazar entradas fuera de esquema antes de llamar a Pombo.
   * Inyectado desde el servidor (ContractRegistry.validateEntry) para no romper
   * el aislamiento de pombo/. Si se omite, no se valida (p. ej. pruebas que no
   * ejercitan esta ruta).
   */
  readonly validarEntrada?: PomboEntryValidator;
  readonly fetchFn?: typeof fetch;
  readonly apiBase?: string;
}

/** Valida la entrada proyectada de una tarea. Lo satisface ContractRegistry.validateEntry. */
export interface PomboEntryValidator {
  (
    tarea: "interpretacion" | "explicacion",
    entrada: unknown
  ): { valid: boolean; errors: ReadonlyArray<{ instancePath?: string; message?: string }> };
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
}

function resolverPromptsDir(): string {
  let actual = path.resolve(import.meta.dirname);
  for (let i = 0; i < 6; i += 1) {
    const candidato = path.join(actual, "prompts", "pombo", "v1");
    if (existsSync(candidato)) {
      return candidato;
    }
    const padre = path.dirname(actual);
    if (padre === actual) break;
    actual = padre;
  }
  return path.resolve(import.meta.dirname, "..", "..", "..", "prompts", "pombo", "v1");
}

export class GeminiAdapter implements PomboProvider {
  public readonly providerName = "gemini" as const;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly promptsDir: string;
  private readonly validarEntrada?: PomboEntryValidator;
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
    this.promptsDir = options.promptsDir ?? resolverPromptsDir();
    this.validarEntrada = options.validarEntrada;
    this.fetchFn = options.fetchFn ?? fetch;
    this.apiBase = options.apiBase ?? API_BASE;
  }

  public async generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput> {
    const texto = await this.llamarModelo(contexto);
    return this.parsearJson(texto);
  }

  /**
   * Arma el prompt de sistema uniendo base + edad + tarea, como exige el README.
   */
  private armarSystemPrompt(contexto: PomboReadOnlyContext): string {
    const leer = (rel: string): string => readFileSync(path.join(this.promptsDir, rel), "utf8").trim();
    try {
      return [
        leer("base/instruccion-base.md"),
        leer(`edades/${contexto.etapa_pombo}.md`),
        leer(`tareas/${contexto.tarea}.md`),
      ].join("\n\n");
    } catch {
      throw new PomboProviderError(
        "configuracion",
        "No se pudieron cargar las plantillas de prompts/pombo/v1 (base/edad/tarea)."
      );
    }
  }

  /**
   * Proyecta el contexto a la entrada permitida por tarea. Solo copia los campos
   * de los esquemas de entrada; nunca incluye datos fuera de la frontera.
   */
  private proyectarEntrada(contexto: PomboReadOnlyContext): Record<string, unknown> {
    return contexto.tarea === "interpretacion"
      ? this.entradaInterpretacion(contexto)
      : this.entradaExplicacion(contexto);
  }

  private entradaInterpretacion(c: InterpretacionContexto): Record<string, unknown> {
    const entrada: Record<string, unknown> = {
      schema_version: SCHEMA_VERSION_ENTRADA,
      turno_id: c.turno_id,
      etapa_pombo: c.etapa_pombo,
      nino: { nombre: c.nino.nombre, edad: c.nino.edad },
      billetera: {
        moneda: c.billetera.moneda,
        ...(c.billetera.valor_hormiguita !== undefined
          ? { valor_hormiguita: c.billetera.valor_hormiguita }
          : {}),
      },
      mensaje_nino: c.mensaje_nino,
    };
    if (c.historial) entrada.historial = c.historial.map((h) => ({ rol: h.rol, texto: h.texto }));
    if (c.contactos_conocidos) {
      entrada.contactos_conocidos = c.contactos_conocidos.map((k) => ({
        contacto_id: k.contacto_id,
        nombre: k.nombre,
      }));
    }
    if (c.estado_ultimo_pedido) entrada.estado_ultimo_pedido = c.estado_ultimo_pedido;
    return entrada;
  }

  private entradaExplicacion(c: ExplicacionContexto): Record<string, unknown> {
    const propuesta: Record<string, unknown> = {
      tipo: c.propuesta.tipo,
      categoria: c.propuesta.categoria,
      recurrente: c.propuesta.recurrente,
      monto: c.propuesta.monto,
    };
    if (c.propuesta.comercio) propuesta.comercio = { nombre: c.propuesta.comercio.nombre };
    if (c.propuesta.contraparte) propuesta.contraparte = { nombre: c.propuesta.contraparte.nombre };

    const entrada: Record<string, unknown> = {
      schema_version: SCHEMA_VERSION_ENTRADA,
      etapa_pombo: c.etapa_pombo,
      nino: { nombre: c.nino.nombre, edad: c.nino.edad },
      propuesta,
      estado_propuesta: c.estado_propuesta,
      decision: {
        resultado_final: c.decision.resultado_final,
        momento: c.decision.momento,
        // Solo codigo y clase: nunca motivos[].detalle.
        motivos: c.decision.motivos.map((m) => ({ codigo: m.codigo, clase: m.clase })),
        acciones: [...c.decision.acciones],
        ...(c.decision.ttl_aprobacion_segundos !== undefined
          ? { ttl_aprobacion_segundos: c.decision.ttl_aprobacion_segundos }
          : {}),
      },
      textos: { ...c.textos },
    };
    if (c.tutor) entrada.tutor = { tratamiento: c.tutor.tratamiento };
    if (c.saldo) entrada.saldo = { estado_billetera: c.saldo.estado_billetera, disponible: c.saldo.disponible };
    return entrada;
  }

  private construirPeticion(
    contexto: PomboReadOnlyContext,
    entrada: Record<string, unknown>
  ): Record<string, unknown> {
    return {
      systemInstruction: { parts: [{ text: this.armarSystemPrompt(contexto) }] },
      contents: [
        {
          role: "user",
          parts: [{ text: `<entrada>${JSON.stringify(entrada)}</entrada>` }],
        },
      ],
      generationConfig: { responseMimeType: "application/json" },
    };
  }

  /**
   * Llama a generateContent y devuelve el texto JSON crudo del modelo. El
   * AbortController sigue activo hasta terminar de leer el cuerpo, de modo que
   * un cuerpo que no cierra también activa el respaldo por tiempo_de_espera.
   */
  private async llamarModelo(contexto: PomboReadOnlyContext): Promise<string> {
    const url = `${this.apiBase}/models/${encodeURIComponent(this.model)}:generateContent`;
    const entrada = this.proyectarEntrada(contexto);

    // README: las entradas se validan contra el esquema ANTES de llamar a Pombo.
    // Si no cumple, no se hace el fetch; el runtime cae al respaldo determinista.
    if (this.validarEntrada) {
      const validacion = this.validarEntrada(contexto.tarea, entrada);
      if (!validacion.valid) {
        const detalle = validacion.errors
          .slice(0, 3)
          .map((e) => `${e.instancePath || "/"} ${e.message ?? "inválido"}`)
          .join("; ");
        throw new PomboProviderError(
          "entrada_invalida",
          `La entrada de ${contexto.tarea} no cumple su esquema; no se llama a Gemini. ${detalle}`
        );
      }
    }

    const cuerpo = this.construirPeticion(contexto, entrada);
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), this.timeoutMs);

    try {
      let respuesta: Response;
      try {
        respuesta = await this.fetchFn(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": this.apiKey,
          },
          body: JSON.stringify(cuerpo),
          signal: controlador.signal,
        });
      } catch (error) {
        throw this.errorDesdeExcepcion(error);
      }

      if (!respuesta.ok) {
        throw this.errorDesdeHttp(respuesta.status);
      }

      let payload: unknown;
      try {
        payload = await respuesta.json();
      } catch (error) {
        // Un abort durante la lectura del cuerpo cuenta como tiempo de espera.
        throw this.errorDesdeExcepcion(error, "respuesta_ilegible");
      }

      return this.extraerTexto(payload);
    } finally {
      clearTimeout(temporizador);
    }
  }

  /** Traduce una excepción de fetch/lectura a una causa tipada. */
  private errorDesdeExcepcion(
    error: unknown,
    porDefecto: "red" | "respuesta_ilegible" = "red"
  ): PomboProviderError {
    if (error instanceof Error && error.name === "AbortError") {
      return new PomboProviderError(
        "tiempo_de_espera",
        `Gemini superó el tiempo de espera de ${this.timeoutMs} ms.`
      );
    }
    if (porDefecto === "respuesta_ilegible") {
      return new PomboProviderError("respuesta_ilegible", "La respuesta de Gemini no fue JSON válido.");
    }
    return new PomboProviderError("red", "No se pudo contactar a Gemini (fallo de red).");
  }

  /** Lee el texto del modelo validando la forma del envelope (finding: JSON inesperado). */
  private extraerTexto(payload: unknown): string {
    if (typeof payload !== "object" || payload === null) {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "La respuesta de Gemini no es un objeto JSON esperado."
      );
    }
    const envelope = payload as GeminiGenerateContentResponse;
    const texto = envelope.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof texto !== "string" || texto.trim().length === 0) {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "La respuesta de Gemini no contenía texto de modelo utilizable."
      );
    }
    return texto;
  }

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
      return JSON.parse(texto) as PomboOutput;
    } catch {
      throw new PomboProviderError(
        "respuesta_ilegible",
        "El texto devuelto por Gemini no es JSON parseable."
      );
    }
  }
}
