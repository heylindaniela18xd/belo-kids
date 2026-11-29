import type { Monto, MotivoRechazoProveedor } from "../../contracts/types.ts";
import {
  BeloRequestNotSentError,
  parseDecimalToMinorUnitsBigInt,
  type BeloMcpBridge,
  type HolderBalanceSnapshot,
  type HolderTransferConfirmResult,
  type HolderTransferPreviewInput,
  type HolderTransferPreviewQuote,
  type HolderTransferReconcileResult,
} from "../ports.ts";
import { beloTokenForMoneda, formatMinorUnits, parseBeloAmount } from "./currency.ts";
import {
  BeloResponseError,
  BeloToolError,
  parseBeloToolResult,
  requireString,
  type BeloToolCaller,
  type BeloToolOutcome,
} from "./tool-result.ts";

/**
 * Códigos observados con los que Belo declara que no se ejecutó ni cobró nada. Solo se listan códigos
 * vistos en la prueba real: un código desconocido tras un confirm se trata como `incierto` y se concilia.
 */
const NOTHING_EXECUTED_CODES: Readonly<Record<string, MotivoRechazoProveedor>> = {
  insufficient_funds: "fondos_insuficientes_proveedor",
  invalid_address: "operacion_invalida",
  not_found: "operacion_invalida",
};

/** Error de transporte del SDK que indica tiempo agotado (`ErrorCode.RequestTimeout`). */
const MCP_REQUEST_TIMEOUT = -32001;

export interface RealBeloMcpBridgeOptions {
  readonly caller: BeloToolCaller;
  readonly now?: () => string;
}

/**
 * Puente real con el MCP de Belo (BK-7): saldo y transferencia por belotag del titular. Solo lo invoca
 * `HolderMcpOrchestratorGateway`, que valida sesión, lista permitida, tope y estado propio antes de llamar.
 * Nunca usa `waitForApproval`: tras un confirm que pide aprobación, el estado se lee con
 * `belo_get_transaction` (`04-contratos.md` §4). La conversión de moneda (ADR 0002) va en su propio cambio.
 */
export class RealBeloMcpBridge implements BeloMcpBridge {
  private readonly caller: BeloToolCaller;
  private readonly now: () => string;

