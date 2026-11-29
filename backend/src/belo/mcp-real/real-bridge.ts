import type { Monto, MotivoRechazoProveedor } from "../../contracts/types.ts";
import {
  parseDecimalToMinorUnitsBigInt,
  type BeloMcpBridge,
  type BeloMcpSwapBridge,
  type HolderBalanceSnapshot,
  type HolderSwapPreviewInput,
  type HolderSwapPreviewQuote,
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
 * Puente real con el MCP de Belo (BK-7). Solo lo invoca `HolderMcpOrchestratorGateway`, que valida sesión,
 * lista permitida, tope y estado propio antes de llamar. Nunca usa `waitForApproval`: tras un confirm que
 * pide aprobación, el estado se lee con `belo_get_transaction` (`04-contratos.md` §4).
 */
export class RealBeloMcpBridge implements BeloMcpBridge, BeloMcpSwapBridge {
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
      monto.unidades_menores !== input.monto.unidades_menores ||
      monto.exponente !== input.monto.exponente ||
      monto.moneda !== input.monto.moneda
    ) {
      throw new BeloResponseError("La cotización de Belo no coincide con el destino, la moneda o el monto pedidos.");
    }
    return {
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
    return this.confirm("belo_confirm_transfer", referenciaProveedor);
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
      const expira = typeof approval?.expiresAt === "string" ? approval.expiresAt : null;
      return { ...common, hallazgo: "encontrada_pendiente", expira_en: expira };
    }
    return { ...common, hallazgo: "consulta_fallida" };
  }

  public async cotizarConversionTitular(input: HolderSwapPreviewInput): Promise<HolderSwapPreviewQuote> {
    if (!/^\d+(\.\d+)?$/.test(input.monto_decimal)) {
      throw new BeloToolError(null, `Importe decimal inválido para la conversión: '${input.monto_decimal}'.`);
    }
    const data = await this.callOrThrow("belo_preview_swap", {
      pairCode: input.par,
      type: input.tipo,
      quoteAmount: input.monto_decimal,
      quoteCurrency: input.moneda_monto,
    });
    return {
      referencia_proveedor: requireString(data, "id"),
      par: requireString(data, "pairCode"),
      tipo: input.tipo,
      precio: requireString(data, "price"),
      monto_base: requireString(data, "baseAmount"),
      monto_cotizado: requireString(data, "quoteAmount"),
      expira_en: requireString(data, "expiresAt"),
      recibido_en: this.now(),
    };
  }

  public async confirmarConversionTitular(
    referenciaProveedor: string
  ): Promise<HolderTransferConfirmResult> {
    return this.confirm("belo_confirm_swap", referenciaProveedor);
  }

  private async confirm(tool: string, referenciaProveedor: string): Promise<HolderTransferConfirmResult> {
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
      outcome = parseBeloToolResult(await this.caller.callTool(tool, { transactionId: referenciaProveedor }));
    } catch (error) {
      const timeout = (error as { code?: unknown })?.code === MCP_REQUEST_TIMEOUT;
      const ilegible = error instanceof BeloResponseError;
      return {
        ...base,
        causa_incertidumbre: timeout ? "timeout" : ilegible ? "respuesta_ilegible" : "conexion_cortada",
        recibido_en: this.now(),
      };
    }

    if (!outcome.ok) {
      if (outcome.code === "approval_required" && outcome.approvalUrl) {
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
      // Cualquier otro error tras un confirm (incluido upstream_unavailable) no prueba que no se ejecutó.
      return { ...base, causa_incertidumbre: "error_5xx", recibido_en: this.now() };
    }

    const data = outcome.data;
    const approval = (data.approval ?? null) as Record<string, unknown> | null;
    switch (data.status) {
      case "success":
        return { ...base, estado: "confirmado", recibido_en: this.now() };
      case "pending":
        return { ...base, estado: "pendiente_proveedor", causa_pendiente: "liquidacion", recibido_en: this.now() };
      case "awaiting_approval":
        return {
          ...base,
          estado: "pendiente_proveedor",
          causa_pendiente: "aprobacion_titular",
          expira_en: typeof data.approvalExpiresAt === "string" ? data.approvalExpiresAt : null,
          recibido_en: this.now(),
        };
      case "failed":
        return { ...base, estado: "rechazado", motivo_rechazo: failedReason(approval), recibido_en: this.now() };
      default:
        return { ...base, causa_incertidumbre: "respuesta_ilegible", recibido_en: this.now() };
    }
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

function failedReason(approval: Record<string, unknown> | null): MotivoRechazoProveedor {
  if (approval?.status === "rejected") {
    return "aprobacion_proveedor_rechazada";
  }
  if (approval?.status === "expired") {
    return "aprobacion_proveedor_vencida";
  }
  return "operacion_invalida";
}
