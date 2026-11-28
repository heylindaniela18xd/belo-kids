import type { Decision, PlantillaEdad, Politica, PomboOutput, Propuesta, Saldo } from "../contracts/types.ts";

export interface PomboReadOnlyContext {
  readonly tarea: "interpretacion" | "explicacion";
  readonly billetera_id: string;
  readonly familia_id: string;
  readonly plantilla_edad: PlantillaEdad;
  readonly moneda: string;
  readonly exponente: number;
  readonly mensaje_nino?: string;
  readonly saldo_resumen: Pick<
    Saldo,
    "disponible" | "reservado" | "ahorrado_en_metas" | "total" | "estado_billetera"
  >;
  readonly politica_version: Politica["version"];
  readonly decision?: Decision;
  readonly propuesta?: Propuesta;
}

export interface PomboProvider {
  readonly providerName: "mock" | "gemini";
  generarSalida(contexto: PomboReadOnlyContext): Promise<PomboOutput>;
}