  constructor(options: RealBeloMcpBridgeOptions) {
    this.caller = options.caller;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  public async consultarSaldoTitular(titularId: string): Promise<HolderBalanceSnapshot> {
    const data = await this.callOrThrow("belo_get_balances", {});
    const rows = data.data;
    if (!Array.isArray(rows)) {
      throw new BeloResponseError("belo_get_balances no devolvió 'data'.");
    }
    const saldos = rows.map((row) => {
      const item = row as Record<string, unknown>;
      const currency = requireString(item, "currencyCode");
      const amount = requireString(item, "available");
      const decimals = item.decimals;
      if (typeof decimals !== "number") {
        throw new BeloResponseError(`Falta 'decimals' para ${currency}.`);
      }
      return {
        currency,
        amount_decimal: amount,
        decimals,
        unidades_menores: parseDecimalToMinorUnitsBigInt(amount, decimals),
      };
    });
    return { titular_id: titularId, saldos, consultado_en: this.now() };
  }

  public async cotizarTransferenciaTitular(
    input: HolderTransferPreviewInput
  ): Promise<HolderTransferPreviewQuote> {
    const { token, decimals } = beloTokenForMoneda(input.monto.moneda);
    // El tope del orquestador se compara en unidades menores: el exponente debe ser el de la moneda en Belo,
    // o "1" con exponente 0 en ARS enviaría 100 unidades reales y saltaría el tope.
    if (input.monto.exponente !== decimals) {
      throw new BeloToolError(
        null,
        `El monto en ${input.monto.moneda} debe usar exponente ${decimals} (recibido ${input.monto.exponente}).`
      );
    }
    const belotag = input.belotag_destino.replace(/^@/, "");
    const data = await this.callOrThrow("belo_preview_transfer", {
      address: belotag,
      addressType: "BELOTAG",
      currency: token,
      quoteAmount: formatMinorUnits(input.monto.unidades_menores, decimals),
    });
    // La cotización debe repetir exactamente lo pedido; si no, no se presenta al titular.
    const monto = parseBeloAmount(requireString(data, "amount"), requireString(data, "currency"));
    if (
      data.addressType !== "BELOTAG" ||
      data.address !== belotag ||
      data.currency !== token ||
      !sameMonto(monto, input.monto)
    ) {
      throw new BeloResponseError("La cotización de Belo no coincide con el destino, la moneda o el monto pedidos.");
    }
    return {
      // Los débitos ajenos al contrato no invalidan el preview del titular.
      // La demo exige el conjunto completo soportado; nunca filtrar solo los conocidos.
      debits: (() => { try { return Array.isArray(data.debits) ? data.debits.map(value => {
        const debit = value as Record<string,unknown>;
        return parseBeloAmount(requireString(debit,"amount"),requireString(debit,"currency"));
      }) : undefined; } catch (error) {
        console.warn("[belo-real] No se pudieron interpretar los débitos de la cotización:", error instanceof Error ? error.message : String(error));
        return undefined;
      } })(),
      exchange_rate: data.exchangeRate ?? null,
      provider_payload: {
        id: data.id,
        addressType: data.addressType,
        currency: data.currency,
        amount: data.amount,
        fee: data.fee ?? null,
        exchangeRate: data.exchangeRate ?? null,
        expiresAt: data.expiresAt,
      },
      referencia_proveedor: requireString(data, "id"),
      belotag_destino: input.belotag_destino,
      monto,
      comision: typeof data.fee === "string" ? parseBeloAmount(data.fee, token) : null,
      expira_en: requireString(data, "expiresAt"),
      recibido_en: this.now(),
    };
  }

  public async confirmarTransferenciaTitular(
    referenciaProveedor: string
  ): Promise<HolderTransferConfirmResult> {
    const base: HolderTransferConfirmResult = {
      referencia_proveedor: referenciaProveedor,
      estado: "incierto",
      comision: null,
      causa_pendiente: null,
      expira_en: null,
      motivo_rechazo: null,
      causa_incertidumbre: null,
      enlace_aprobacion: null,
      recibido_en: "",
    };

    let outcome: BeloToolOutcome;
    try {
      outcome = parseBeloToolResult(
        await this.caller.callTool("belo_confirm_transfer", { transactionId: referenciaProveedor })
      );
    } catch (error) {
      if (error instanceof BeloRequestNotSentError) {
        throw error;
      }
      const timeout = (error as { code?: unknown })?.code === MCP_REQUEST_TIMEOUT;
      const ilegible = error instanceof BeloResponseError;
      return {
        ...base,
        causa_incertidumbre: timeout ? "timeout" : ilegible ? "respuesta_ilegible" : "conexion_cortada",
        recibido_en: this.now(),
      };
    }

    if (!outcome.ok) {
      // El id del enlace de consentimiento no es el transactionId (observado el 2026-11-28): Belo no permite
      // correlacionarlos por la URL. El texto del error repite el transactionId del confirm, y se exige
      // igualdad estricta con él (patrón anclado, fuera de la línea del enlace); si no, no hay enlace.
      if (
        outcome.code === "approval_required" &&
        outcome.approvalUrl &&
        outcome.approvalTransactionId === referenciaProveedor.toLowerCase()
      ) {
        return {
          ...base,
          estado: "pendiente_proveedor",
          causa_pendiente: "aprobacion_titular",
          expira_en: outcome.approvalExpiresAt,
          enlace_aprobacion: outcome.approvalUrl,
          recibido_en: this.now(),
        };
      }
      const motivo = outcome.code ? NOTHING_EXECUTED_CODES[outcome.code] : undefined;
      if (motivo) {
        return { ...base, estado: "rechazado", motivo_rechazo: motivo, recibido_en: this.now() };
      }
      // Cualquier otro error tras un confirm (incluido upstream_unavailable o approval_required sin enlace
      // válido) no prueba que no se ejecutó.
      return { ...base, causa_incertidumbre: "error_5xx", recibido_en: this.now() };
    }

    const data = outcome.data;
    // Una respuesta de otra transacción no describe esta: se concilia.
    if (data.id !== referenciaProveedor) {
      return { ...base, causa_incertidumbre: "respuesta_ilegible", recibido_en: this.now() };
    }
    const approval = (data.approval ?? null) as Record<string, unknown> | null;
    const receipt = (data.receipt ?? null) as Record<string, unknown> | null;
    const confirmedFee = this.optionalAmount(receipt?.fee, receipt?.feeCurrency);
    switch (data.status) {
      case "success":
        return { ...base, comision: confirmedFee, estado: "confirmado", recibido_en: this.now() };
      case "pending":
        return { ...base, estado: "pendiente_proveedor", causa_pendiente: "liquidacion", recibido_en: this.now() };
      case "awaiting_approval":
        return {
          ...base,
          estado: "pendiente_proveedor",
          causa_pendiente: "aprobacion_titular",
          expira_en: approvalExpiresAt(data),
          recibido_en: this.now(),
        };
      case "failed":
        return { ...base, estado: "rechazado", motivo_rechazo: failedReason(approval), recibido_en: this.now() };
      default:
        return { ...base, causa_incertidumbre: "respuesta_ilegible", recibido_en: this.now() };
    }
  }

  public async conciliarTransferenciaTitular(
    referenciaProveedor: string
  ): Promise<HolderTransferReconcileResult> {
    const base = {
      referencia_proveedor: referenciaProveedor,
      monto: null,
      comision: null,
      expira_en: null,
      motivo_rechazo: null,
    };
    let outcome: BeloToolOutcome;
    try {
      outcome = parseBeloToolResult(
        await this.caller.callTool("belo_get_transaction", { transactionId: referenciaProveedor })
      );
    } catch {
      return { ...base, hallazgo: "consulta_fallida", consultado_en: this.now() };
    }

    if (!outcome.ok) {
      return {
        ...base,
        hallazgo: outcome.code === "not_found" ? "no_encontrada" : "consulta_fallida",
        consultado_en: this.now(),
      };
    }

    const data = outcome.data;
    // Solo cuenta la transacción pedida y del tipo de la operación: otra con `success` no la confirma.
    if (data.id !== referenciaProveedor || data.type !== "transfer") {
      return { ...base, hallazgo: "consulta_fallida", consultado_en: this.now() };
    }
    const status = data.status;
    const monto = this.optionalAmount(data.amount, data.currency);
    const receipt = (data.receipt ?? null) as Record<string, unknown> | null;
    const comision = this.optionalAmount(receipt?.fee, receipt?.feeCurrency);
    const approval = (data.approval ?? null) as Record<string, unknown> | null;
    const common = { ...base, monto, comision, consultado_en: this.now() };

    if (status === "success") {
      return { ...common, hallazgo: "encontrada_confirmada" };
    }
    if (status === "failed") {
      return { ...common, hallazgo: "encontrada_rechazada", motivo_rechazo: failedReason(approval) };
    }
    if (status === "pending" || status === "awaiting_approval") {
      return { ...common, hallazgo: "encontrada_pendiente", expira_en: approvalExpiresAt(data) };
    }
    return { ...common, hallazgo: "consulta_fallida" };
  }

  private async callOrThrow(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const outcome = parseBeloToolResult(await this.caller.callTool(tool, args));
    if (!outcome.ok) {
      throw new BeloToolError(outcome.code, outcome.message);
    }
    return outcome.data;
  }

  private optionalAmount(amount: unknown, currency: unknown): Monto | null {
    if (typeof amount !== "string" || typeof currency !== "string") {
      return null;
    }
    try {
      return parseBeloAmount(amount, currency);
    } catch {
      return null;
    }
  }
}

/**
 * Vencimiento de la aprobación en la app de Belo. El único campo documentado es `approvalExpiresAt`
 * (descripción de `belo_confirm_transfer`: "answers `awaiting_approval` with `approvalExpiresAt`"); se usa
 * el mismo en confirm y conciliación. Sin él, `null`.
 */
function approvalExpiresAt(data: Record<string, unknown>): string | null {
  return typeof data.approvalExpiresAt === "string" ? data.approvalExpiresAt : null;
}

function sameMonto(a: Monto, b: Monto): boolean {
  return a.unidades_menores === b.unidades_menores && a.exponente === b.exponente && a.moneda === b.moneda;
}

function failedReason(approval: Record<string, unknown> | null): MotivoRechazoProveedor {
  if (approval?.status === "rejected") {
    return "aprobacion_proveedor_rechazada";
  }
  if (approval?.status === "expired") {
    return "aprobacion_proveedor_vencida";
  }
  return "operacion_invalida";
}
