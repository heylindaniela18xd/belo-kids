export class SolError extends Error {
  constructor(public readonly status = 0, public readonly retryAfterMs = 60_000) {
    super("Audio de Pombo no disponible");
  }
}

/** Unicode, sin pérdida: una frase mayor que el máximo se divide por espacios. */
export function splitSpeech(text: string, max = 3000): string[] {
  const chunks: string[] = [];
  let rest = Array.from(text);
  while (rest.length > max) {
    const window = rest.slice(0, max).join("");
    const boundaries = [...window.matchAll(/[.!?…](?:\s+|$)/gu)];
    const sentence = boundaries.at(-1);
    const index = sentence ? Array.from(window.slice(0, sentence.index + sentence[0].length)).length
      : Math.max(1, window.lastIndexOf(" ") > 0 ? Array.from(window.slice(0, window.lastIndexOf(" ") + 1)).length : max);
    chunks.push(rest.slice(0, index).join(""));
    rest = rest.slice(index);
  }
  if (rest.length) chunks.push(rest.join(""));
  return chunks;
}

export class SolClient {
  constructor(private readonly key: string, private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = 15_000) {}

  async metadata(path: "/v1/voices" | "/v1/tts/controls" | "/v1/balance"): Promise<unknown> {
    try {
      const response = await this.fetchFn(`https://api.buildsol.ai${path}`, {
        headers: { Authorization: `Bearer ${this.key}` }, signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
      this.assertOk(response);
      return await response.json();
    } catch (e) { throw e instanceof SolError ? e : new SolError(); }
  }

  private assertOk(response: Response): void {
    if (response.ok) return;
    const retry = response.headers.get("retry-after");
    const seconds = retry ? Number(retry) : NaN;
    const wait = Number.isFinite(seconds) ? seconds * 1000 : retry ? Date.parse(retry) - Date.now() : 60_000;
    void response.body?.cancel();
    throw new SolError(response.status, Math.max(1000, Number.isFinite(wait) ? wait : 60_000));
  }

  async *speech(text: string, voiceId: string): AsyncGenerator<Uint8Array> {
    // El reloj cubre cabeceras y cuerpo, también un stream que nunca termina.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await this.fetchFn("https://api.buildsol.ai/v1/text-to-speech", {
        method: "POST", headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice_id: voiceId, speed: 1, output_format: "mp3" }),
        signal: controller.signal, redirect: "error",
      });
      this.assertOk(response);
      if (response.headers.get("content-type")?.split(";")[0] !== "audio/mpeg" || !response.body) throw new SolError();
      reader = response.body.getReader();
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4_000_000) throw new SolError();
        yield value;
      }
      if (!bytes) throw new SolError();
    } catch (e) { throw e instanceof SolError ? e : new SolError(); }
    finally { clearTimeout(timer); controller.abort(); await reader?.cancel().catch(() => {}); }
  }
}
