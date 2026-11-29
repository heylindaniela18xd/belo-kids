import type {
  Categoria,
  Decision,
  EstadoPropuesta,
  PlantillaEdad,
  Propuesta,
  Saldo,
} from "../contracts/types.ts";
import {
  etapaDesdePlantilla,
  type ExplicacionContexto,
  type InterpretacionContexto,
} from "../pombo/ports.ts";

/**
 * Formatea unidades menores a cadena legible ARS para los textos preformateados
 * de Pombo (`textos.monto` y `textos.monto_padre`).
 */
export function formatArsMinorUnits(minorUnits: number, exponent = 2, moneda = "ARS"): string {
  const value = minorUnits / 10 ** exponent;
  const isInteger = Number.isInteger(value);
  const formatted = new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: isInteger ? 0 : exponent,
    maximumFractionDigits: exponent,
  }).format(value);
  return `$${formatted} ${moneda}`;
}

function clampText(value: string, maxLen: number): string {
  const trimmed = value.trim();
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

export function buildExplicacionContexto(params: {
  plantillaEdad: PlantillaEdad;
  ninoNombre: string;
  ninoEdad: number;
  propuesta: Pick<
    Propuesta,
    "tipo" | "categoria" | "recurrente" | "monto" | "comercio" | "contraparte"
  >;
  estadoPropuesta: EstadoPropuesta;
  decision: Pick<Decision, "resultado_final" | "momento" | "motivos" | "acciones" | "ttl_aprobacion_segundos">;
  saldo?: Pick<Saldo, "estado_billetera" | "disponible" | "moneda" | "exponente">;
}): ExplicacionContexto {
  const montoTexto = clampText(
    formatArsMinorUnits(
      params.propuesta.monto.unidades_menores,
      params.propuesta.monto.exponente,
      params.propuesta.monto.moneda
    ),
    80
  );

  const textos: { monto: string; monto_padre: string; [clave: string]: string } = {
    monto: montoTexto,
    monto_padre: montoTexto,
  };

  if (params.saldo) {
    textos.disponible = clampText(
      formatArsMinorUnits(
        params.saldo.disponible,
        params.saldo.exponente,
        params.saldo.moneda
      ),
      80
    );
  }

  const motivosFiltrados =
    params.decision.motivos.length > 0
      ? params.decision.motivos.map((m) => ({ codigo: m.codigo, clase: m.clase }))
      : [{ codigo: "cumple_reglas", clase: "informativo" as const }];

  const safeAge = Math.min(17, Math.max(6, Math.trunc(params.ninoEdad)));
  const safeName = clampText(params.ninoNombre, 40) || "Chico";

  return {
    tarea: "explicacion",
    etapa_pombo: etapaDesdePlantilla(params.plantillaEdad),
    nino: {
      nombre: safeName,
      edad: safeAge,
    },
    tutor: { tratamiento: "tu mamá" },
    propuesta: {
      tipo: params.propuesta.tipo,
      categoria: params.propuesta.categoria as Categoria,
      recurrente: Boolean(params.propuesta.recurrente),
      monto: {
        unidades_menores: params.propuesta.monto.unidades_menores,
        exponente: params.propuesta.monto.exponente,
        moneda: params.propuesta.monto.moneda,
      },
      ...(params.propuesta.comercio?.nombre
        ? { comercio: { nombre: clampText(params.propuesta.comercio.nombre, 80) } }
        : {}),
      ...(params.propuesta.contraparte?.nombre
        ? { contraparte: { nombre: clampText(params.propuesta.contraparte.nombre, 80) } }
        : {}),
    },
    estado_propuesta: params.estadoPropuesta,
    decision: {
      resultado_final: params.decision.resultado_final,
      momento: params.decision.momento,
      // Filtrado estricto: solo codigo y clase, nunca detalle interno ni puntaje de riesgo.
      motivos: motivosFiltrados,
      acciones: [...new Set(params.decision.acciones)],
      ...(params.decision.ttl_aprobacion_segundos !== undefined
        ? { ttl_aprobacion_segundos: params.decision.ttl_aprobacion_segundos }
        : {}),
    },
    ...(params.saldo
      ? {
          saldo: {
            estado_billetera: params.saldo.estado_billetera,
            disponible: {
              unidades_menores: params.saldo.disponible,
              exponente: params.saldo.exponente,
              moneda: params.saldo.moneda,
            },
          },
        }
      : {}),
    textos,
  };
}

export function buildInterpretacionContexto(params: {
  turnoId: string;
  plantillaEdad: PlantillaEdad;
  ninoNombre: string;
  ninoEdad: number;
  moneda: string;
  mensajeNino: string;
  estadoUltimoPedido?: EstadoPropuesta;
}): InterpretacionContexto {
  const safeAge = Math.min(17, Math.max(6, Math.trunc(params.ninoEdad)));
  const safeName = clampText(params.ninoNombre, 40) || "Chico";
  return {
    tarea: "interpretacion",
    turno_id: params.turnoId,
    etapa_pombo: etapaDesdePlantilla(params.plantillaEdad),
    nino: {
      nombre: safeName,
      edad: safeAge,
    },
    billetera: {
      moneda: params.moneda,
      valor_hormiguita: 1000,
    },
    mensaje_nino: clampText(params.mensajeNino, 500),
    ...(params.estadoUltimoPedido ? { estado_ultimo_pedido: params.estadoUltimoPedido } : {}),
  };
}
