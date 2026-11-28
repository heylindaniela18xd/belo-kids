import type { PlantillaEdad, Politica, ReglaPolitica } from "../contracts/types.ts";

export interface BuildTemplatePolicyParams {
  billetera_id: string;
  familia_id: string;
  plantilla_edad: PlantillaEdad;
  zona_horaria: string;
  moneda: string;
  exponente: number;
  version?: number;
  vigente_desde: string;
  editada_por: {
    tipo: "padre" | "cotutor";
    id: string;
  };
  meta_ahorro_default_id?: string;
}

export function buildDefaultRulesForTemplate(
  plantillaEdad: PlantillaEdad,
  moneda: string,
  exponente: number,
  metaAhorroDefaultId?: string
): ReglaPolitica[] {
  const factor = 10 ** exponente;

  if (plantillaEdad === "6_9") {
    const reglas: ReglaPolitica[] = [
      {
        regla_id: "regla_umbral_10000",
        tipo: "limite_transaccion",
        activa: true,
        max: { unidades_menores: 10000 * factor, exponente, moneda },
        accion: "pedir_aprobacion",
      },
      {
        regla_id: "regla_semanal_30000",
        tipo: "limite_semanal",
        activa: true,
        max: { unidades_menores: 30000 * factor, exponente, moneda },
        accion: "bloquear",
      },
      {
        regla_id: "regla_categorias",
        tipo: "categorias_bloqueadas",
        activa: true,
        valores: ["apuestas", "cripto", "adultos"],
        accion: "bloquear",
      },
      {
        regla_id: "regla_horario_noche",
        tipo: "horario_bloqueado",
        activa: true,
        desde: "20:30",
        hasta: "07:30",
        accion: "bloquear",
      },
      {
        regla_id: "regla_p2p_agenda",
        tipo: "contactos_p2p_aprobados",
        activa: true,
        valores: [],
        accion: "bloquear",
      },
    ];
    if (metaAhorroDefaultId) {
      reglas.push({
        regla_id: "regla_ahorro_auto",
        tipo: "ahorro_automatico",
        activa: true,
        porcentaje: 20,
        meta_id: metaAhorroDefaultId,
      });
    }
    return reglas;
  }

  if (plantillaEdad === "10_13") {
    const reglas: ReglaPolitica[] = [
      {
        regla_id: "regla_umbral_30000",
        tipo: "limite_transaccion",
        activa: true,
        max: { unidades_menores: 30000 * factor, exponente, moneda },
        accion: "pedir_aprobacion",
      },
      {
        regla_id: "regla_semanal_100000",
        tipo: "limite_semanal",
        activa: true,
        max: { unidades_menores: 100000 * factor, exponente, moneda },
        accion: "bloquear",
      },
      {
        regla_id: "regla_categorias",
        tipo: "categorias_bloqueadas",
        activa: true,
        valores: ["apuestas", "cripto", "adultos"],
        accion: "bloquear",
      },
      {
        regla_id: "regla_horario_noche",
        tipo: "horario_bloqueado",
        activa: true,
        desde: "22:00",
        hasta: "07:00",
        accion: "bloquear",
      },
    ];
    if (metaAhorroDefaultId) {
      reglas.push({
        regla_id: "regla_ahorro_bici",
        tipo: "ahorro_automatico",
        activa: true,
        porcentaje: 20,
        meta_id: metaAhorroDefaultId,
      });
    }
    return reglas;
  }

  // Plantilla 14_17
  const reglas: ReglaPolitica[] = [
    {
      regla_id: "regla_umbral_60000",
      tipo: "limite_transaccion",
      activa: true,
      max: { unidades_menores: 60000 * factor, exponente, moneda },
      accion: "pedir_aprobacion",
    },
    {
      regla_id: "regla_semanal_200000",
      tipo: "limite_semanal",
      activa: true,
      max: { unidades_menores: 200000 * factor, exponente, moneda },
      accion: "bloquear",
    },
    {
      regla_id: "regla_categorias",
      tipo: "categorias_bloqueadas",
      activa: true,
      valores: ["apuestas", "cripto", "adultos"],
      accion: "bloquear",
    },
    {
      regla_id: "regla_horario_noche",
      tipo: "horario_bloqueado",
      activa: true,
      desde: "23:30",
      hasta: "06:30",
      accion: "bloquear",
    },
  ];
  if (metaAhorroDefaultId) {
    reglas.push({
      regla_id: "regla_ahorro_auto",
      tipo: "ahorro_automatico",
      activa: true,
      porcentaje: 15,
      meta_id: metaAhorroDefaultId,
    });
  }
  return reglas;
}

export function buildTemplatePolicy(params: BuildTemplatePolicyParams): Politica {
  return {
    schema_version: "1.1.0",
    billetera_id: params.billetera_id,
    familia_id: params.familia_id,
    version: params.version ?? 1,
    plantilla_edad: params.plantilla_edad,
    zona_horaria: params.zona_horaria,
    moneda: params.moneda,
    exponente: params.exponente,
    reglas: buildDefaultRulesForTemplate(
      params.plantilla_edad,
      params.moneda,
      params.exponente,
      params.meta_ahorro_default_id
    ),
    vigente_desde: params.vigente_desde,
    editada_por: params.editada_por,
  };
}
