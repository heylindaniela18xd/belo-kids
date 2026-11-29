import type {
  CausaIncertidumbreProveedor,
  CausaPendienteProveedor,
  Monto,
  MotivoRechazoProveedor,
} from "../contracts/types.ts";

export interface BeloAdapterAssumption {
  readonly id: string;
  readonly estado: "cerrado" | "abierto_con_default";
  readonly supuesto: string;
  readonly referencia: string;
}

/**
 * Listado formal de supuestos de interfaz del adaptador simulado de Belo (BK-7),
 * alineado con docs/arquitectura/04-contratos.md §4 y 05-decisiones-y-preguntas-abiertas.md.
 */
export const MOCK_BELO_ASSUMPTIONS: ReadonlyArray<BeloAdapterAssumption> = Object.freeze([
  {
    id: "OQ-1",
    estado: "cerrado",
    supuesto: "Moneda explícita ARS con exponente 2 (unidades menores enteras) en la demo.",
    referencia: "docs/arquitectura/04-contratos.md §1",
  },
  {
    id: "OQ-4",
    estado: "cerrado",
    supuesto:
      "Belo real deriva la idempotencia del transactionId cotizado (referencia_proveedor) y no recibe clave_idempotencia del cliente; el simulador persiste ambas y permite consultar por referencia_proveedor o referencia_externa.",
    referencia: "docs/arquitectura/04-contratos.md §4",
  },
  {
    id: "OQ-6",
    estado: "cerrado",
    supuesto:
      "Una cuenta personal en el MCP de Belo no expone tarjetas ni eventos de cobro; pagar_comercio, gestionar_tarjeta y eventos de cobro viven exclusivamente en el simulador.",
    referencia: "docs/arquitectura/04-contratos.md §4",
  },
  {
    id: "OQ-17",
    estado: "abierto_con_default",
    supuesto:
      "La comisión del proveedor se registra en cotizacion.comision, resultado_ejecucion.comision y auditoría, sin descontarse de la billetera del niño. Si la cotización devuelve un monto distinto del de la propuesta aprobada, no se confirma y requiere una nueva cotización.",
    referencia: "docs/arquitectura/04-contratos.md §4 / 03-estados-y-politicas.md §6.7",
  },
  {
    id: "OQ-18",
    estado: "abierto_con_default",
    supuesto:
      "Cuando el proveedor real devuelve approval: null en el confirm, se asume que no requiere segundo paso en la app y el estado se determina directamente por status (success -> confirmado, pending -> pendiente_proveedor por liquidacion).",
    referencia: "docs/arquitectura/04-contratos.md §4",
  },
  {
    id: "D18",
    estado: "cerrado",
    supuesto:
      "La transferencia directa del titular desde su cuenta Belo no nace de una propuesta infantil, no usa solicitud_ejecucion ni modifica la billetera del niño; registra su propia auditoría y rechaza confirmar si la cotización cambia o vence.",
    referencia: "docs/arquitectura/04-contratos.md §4 / docs/decisiones/0001-stack-backend.md §8",
  },
  {
    id: "BK-7-TARJETA",
    estado: "abierto_con_default",
    supuesto:
      "Con la tarjeta simulada congelada, el adaptador rechaza cotizar y confirmar pagar_comercio con cuenta_bloqueada_proveedor, sin persistir el rechazo (tras descongelar se reintenta con la misma clave). La transferencia no usa tarjeta y no se ve afectada. La billetera congelada sigue siendo guarda del orquestador.",
    referencia: "docs/arquitectura/04-contratos.md §4 (gestionar_tarjeta, solo simulador)",
  },
  {
    id: "BK-7-PENDIENTE",
    estado: "abierto_con_default",
    supuesto:
      "Un pendiente_proveedor se resuelve de forma persistente: resolverPendienteSimulado lo lleva a confirmado o rechazado (aprobacion_proveedor_rechazada), y consultar_operacion lo marca rechazado por aprobacion_proveedor_vencida cuando vence su expira_en.",
    referencia: "docs/decisiones/0001-stack-backend.md §8",
  },
]);

export type MockExecutionScenario =
  | {
      outcome: "confirmado";
      referencia_proveedor?: string;
      comision_unidades_menores?: number;
      monto_cotizado_override?: Monto;
    }
  | {
      outcome: "rechazado";
      motivo_rechazo: MotivoRechazoProveedor;
      referencia_proveedor?: string | null;
    }
  | {
      outcome: "pendiente_proveedor";
      causa_pendiente: CausaPendienteProveedor;
      referencia_proveedor?: string;
      ttl_ms?: number;
    }
  | {
      outcome: "incierto";
      causa_incertidumbre: CausaIncertidumbreProveedor;
      referencia_proveedor?: string | null;
      final_lookup_hallazgo?:
        | "encontrada_confirmada"
        | "encontrada_rechazada"
        | "encontrada_pendiente"
        | "no_encontrada";
      final_motivo_rechazo?: MotivoRechazoProveedor;
    };

export type MockLookupScenario = {
  hallazgo:
    | "encontrada_confirmada"
    | "encontrada_rechazada"
    | "encontrada_pendiente"
    | "no_encontrada"
    | "consulta_fallida";
  motivo_rechazo?: MotivoRechazoProveedor | null;
  expira_en?: string | null;
};

export type MockCardScenario = {
  resultado: "aplicado" | "ya_aplicado" | "rechazado" | "incierto";
  estado_tarjeta?: "activa" | "congelada" | "desconocido";
  reintentable?: boolean;
};

export class MockBeloScenarioRegistry {
  private readonly executionByKey = new Map<string, MockExecutionScenario>();
  private readonly lookupByKey = new Map<string, MockLookupScenario>();
  private readonly cardByKey = new Map<string, MockCardScenario>();

  public setExecutionScenario(targetKey: string, scenario: MockExecutionScenario): void {
    this.executionByKey.set(targetKey, scenario);
  }

  public getExecutionScenario(keys: Array<string | undefined | null>): MockExecutionScenario | undefined {
    for (const key of keys) {
      if (key && this.executionByKey.has(key)) {
        return this.executionByKey.get(key);
      }
    }
    return undefined;
  }

  public setLookupScenario(targetKey: string, scenario: MockLookupScenario): void {
    this.lookupByKey.set(targetKey, scenario);
  }

  public consumeLookupScenario(keys: Array<string | undefined | null>): MockLookupScenario | undefined {
    for (const key of keys) {
      if (key && this.lookupByKey.has(key)) {
        const value = this.lookupByKey.get(key);
        this.lookupByKey.delete(key);
        return value;
      }
    }
    return undefined;
  }

  public setCardScenario(targetKey: string, scenario: MockCardScenario): void {
    this.cardByKey.set(targetKey, scenario);
  }

  public getCardScenario(keys: Array<string | undefined | null>): MockCardScenario | undefined {
    for (const key of keys) {
      if (key && this.cardByKey.has(key)) {
        return this.cardByKey.get(key);
      }
    }
    return undefined;
  }

  public clearAll(): void {
    this.executionByKey.clear();
    this.lookupByKey.clear();
    this.cardByKey.clear();
  }
}
