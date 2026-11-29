import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PlantillaEdad, PomboOutput } from "../contracts/types.ts";
import type { PomboProvider, PomboReadOnlyContext } from "./ports.ts";

/**
 * Resuelve la raíz del repo subiendo desde este módulo hasta encontrar las
 * carpetas canónicas. Se define aquí, y no se importa de config/, porque pombo/
 * no puede alcanzar config/ en el grafo de dependencias (architecture-isolation).
 */
function resolverRaizRepo(moduleDir: string = import.meta.dirname): string {
  let actual = path.resolve(moduleDir);
  for (let i = 0; i < 6; i += 1) {
    if (
      existsSync(path.join(actual, "contracts", "v1")) &&
      existsSync(path.join(actual, "prompts", "pombo", "v1"))
    ) {
      return actual;
    }
    const padre = path.dirname(actual);
    if (padre === actual) {
      break;
    }
    actual = padre;
  }
  return path.resolve(moduleDir, "..", "..", "..");
}

/**
 * MockFallbackAdapter (BK-36): respaldo determinista local de Pombo.
 *
 * No usa red ni credenciales: construye un PomboOutput válido a partir de las
 * plantillas de prompts/pombo/v1/respaldo/respuestas-respaldo.json. Es el
 * proveedor que el runtime usa cuando POMBO_FORCE_MOCK=true, cuando no hay
 * credenciales/modelo, o cuando Gemini falla (cuota, timeout, red, 5xx o salida
 * inválida).
 *
 * Determinismo (criterio de aceptación BK-36): para el mismo contexto de turno,
 * siempre devuelve exactamente la misma salida. No lee reloj, azar ni estado
 * externo; solo el contexto de entrada y el archivo de plantillas, cargado una
 * vez en el constructor.
 */

/** Etapas del niño tal como las nombra el archivo de respaldo. */
type EtapaRespaldo = "cachorro" | "junior" | "urbano";

interface MensajesPorEtapa {
  readonly cachorro: string;
  readonly junior: string;
  readonly urbano: string;
}

interface BloqueRespaldo {
  readonly decision_sugerida: PomboOutput["decision_sugerida"];
  readonly mensaje_nino: MensajesPorEtapa;
  readonly mensaje_padre: string | null;
}

interface SituacionRespaldo {
  readonly interpretacion: BloqueRespaldo;
  readonly explicacion?: Record<string, BloqueRespaldo>;
}

interface ArchivoRespaldo {
  readonly completar_con: {
    readonly propuesta: null;
    readonly alerta_riesgo: PomboOutput["alerta_riesgo"];
    readonly datos_faltantes: string[];
  };
  readonly situaciones: {
    readonly no_disponible: SituacionRespaldo;
    readonly salida_invalida: SituacionRespaldo;
    readonly fuera_de_alcance: SituacionRespaldo;
  };
}

/** Por qué el runtime recurre al respaldo. Elige la "situación" del archivo. */
export type MotivoRespaldo = "no_disponible" | "salida_invalida" | "fuera_de_alcance";

/** Mapea la plantilla de edad de los contratos a la etapa que nombra el archivo. */
function etapaDesdePlantilla(plantilla: PlantillaEdad): EtapaRespaldo {
  switch (plantilla) {
    case "6_9":
      return "cachorro";
    case "10_13":
      return "junior";
    case "14_17":
      return "urbano";
    default: {
      // Exhaustividad: si se agrega una plantilla nueva, TypeScript marca aquí.
      const _nunca: never = plantilla;
      throw new Error(`Plantilla de edad no soportada por el respaldo: ${String(_nunca)}`);
    }
  }
}

export class MockFallbackAdapter implements PomboProvider {
  public readonly providerName = "mock" as const;
  private readonly data: ArchivoRespaldo;

  constructor(
    repoRoot: string = resolverRaizRepo(import.meta.dirname),
    respaldoPath?: string
  ) {
    const rutaArchivo =
      respaldoPath ??
      path.resolve(repoRoot, "prompts", "pombo", "v1", "respaldo", "respuestas-respaldo.json");
    this.data = JSON.parse(readFileSync(rutaArchivo, "utf8")) as ArchivoRespaldo;
  }

  /**
   * Implementa PomboProvider. Por defecto responde con la situación
   * "no_disponible", que es la que el runtime usa cuando Gemini no entregó una
   * salida usable. El runtime puede pedir otra situación con `generarRespaldo`.
   */
  public async generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput> {
    return this.generarRespaldo(contexto, "no_disponible");
  }

  /**
   * Construye el PomboOutput de respaldo para una situación concreta.
   * Síncrono en esencia; se expone como parte del provider asíncrono.
   */
  public generarRespaldo(
    contexto: PomboReadOnlyContext,
    motivo: MotivoRespaldo
  ): PomboOutput {
    const situacion = this.data.situaciones[motivo];
    const etapa = etapaDesdePlantilla(contexto.plantilla_edad);

    const bloque =
      contexto.tarea === "explicacion"
        ? this.bloqueExplicacion(situacion, contexto)
        : situacion.interpretacion;

    return {
      decision_sugerida: bloque.decision_sugerida,
      // El respaldo nunca propone una operación al motor (campo fijo del archivo).
      propuesta: this.data.completar_con.propuesta,
      mensaje_nino: bloque.mensaje_nino[etapa],
      mensaje_padre: bloque.mensaje_padre,
      alerta_riesgo: this.data.completar_con.alerta_riesgo,
      datos_faltantes: [...this.data.completar_con.datos_faltantes],
    };
  }

  /**
   * Elige el bloque de explicación a partir del resultado de la decisión que
   * trae el contexto. El archivo ofrece bloques PERMITIR, PEDIR_APROBACION,
   * BLOQUEAR y EN_CURSO; EN_CURSO es el texto neutro por defecto, que no afirma
   * ni niega el movimiento de dinero. Sin bloques de explicación (p. ej.
   * fuera_de_alcance) cae a interpretación.
   */
  private bloqueExplicacion(
    situacion: SituacionRespaldo,
    contexto: PomboReadOnlyContext
  ): BloqueRespaldo {
    const explicacion = situacion.explicacion;
    if (!explicacion) {
      return situacion.interpretacion;
    }

    const clave = this.claveExplicacionDesdeDecision(contexto.decision?.resultado_final);
    return explicacion[clave] ?? explicacion.EN_CURSO ?? situacion.interpretacion;
  }

  /**
   * Traduce el resultado final del motor a la clave de explicación del archivo.
   * Determinista: el mismo resultado siempre da la misma clave. Cualquier otro
   * caso (incluida la ausencia de decisión) usa el texto neutro EN_CURSO.
   */
  private claveExplicacionDesdeDecision(
    resultadoFinal: "PERMITIR" | "PEDIR_APROBACION" | "BLOQUEAR" | undefined
  ): string {
    switch (resultadoFinal) {
      case "PERMITIR":
        return "PERMITIR";
      case "PEDIR_APROBACION":
        return "PEDIR_APROBACION";
      case "BLOQUEAR":
        return "BLOQUEAR";
      default:
        return "EN_CURSO";
    }
  }
}
