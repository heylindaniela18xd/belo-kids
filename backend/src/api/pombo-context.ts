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
  const montoTexto = formatArsMinorUnits(
    params.propuesta.monto.unidades_menores,
    params.propuesta.monto.exponente,
    params.propuesta.monto.moneda
  );

  const textos: { monto: string; monto_padre: string; [clave: string]: string } = {
    monto: montoTexto,
    monto_padre: montoTexto,
  };

  if (params.saldo) {
    textos.disponible = formatArsMinorUnits(
      params.saldo.disponible,
      params.saldo.exponente,
      params.saldo.moneda
    );
  }

  return {
    tarea: "explicacion",
    etapa_pombo: etapaDesdePlantilla(params.plantillaEdad),
    nino: {
      nombre: params.ninoNombre,
      edad: params.ninoEdad,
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
      ...(params.propuesta.comercio ? { comercio: { nombre: params.propuesta.comercio.nombre } } : {}),
      ...(params.propuesta.contraparte?.nombre
        ? { contraparte: { nombre: params.propuesta.contraparte.nombre } }
        : {}),
    },
    estado_propuesta: params.estadoPropuesta,
    decision: {
      resultado_final: params.decision.resultado_final,
      momento: params.decision.momento,
      // Filtrado estricto: solo codigo y clase, nunca detalle interno ni puntaje de riesgo.
      motivos: params.decision.motivos.map((m) => ({
        codigo: m.codigo,
        clase: m.clase,
      })),
      acciones: [...params.decision.acciones],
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
  return {
    tarea: "interpretacion",
    turno_id: params.turnoId,
    etapa_pombo: etapaDesdePlantilla(params.plantillaEdad),
    nino: {
      nombre: params.ninoNombre,
      edad: params.ninoEdad,
    },
    billetera: {
      moneda: params.moneda,
      valor_hormiguita: 1000,
    },
    mensaje_nino: params.mensajeNino,
    ...(params.estadoUltimoPedido ? { estado_ultimo_pedido: params.estadoUltimoPedido } : {}),
  };
}
