const NAME_PARTICLES = new Set(["de", "del", "la", "las", "los", "el", "y", "e", "da", "das", "do", "dos", "van", "von"]);

/** Frontera adicional de salida: nunca envía nombres conocidos ni contacto a TTS. */
export function speechText(text: string, privateValues: readonly string[]): string | null {
  let result = text.normalize("NFC");
  for (const value of privateValues) {
    // El nombre completo sigue protegido; las partículas aisladas son lenguaje común.
    const normalized = value.normalize("NFC").trim();
    const parts = [normalized, ...normalized.split(/\s+/u)]
      .filter(p => p.length >= 2 && !NAME_PARTICLES.has(p.toLocaleLowerCase("es")));
    for (const part of new Set(parts)) {
      const escaped = part.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), "amigo");
    }
  }
  // No adivinar ni corregir datos de contacto, identificadores o instrucciones de voz.
  if (/@|https?:|www\.|\b\d[\d\s().+-]{6,}\d\b|\b(?:CBU|CVU|DNI|CUIT|CUIL|calle|avenida|domicilio)\b|[<>\[\]]/iu.test(result)) return null;
  return result.trim() || null;
}
