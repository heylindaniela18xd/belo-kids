import type { AnnualTaxReportView, MonthlyStatementView } from "../ledger/service.ts";

const FORMULA_PREFIX = /^[\s\u00A0]*[=+\-@\t\r\uFF1D]/;

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (safe.includes(",") || safe.includes("\"") || safe.includes("\n") || safe.includes("\r")) {
    return `"${safe.replace(/"/g, "\"\"")}"`;
  }
  return safe;
}

function formatDecimalAmount(minorUnits: number, exponent: number): string {
  const sign = minorUnits < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minorUnits));
  if (exponent <= 0) {
    return `${sign}${abs}`;
  }
  const str = String(abs).padStart(exponent + 1, "0");
  const intPart = str.slice(0, str.length - exponent);
  const fracPart = str.slice(str.length - exponent);
  return `${sign}${intPart}.${fracPart}`;
}

export function formatMonthlyStatementCsv(view: MonthlyStatementView): string {
  const lines: string[] = [
    ["fecha_utc", "movimiento_id", "tipo", "etiqueta", "monto", "moneda"].join(","),
  ];

  for (const mov of view.movimientos) {
    lines.push(
      [
        csvCell(mov.ts),
        csvCell(mov.movimiento_id),
        csvCell(mov.tipo),
        csvCell(mov.etiqueta),
        csvCell(formatDecimalAmount(mov.unidades_menores, mov.exponente)),
        csvCell(mov.moneda),
      ].join(",")
    );
  }

  lines.push("");
  lines.push(
    [
      csvCell("RESUMEN_CIERRE"),
      csvCell(view.periodo_mes),
      csvCell("disponible_cierre"),
      csvCell("ahorrado_en_metas_cierre"),
      csvCell(formatDecimalAmount(view.disponible_cierre, view.exponente)),
      csvCell(formatDecimalAmount(view.ahorrado_en_metas_cierre, view.exponente)),
    ].join(",")
  );

  return `${lines.join("\r\n")}\r\n`;
}

export function formatAnnualTaxReportCsv(view: AnnualTaxReportView): string {
  const rows: Array<[string, string | number]> = [
    ["campo", "valor"],
    ["billetera_id", view.billetera_id],
    ["familia_id", view.familia_id],
    ["anio_fiscal", view.anio_fiscal],
    ["titular_responsable_id", view.titular_responsable_id],
    ["moneda", view.moneda],
    ["cantidad_movimientos", view.cantidad_movimientos],
    ["total_mesadas", formatDecimalAmount(view.total_mesadas_unidades_menores, view.exponente)],
    ["total_compras", formatDecimalAmount(view.total_compras_unidades_menores, view.exponente)],
    [
      "total_ahorrado_metas",
      formatDecimalAmount(view.total_ahorrado_metas_unidades_menores, view.exponente),
    ],
    ["saldo_cierre_disponible", formatDecimalAmount(view.saldo_cierre_unidades_menores, view.exponente)],
    ["rendimientos_estimados", "0.00"],
    ["retenciones_fiscales", "0.00"],
  ];

  return `${rows.map(([k, v]) => `${csvCell(k)},${csvCell(v)}`).join("\r\n")}\r\n`;
}
