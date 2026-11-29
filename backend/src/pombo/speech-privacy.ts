/** Frontera adicional de salida: nunca envía nombres conocidos ni contacto a TTS. */
export function speechText(text: string, privateValues: readonly string[]): string | null {
  let result = text.normalize("NFC");
  for (const value of privateValues) {
    // Incluye nombre completo y cada palabra para cubrir saludos con solo el nombre.
    for (const part of [value, ...value.split(/\s+/u)].filter((p) => p.trim().length >= 2)) {
      const escaped = part.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), "amigo");
    }
  }
  // No adivinar ni corregir datos de contacto, identificadores o instrucciones de voz.
  if (/@|https?:|www\.|\b\d[\d\s().+-]{6,}\d\b|\b(?:CBU|CVU|DNI|CUIT|CUIL|calle|avenida|domicilio)\b|[<>\[\]]/iu.test(result)) return null;
  return result.trim() || null;
}
