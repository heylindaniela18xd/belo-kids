import type {
  BeloAdapter,
  BeloMcpBridge,
  HolderBalanceSnapshot,
  HolderTransferApproval,
  HolderTransferConfirmResult,
  HolderTransferPreviewInput,
  HolderTransferPreviewQuote,
  HolderTransferReconcileResult,
} from "../belo/ports.ts";
import { canonicalJson } from "../contracts/registry.ts";
import type {
  Aprobacion,
  CotizacionEjecucion,
  Decision,
  ResultadoEjecucion,
  SolicitudEjecucion,
} from "../contracts/types.ts";

export class ExecutionGuardError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExecutionGuardError";
    this.code = code;
  }
}

export interface ExecutionAuthorizationContext {
  decisionInicial: Decision;
  aprobacion?: Aprobacion | null;
  decisionReevaluacion?: Decision | null;
  nowIso: string;
}

export function assertCanExecuteInBelo(ctx: ExecutionAuthorizationContext): void {
  const { decisionInicial, aprobacion, decisionReevaluacion, nowIso } = ctx;

  if (decisionInicial.resultado_final === "BLOQUEAR") {
    throw new ExecutionGuardError(
      "EXECUTION_BLOCKED_BY_INITIAL_DECISION",
      "No se puede invocar BeloAdapter: la decisión inicial fue BLOQUEAR."
    );
  }

  if (decisionInicial.resultado_final === "PERMITIR") {
    return;
  }

  if (!aprobacion || aprobacion.estado !== "aprobada" || aprobacion.decision?.resultado !== "aprobar") {
    throw new ExecutionGuardError(
      "EXECUTION_REQUIRES_PARENTAL_APPROVAL",
      "No se puede invocar BeloAdapter: la propuesta requiere aprobación parental vigente."
    );
  }

  if (Date.parse(aprobacion.expira_en) <= Date.parse(nowIso)) {
    throw new ExecutionGuardError(
      "EXECUTION_APPROVAL_EXPIRED",
      "No se puede invocar BeloAdapter: la aprobación parental ha expirado."
    );
  }

  if (
    !decisionReevaluacion ||
    decisionReevaluacion.momento !== "reevaluacion_post_aprobacion" ||
    decisionReevaluacion.aprobacion_id !== aprobacion.aprobacion_id ||
    decisionReevaluacion.resultado_final !== "PERMITIR"
  ) {
    throw new ExecutionGuardError(
      "EXECUTION_REQUIRES_VALID_REEVALUATION",
      "No se puede invocar BeloAdapter tras aprobación sin una reevaluación post-aprobación con resultado PERMITIR."
    );
  }
}

export async function executeThroughOrchestratorGuard(
  adapter: BeloAdapter,
  authCtx: ExecutionAuthorizationContext,
  solicitud: SolicitudEjecucion
): Promise<CotizacionEjecucion | ResultadoEjecucion> {
  assertCanExecuteInBelo(authCtx);
  return adapter.ejecutar(solicitud);
}

export interface HolderSessionAuth {
  readonly actorTipo: "padre" | "cotutor" | "hijo" | "pombo";
  readonly titularId: string;
  readonly permisosOAuth: ReadonlyArray<"Consultar" | "Operar">;
  readonly belotagsPermitidos: ReadonlyArray<string>;
}

export class HolderMcpOrchestratorGateway {
  private readonly bridge: BeloMcpBridge;
  private readonly quotes = new Map<string, HolderTransferPreviewQuote>();
  private readonly uncertainReferences = new Set<string>();

  constructor(bridge: BeloMcpBridge) {
    this.bridge = bridge;
  }

  public async leerSaldoTitular(session: HolderSessionAuth): Promise<HolderBalanceSnapshot> {
    if (session.actorTipo !== "padre") {
      throw new ExecutionGuardError(
        "HOLDER_BALANCE_FORBIDDEN_ACTOR",
        "Solo el adulto titular autenticado puede consultar el saldo real de Belo."
      );
    }
    if (!session.permisosOAuth.includes("Consultar")) {
      throw new ExecutionGuardError(
        "HOLDER_BALANCE_MISSING_CONSULT_SCOPE",
        "Falta el permiso OAuth 'Consultar' para leer el saldo real del titular."
      );
    }
    return this.bridge.consultarSaldoTitular(session.titularId);
  }

