import type { PeriodoSaldo } from "../contracts/types.ts";

type TipoPeriodo = PeriodoSaldo["tipo"];

const PERIOD_TYPES: ReadonlyArray<TipoPeriodo> = ["dia", "semana", "mes"];

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zonaHoraria: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(zonaHoraria);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zonaHoraria,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(zonaHoraria, formatter);
  }
  return formatter;
}

function localParts(utcMs: number, zonaHoraria: string): LocalDate & { hour: number; minute: number; second: number } {
  const parts = Object.fromEntries(
    formatterFor(zonaHoraria)
      .formatToParts(new Date(utcMs))
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, Number(p.value)])
  ) as Record<string, number>;
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Diferencia (ms) entre la hora local de la zona y UTC en el instante dado. */
function zoneOffsetMs(utcMs: number, zonaHoraria: string): number {
  const p = localParts(utcMs, zonaHoraria);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Instante UTC de la medianoche local del día indicado (acepta días fuera de rango, p. ej. 32). */
function localMidnightUtc(date: LocalDate, zonaHoraria: string): number {
  const guess = Date.UTC(date.year, date.month - 1, date.day);
  const firstOffset = zoneOffsetMs(guess, zonaHoraria);
  let result = guess - firstOffset;
  const secondOffset = zoneOffsetMs(result, zonaHoraria);
  if (secondOffset !== firstOffset) {
    result = guess - secondOffset;
  }
  return result;
}

/**
 * Límites `[desde, hasta)` del período calendario que contiene `instanteIso`, en la zona IANA de la
 * familia: día local, semana local de lunes a lunes y mes local.
 */
export function computePeriodBounds(
  tipo: TipoPeriodo,
  instanteIso: string,
  zonaHoraria: string
): { desde: string; hasta: string } {
  const instante = Date.parse(instanteIso);
  if (Number.isNaN(instante)) {
    throw new Error(`Instante inválido para calcular el período: '${instanteIso}'.`);
  }
  const local = localParts(instante, zonaHoraria);
  let inicio: LocalDate;
  let fin: LocalDate;
  if (tipo === "dia") {
    inicio = { year: local.year, month: local.month, day: local.day };
    fin = { year: local.year, month: local.month, day: local.day + 1 };
  } else if (tipo === "semana") {
    const diaSemana = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
    const desdeLunes = (diaSemana + 6) % 7;
    inicio = { year: local.year, month: local.month, day: local.day - desdeLunes };
    fin = { year: local.year, month: local.month, day: local.day - desdeLunes + 7 };
  } else {
    inicio = { year: local.year, month: local.month, day: 1 };
    fin = { year: local.year, month: local.month + 1, day: 1 };
  }
  return {
    desde: new Date(localMidnightUtc(inicio, zonaHoraria)).toISOString(),
    hasta: new Date(localMidnightUtc(fin, zonaHoraria)).toISOString(),
  };
}

/** Períodos vacíos (día, semana y mes) que contienen `instanteIso`. */
export function buildCurrentPeriods(
  instanteIso: string,
  zonaHoraria: string,
  limites: Partial<Record<TipoPeriodo, number | null>>,
  reservadoActivo: number = 0
): PeriodoSaldo[] {
  return PERIOD_TYPES.map((tipo) => ({
    tipo,
    zona_horaria: zonaHoraria,
    ...computePeriodBounds(tipo, instanteIso, zonaHoraria),
    gastado: 0,
    reservado: reservadoActivo,
    limite: limites[tipo] ?? null,
  }));
}

/**
 * Rota los períodos que ya terminaron antes de `instanteIso`: el período nuevo empieza con `gastado = 0` y con
 * `reservado` igual a las reservas todavía activas (siguen comprometiendo saldo en el período actual).
 * Los períodos vigentes se conservan sin cambios.
 */
export function rotatePeriods(
  periodos: ReadonlyArray<PeriodoSaldo>,
  instanteIso: string,
  reservadoActivo: number
): PeriodoSaldo[] {
  const instante = Date.parse(instanteIso);
  return periodos.map((p) => {
    // Solo se rota hacia adelante: una operación con hora anterior al período vigente (reloj desfasado,
    // mensaje atrasado) no borra los acumulados del período actual.
    if (instante < Date.parse(p.hasta)) {
      return p;
    }
    return {
      ...p,
      ...computePeriodBounds(p.tipo, instanteIso, p.zona_horaria),
      gastado: 0,
      reservado: reservadoActivo,
    };
  });
}

/** Límites `[desde, hasta)` de un mes local (`mes` 1..12) o de un año local (`mes = null`). */
export function localCalendarBounds(
  anio: number,
  mes: number | null,
  zonaHoraria: string
): { desde: string; hasta: string } {
  const inicio: LocalDate = { year: anio, month: mes ?? 1, day: 1 };
  const fin: LocalDate = mes === null ? { year: anio + 1, month: 1, day: 1 } : { year: anio, month: mes + 1, day: 1 };
  return {
    desde: new Date(localMidnightUtc(inicio, zonaHoraria)).toISOString(),
    hasta: new Date(localMidnightUtc(fin, zonaHoraria)).toISOString(),
  };
}
