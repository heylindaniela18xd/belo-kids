import type {
  CausaIncertidumbreProveedor,
  CausaPendienteProveedor,
  ConsultaReferencia,
  CotizacionEjecucion,
  Monto,
  MotivoRechazoProveedor,
  RespuestaConsulta,
  ResultadoEjecucion,
  ResultadoTarjeta,
  SolicitudEjecucion,
  SolicitudTarjeta,
} from "../contracts/types.ts";

export interface BeloAdapter {
  readonly mode: "mock" | "real";
  ejecutar(
    solicitud: SolicitudEjecucion
  ): Promise<CotizacionEjecucion | ResultadoEjecucion>;
  consultarOperacion(consulta: ConsultaReferencia): Promise<RespuestaConsulta>;
  gestionarTarjeta(solicitud: SolicitudTarjeta): Promise<ResultadoTarjeta>;
}

/**
 * Saldo real de una moneda en la cuenta del adulto titular devuelto por `belo_get_balances` (BK-42).
 * Belo entrega importes como cadenas decimales con hasta 18 decimales (superior al tope exponente <= 4
 * de los contratos de la billetera infantil), por lo que se representan sin coma flotante con `bigint`.
 */
export interface HolderRealCurrencyBalance {
  readonly currency: string;
  readonly amount_decimal: string;
  readonly decimals: number;
  readonly unidades_menores: bigint;
}

/**
 * Convierte una cadena decimal del proveedor real (p. ej. "1500.00" o "0.00001234") a unidades menores
 * enteras (`bigint`) según `decimals` (0..18) usando aritmética de texto pura, sin pasar por `Number` ni `parseFloat` (D10).
 */
export function parseDecimalToMinorUnitsBigInt(decimalText: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error(`decimals fuera de rango soportado (0..18): ${decimals}`);
  }
  const trimmed = decimalText.trim();
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Importe decimal inválido del proveedor: '${decimalText}'`);
  }
  const integerPart = match[1];
  const fractionPart = match[2] ?? "";
  if (fractionPart.length > decimals) {
    throw new Error(
      `El importe '${decimalText}' tiene más decimales (${fractionPart.length}) que el exponente permitido (${decimals}).`
    );
  }
  const paddedFraction = fractionPart.padEnd(decimals, "0");
  return BigInt(integerPart + paddedFraction);
}

export interface HolderBalanceSnapshot {
  readonly titular_id: string;
  readonly saldos: HolderRealCurrencyBalance[];
  readonly consultado_en: string;
}

export interface HolderTransferPreviewInput {
  readonly titular_id: string;
  readonly belotag_destino: string;
  readonly monto: Monto;
  readonly solicitada_en: string;
}

export interface HolderTransferPreviewQuote {
  readonly referencia_proveedor: string;
  readonly belotag_destino: string;
  readonly monto: Monto;
  readonly comision: Monto | null;
  readonly expira_en: string;
  readonly recibido_en: string;
}

export interface HolderTransferApproval {
  readonly titular_id: string;
  readonly referencia_proveedor: string;
  readonly belotag_destino: string;
  readonly monto: Monto;
  readonly comision: Monto | null;
  readonly aprobada_en: string;
}

export interface HolderTransferConfirmResult {
  readonly referencia_proveedor: string;
  readonly estado: "confirmado" | "pendiente_proveedor" | "rechazado" | "incierto";
  readonly comision: Monto | null;
  readonly causa_pendiente: CausaPendienteProveedor | null;
  readonly expira_en: string | null;
  readonly motivo_rechazo: MotivoRechazoProveedor | null;
  readonly causa_incertidumbre: CausaIncertidumbreProveedor | null;
  /**
   * Enlace de Belo donde el titular aprueba la operación con el código por correo, cuando el confirm
   * responde `approval_required` (canal b de `04-contratos.md` §4). `null` u omitido en el canal de la app.
   */
  readonly enlace_aprobacion?: string | null;
  readonly recibido_en: string;
}

export interface HolderTransferReconcileResult {
  readonly referencia_proveedor: string;
  readonly hallazgo:
    | "encontrada_confirmada"
    | "encontrada_rechazada"
    | "encontrada_pendiente"
    | "no_encontrada"
    | "consulta_fallida";
  readonly monto: Monto | null;
  readonly comision: Monto | null;
  readonly expira_en: string | null;
  readonly motivo_rechazo: MotivoRechazoProveedor | null;
  readonly consultado_en: string;
}

export interface BeloMcpBridge {
  consultarSaldoTitular(titularId: string): Promise<HolderBalanceSnapshot>;
  cotizarTransferenciaTitular(
    input: HolderTransferPreviewInput
  ): Promise<HolderTransferPreviewQuote>;
  confirmarTransferenciaTitular(
    referenciaProveedor: string
  ): Promise<HolderTransferConfirmResult>;
  conciliarTransferenciaTitular(
    referenciaProveedor: string
  ): Promise<HolderTransferReconcileResult>;
}

/** Conversión de moneda del titular (ADR 0002). Los importes quedan como cadenas decimales de Belo. */
export interface HolderSwapPreviewInput {
  readonly titular_id: string;
  /** Par de Belo, por ejemplo `USDT/COLt`. */
  readonly par: string;
  readonly tipo: "BUY" | "SELL";
  /** Importe decimal en `moneda_monto`, por ejemplo "1" o "0.50". */
  readonly monto_decimal: string;
  readonly moneda_monto: string;
  readonly solicitada_en: string;
}

export interface HolderSwapPreviewQuote {
  readonly referencia_proveedor: string;
  readonly par: string;
  readonly tipo: "BUY" | "SELL";
  readonly precio: string;
  readonly monto_base: string;
  readonly monto_cotizado: string;
  readonly expira_en: string;
  readonly recibido_en: string;
}

export interface BeloMcpSwapBridge {
  cotizarConversionTitular(input: HolderSwapPreviewInput): Promise<HolderSwapPreviewQuote>;
  confirmarConversionTitular(referenciaProveedor: string): Promise<HolderTransferConfirmResult>;
}
