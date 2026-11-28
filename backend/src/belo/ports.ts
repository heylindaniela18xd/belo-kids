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

export interface HolderBalanceSnapshot {
  readonly titular_id: string;
  readonly saldos: Monto[];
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
