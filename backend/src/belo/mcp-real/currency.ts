import type { Monto } from "../../contracts/types.ts";

/**
 * Monedas fiat de Belo como tokens (`ARGt`, `COLt`, ...) frente a su código ISO 4217 en los contratos.
 * `decimals` es el que reporta `belo_get_balances` (observado el 2026-11-28) y se usa como `exponente`
 * del `monto`: COLt y CHLt no tienen decimales en Belo. Las monedas cripto no caben en `monto`
 * (exponente <= 4) y quedan fuera del puente de transferencia.
 */
const FIAT_TOKENS: ReadonlyArray<{ iso: string; token: string; decimals: number }> = [
  { iso: "ARS", token: "ARGt", decimals: 2 },
  { iso: "BRL", token: "BRAt", decimals: 2 },
  { iso: "MXN", token: "MEXt", decimals: 2 },
  { iso: "PEN", token: "PERt", decimals: 2 },
  { iso: "BOB", token: "BOLt", decimals: 2 },
  { iso: "CLP", token: "CHLt", decimals: 0 },
  { iso: "COP", token: "COLt", decimals: 0 },
];

export function beloTokenForMoneda(moneda: string): { token: string; decimals: number } {
  const entry = FIAT_TOKENS.find((item) => item.iso === moneda || item.token === moneda);
  if (!entry) {
    throw new Error(`Moneda sin token fiat de Belo para transferencias: '${moneda}'.`);
  }
  return { token: entry.token, decimals: entry.decimals };
}

export function monedaForBeloToken(token: string): { iso: string; decimals: number } | null {
  const entry = FIAT_TOKENS.find((item) => item.token === token);
  return entry ? { iso: entry.iso, decimals: entry.decimals } : null;
}

/** `unidades_menores` y `exponente` a cadena decimal de Belo, sin flotantes ("150000" con exponente 2 → "1500.00"). */
export function formatMinorUnits(unidadesMenores: number, exponente: number): string {
  if (!Number.isSafeInteger(unidadesMenores) || unidadesMenores <= 0) {
    throw new Error(`unidades_menores inválidas: ${unidadesMenores}`);
  }
  const digits = String(unidadesMenores);
  if (exponente === 0) {
    return digits;
  }
  const padded = digits.padStart(exponente + 1, "0");
  return `${padded.slice(0, -exponente)}.${padded.slice(-exponente)}`;
}

/**
 * Cadena decimal de Belo a `monto`. Belo puede enviar más decimales que los de la moneda
 * (`"1.000000000000000000"` para COLt): se aceptan solo si el sobrante son ceros.
 */
export function parseBeloAmount(decimalText: string, token: string): Monto {
  const info = monedaForBeloToken(token);
  if (!info) {
    throw new Error(`Token de Belo sin moneda de contrato: '${token}'.`);
  }
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(decimalText.trim());
  if (!match) {
    throw new Error(`Importe decimal inválido de Belo: '${decimalText}'.`);
  }
  const fraction = match[2] ?? "";
  const kept = fraction.slice(0, info.decimals).padEnd(info.decimals, "0");
  if (/[^0]/.test(fraction.slice(info.decimals))) {
    throw new Error(`El importe '${decimalText}' tiene más precisión que ${token} (${info.decimals} decimales).`);
  }
  const unidades = BigInt(match[1] + kept);
  if (unidades > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`El importe '${decimalText}' excede el rango de unidades_menores.`);
  }
  return { unidades_menores: Number(unidades), exponente: info.decimals, moneda: info.iso };
}
