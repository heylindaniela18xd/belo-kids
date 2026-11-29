import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { EstadoPropuesta, PomboOutput, ResultadoDecision } from "../contracts/types.ts";
import type {
  EtapaPombo,
  ExplicacionContexto,
  PomboProvider,
  PomboReadOnlyContext,
} from "./ports.ts";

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
 * Construye un PomboOutput válido a partir de respuestas-respaldo.json, siguiendo
 * el contrato de prompts v1 (prompts/pombo/v1/README.md):
 *  - La explicación elige su bloque por `estado_propuesta`, no por
 *    `resultado_final`, porque este no dice si el dinero se movió.
 *  - Los marcadores {monto}, {monto_padre} y {nino} se sustituyen desde
 *    `textos.monto`, `textos.monto_padre` y `nino.nombre`. La salida nunca
 *    conserva marcadores sin resolver.
 *  - `mensaje_padre` se entrega solo cuando el contrato lo pide (aprobación
 *    pendiente, acciones, o motivo de clase bloqueo_duro/riesgo); si no, null.
 *
 * Determinismo: para el mismo contexto de turno siempre devuelve exactamente la
 * misma salida. No lee reloj, azar ni estado externo.
 */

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

/** Clave de bloque de explicación según el contrato de respaldo. */
type ClaveExplicacion = "PERMITIR" | "PEDIR_APROBACION" | "BLOQUEAR" | "EN_CURSO";

/**
 * Tabla del README: el estado de la propuesta elige el bloque de explicación.
 * `ejecutada` usa PERMITIR salvo que la decisión sea BLOQUEAR (texto neutro);
 * `pendiente_aprobacion` y `bloqueada` tienen su bloque; el resto usa EN_CURSO.
 */
export function claveExplicacionPorEstado(
  estado: EstadoPropuesta,
  resultadoFinal: ResultadoDecision
): ClaveExplicacion {
  if (estado === "ejecutada") {
    return resultadoFinal === "BLOQUEAR" ? "EN_CURSO" : "PERMITIR";
  }
  if (estado === "pendiente_aprobacion") {
    return "PEDIR_APROBACION";
  }
  if (estado === "bloqueada") {
    return "BLOQUEAR";
  }
  return "EN_CURSO";
}

/**
 * Regla del README para el aviso al tutor en explicación: hay `mensaje_padre`
 * cuando el estado es pendiente_aprobacion, hay acciones, o algún motivo es de
 * clase bloqueo_duro o riesgo. En los demás casos, null.
 */
export function debeAvisarTutor(contexto: ExplicacionContexto): boolean {
  if (contexto.estado_propuesta === "pendiente_aprobacion") {
    return true;
  }
  if (contexto.decision.acciones.length > 0) {
    return true;
  }
  return contexto.decision.motivos.some(
    (m) => m.clase === "bloqueo_duro" || m.clase === "riesgo"
  );
}

/** Sustituye los marcadores del contrato de respaldo. Determinista. */
function sustituirMarcadores(
  texto: string,
  valores: { monto: string; monto_padre: string; nino: string }
): string {
  return texto
    .replaceAll("{monto_padre}", valores.monto_padre)
    .replaceAll("{monto}", valores.monto)
    .replaceAll("{nino}", valores.nino);
}

/** Lanza si queda cualquier marcador `{...}` sin resolver (defensa del contrato). */
function assertSinMarcadores(texto: string | null): void {
  if (texto !== null && /\{[a-z_]+\}/i.test(texto)) {
    throw new Error(`El respaldo dejó un marcador sin sustituir: "${texto}"`);
  }
}

export class MockFallbackAdapter implements PomboProvider {
  public readonly providerName = "mock" as const;
  private readonly data: ArchivoRespaldo;

  constructor(repoRoot: string = resolverRaizRepo(import.meta.dirname), respaldoPath?: string) {
    const rutaArchivo =
      respaldoPath ??
      path.resolve(repoRoot, "prompts", "pombo", "v1", "respaldo", "respuestas-respaldo.json");
    this.data = JSON.parse(readFileSync(rutaArchivo, "utf8")) as ArchivoRespaldo;
  }

  /** Por defecto responde con la situación "no_disponible". */
  public async generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput> {
    return this.generarRespaldo(contexto, "no_disponible");
  }

  /** Construye el PomboOutput de respaldo para una situación concreta. */
  public generarRespaldo(contexto: PomboReadOnlyContext, motivo: MotivoRespaldo): PomboOutput {
    const situacion = this.data.situaciones[motivo];

    if (contexto.tarea === "explicacion") {
      return this.salidaExplicacion(situacion, contexto);
    }
    return this.salidaInterpretacion(situacion, contexto.etapa_pombo);
  }

  private salidaInterpretacion(situacion: SituacionRespaldo, etapa: EtapaPombo): PomboOutput {
    const bloque = situacion.interpretacion;
    // En interpretación no hay cifras de textos; los bloques no traen marcadores
    // de monto y mensaje_padre es null por contrato.
    const mensajeNino = bloque.mensaje_nino[etapa];
    assertSinMarcadores(mensajeNino);
    return {
      decision_sugerida: bloque.decision_sugerida,
      propuesta: this.data.completar_con.propuesta,
      mensaje_nino: mensajeNino,
      mensaje_padre: null,
      alerta_riesgo: this.data.completar_con.alerta_riesgo,
      datos_faltantes: [...this.data.completar_con.datos_faltantes],
    };
  }

  private salidaExplicacion(
    situacion: SituacionRespaldo,
    contexto: ExplicacionContexto
  ): PomboOutput {
    // fuera_de_alcance no tiene bloques de explicación; cae a interpretación.
    const explicacion = situacion.explicacion;
    const bloque = explicacion
      ? explicacion[
          claveExplicacionPorEstado(contexto.estado_propuesta, contexto.decision.resultado_final)
        ] ??
        explicacion.EN_CURSO ??
        situacion.interpretacion
      : situacion.interpretacion;

    const valores = {
      monto: contexto.textos.monto,
      monto_padre: contexto.textos.monto_padre,
      nino: contexto.nino.nombre,
    };

    const mensajeNino = sustituirMarcadores(bloque.mensaje_nino[contexto.etapa_pombo], valores);
    assertSinMarcadores(mensajeNino);

    let mensajePadre: string | null = null;
    if (bloque.mensaje_padre !== null && debeAvisarTutor(contexto)) {
      mensajePadre = sustituirMarcadores(bloque.mensaje_padre, valores);
      assertSinMarcadores(mensajePadre);
    }

    return {
      decision_sugerida: bloque.decision_sugerida,
      propuesta: this.data.completar_con.propuesta,
      mensaje_nino: mensajeNino,
      mensaje_padre: mensajePadre,
      alerta_riesgo: this.data.completar_con.alerta_riesgo,
      datos_faltantes: [...this.data.completar_con.datos_faltantes],
    };
  }
}
