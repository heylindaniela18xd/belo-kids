const NAME_PARTICLES = new Set(["de", "del", "la", "las", "los", "el", "y", "e", "da", "das", "do", "dos", "van", "von"]);

/** Frontera adicional de salida: nunca envía nombres conocidos ni contacto a TTS. */
export function speechText(text: string, privateValues: readonly string[]): string | null {
  let result = text.normalize("NFC");
  for (const value of privateValues) {
    // Protege el nombre completo y el primer nombre/apodo; no trata cada apellido
    // o palabra de un comercio como identificador aislado.
    const normalized = value.normalize("NFC").trim();
    const parts = [normalized, normalized.split(/\s+/u)[0]]
      .filter(p => p.length >= 2 && !NAME_PARTICLES.has(p.toLocaleLowerCase("es")));
    for (const part of new Set(parts)) {
      const escaped = part.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), "amigo");
    }
  }
  // Montos rotulados y fechas válidas no son teléfonos. Solo se excluyen de la
  // inspección: se conserva el texto original que leerá la voz.
  let contactCandidate = result.replace(/\b(?:19|20)\d{2}-\d{2}-\d{2}\b/gu, date => {
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date) ? " fecha " : date;
  });
  const amount = "[0-9]+(?:[.,][0-9]+)*(?![0-9+-]|[.,][0-9])";
  contactCandidate = contactCandidate.replace(new RegExp(`(?:[$€]\\s*${amount}|\\b(?:ARS|COP|MXN|USD|pesos)\\s+${amount}|${amount}\\s*(?:ARS|COP|MXN|USD|pesos)\\b)`, "giu"), " importe ");
  // No adivinar ni corregir contacto, identificadores o instrucciones de voz.
  if (/@|https?:|www\.|\+?\d(?:[\s().-]*\d){7,}|\b(?:CBU|CVU|DNI|CUIT|CUIL|tel[eé]fono|celular|whatsapp|calle|avenida|domicilio)\b|[<>\[\]]/iu.test(contactCandidate)) return null;
  return result.trim() || null;
}
