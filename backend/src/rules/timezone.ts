export interface LocalTimeParts {
  hour: number;
  minute: number;
  minutesOfDay: number;
  hhmm: string;
}

export function parseHhMmToMinutes(hhmm: string): number {
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Formato de hora inválido '${hhmm}'. Se esperaba HH:MM (00:00..23:59).`);
  }
  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  return hours * 60 + minutes;
}

export function getLocalTimeInZone(isoTimestamp: string, timeZone: string): LocalTimeParts {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Timestamp ISO inválido: '${isoTimestamp}'`);
  }

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const hourPart = parts.find((part) => part.type === "hour")?.value;
  const minutePart = parts.find((part) => part.type === "minute")?.value;

  if (!hourPart || !minutePart) {
    throw new Error(`No fue posible extraer hora local en zona '${timeZone}' para '${isoTimestamp}'.`);
  }

  const rawHour = Number.parseInt(hourPart, 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number.parseInt(minutePart, 10);
  const minutesOfDay = hour * 60 + minute;
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  return {
    hour,
    minute,
    minutesOfDay,
    hhmm,
  };
}

/**
 * Indica si la hora local cae en la franja bloqueada `[desde, hasta)`.
 * - `desde < hasta`: franja dentro del mismo día (08:00-14:00).
 * - `hasta < desde`: franja nocturna que cruza medianoche (22:00-07:00).
 * - `desde == hasta`: bloquea el día completo (24 h). Es la forma de expresar "todo el día" con una sola
 *   regla; para no bloquear nada, la regla se desactiva (`activa: false`).
 */
export function isTimeWithinBlockedWindow(
  currentMinutes: number,
  desdeHhMm: string,
  hastaHhMm: string
): boolean {
  const desdeMin = parseHhMmToMinutes(desdeHhMm);
  const hastaMin = parseHhMmToMinutes(hastaHhMm);

  if (desdeMin === hastaMin) {
    return true;
  }

  // Rango diurno dentro del mismo día (ej. 08:00 a 14:00): [desde, hasta)
  if (desdeMin < hastaMin) {
    return currentMinutes >= desdeMin && currentMinutes < hastaMin;
  }

  // Rango nocturno que cruza medianoche (ej. 22:00 a 07:00): >= 22:00 o < 07:00
  return currentMinutes >= desdeMin || currentMinutes < hastaMin;
}