  public async cotizarTransferenciaTitular(
    session: HolderSessionAuth,
    input: HolderTransferPreviewInput
  ): Promise<HolderTransferPreviewQuote> {
    if (session.actorTipo !== "padre" || session.titularId !== input.titular_id) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_FORBIDDEN_ACTOR",
        "Solo el titular autenticado puede iniciar una cotización de transferencia en BeloMcpBridge."
      );
    }
    if (!session.permisosOAuth.includes("Operar")) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_MISSING_OPERATE_SCOPE",
        "Falta el permiso OAuth 'Operar' para cotizar transferencia del titular."
      );
    }
    if (!session.belotagsPermitidos.includes(input.belotag_destino)) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_DISALLOWED_BELOTAG",
        `El belotag '${input.belotag_destino}' no está en la lista permitida para la demo.`
      );
    }
    if (this.uncertainReferences.size > 0) {
      throw new ExecutionGuardError(
        "HOLDER_TRANSFER_UNCERTAIN_PENDING_RECONCILIATION",
        "Existe una transferencia con resultado incierto; debe conciliarse por transactionId sin pedir otra preview."
      );
    }

    const quote = await this.bridge.cotizarTransferenciaTitular(input);
    this.quotes.set(quote.referencia_proveedor, quote);
    return quote;
  }

  public async confirmarTransferenciaTitular(
    session: HolderSessionAuth,
    aprobacionCotizacion: HolderTransferApproval,
    nowIso: string
  ): Promise<HolderTransferConfirmResult> {
    if (session.actorTipo !== "padre" || session.titularId !== aprobacionCotizacion.titular_id) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_FORBIDDEN_ACTOR",
        "Solo el titular autenticado puede confirmar una transferencia en BeloMcpBridge."
      );
    }
    if (!session.permisosOAuth.includes("Operar")) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_MISSING_OPERATE_SCOPE",
        "Falta el permiso OAuth 'Operar' para confirmar transferencia del titular."
      );
    }

    const storedQuote = this.quotes.get(aprobacionCotizacion.referencia_proveedor);
    if (!storedQuote) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_UNKNOWN_QUOTE",
        "No existe una cotización previa registrada para el transactionId indicado."
      );
    }

    if (Date.parse(storedQuote.expira_en) <= Date.parse(nowIso)) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_QUOTE_EXPIRED",
        "La cotización aprobada ya venció; no se puede confirmar y requiere una nueva cotización."
      );
    }

    const exactTermsMatch =
      storedQuote.belotag_destino === aprobacionCotizacion.belotag_destino &&
      canonicalJson(storedQuote.monto) === canonicalJson(aprobacionCotizacion.monto) &&
      canonicalJson(storedQuote.comision) === canonicalJson(aprobacionCotizacion.comision);

    if (!exactTermsMatch) {
      throw new ExecutionGuardError(
        "HOLDER_CONFIRM_QUOTE_TERMS_MISMATCH",
        "Los términos aprobados por el titular no coinciden exactamente con la cotización vigente."
      );
    }

    const result = await this.bridge.confirmarTransferenciaTitular(
      storedQuote.referencia_proveedor
    );
    if (result.estado === "incierto") {
      this.uncertainReferences.add(storedQuote.referencia_proveedor);
    }
    return result;
  }

  public async conciliarTransferenciaIncierto(
    session: HolderSessionAuth,
    referenciaProveedor: string
  ): Promise<HolderTransferReconcileResult> {
    if (session.actorTipo !== "padre") {
      throw new ExecutionGuardError(
        "HOLDER_RECONCILE_FORBIDDEN_ACTOR",
        "Solo el orquestador con sesión del titular puede conciliar una transferencia en BeloMcpBridge."
      );
    }
    const consulta = await this.bridge.conciliarTransferenciaTitular(referenciaProveedor);
    if (
      consulta.hallazgo === "encontrada_confirmada" ||
      consulta.hallazgo === "encontrada_rechazada" ||
      consulta.hallazgo === "no_encontrada"
    ) {
      this.uncertainReferences.delete(referenciaProveedor);
    }
    return consulta;
  }
}
