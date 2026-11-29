import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import path from "node:path";
import { SolClient, SolError, splitSpeech } from "./sol-client.ts";
import { speechText } from "./speech-privacy.ts";

type Stage = "6_9" | "10_13" | "14_17";
interface Reply { wallet: string; stage: Stage; text: string; expires: number; attempted: boolean }
interface Usage { day: string; characters: number; kids: Record<string, { requests: number; characters: number }> }

/** Estado exclusivo de audio, separado del esquema financiero. Un proceso local por base. */
export class SpeechService {
  private readonly replies = new Map<string, Reply>();
  private readonly cache = new Map<string, Buffer>();
  private readonly client: SolClient | null;
  private readonly voices: Record<Stage, string>;
  private readonly enabled: boolean;
  private busy = false;
  private blockedUntil = 0;
  private lastCall = 0;
  private usage: Usage;

  constructor(env: Record<string, string | undefined>, private readonly usagePath: string | null,
    private readonly now: () => Date, fetchFn?: typeof fetch) {
    this.client = env.SOL_API_KEY ? new SolClient(env.SOL_API_KEY, fetchFn) : null;
    this.enabled = env.POMBO_VOICE_ENABLED === "true" && env.SOL_MINORS_TERMS_APPROVED === "true";
    this.voices = { "6_9": env.SOL_VOICE_BEBE ?? "", "10_13": env.SOL_VOICE_NINO ?? "", "14_17": env.SOL_VOICE_ADOLESCENTE ?? "" };
    this.usage = { day: "", characters: 0, kids: {} };
    if (usagePath && existsSync(usagePath)) {
      // Un archivo ilegible debe impedir gastar, no reiniciar los contadores.
      try { this.usage = JSON.parse(readFileSync(usagePath, "utf8")); }
      catch { this.blockedUntil = Infinity; }
      if (!this.validUsage(this.usage)) this.blockedUntil = Infinity;
    }
  }

  private validUsage(v: Usage): boolean {
    return typeof v?.day === "string" && Number.isSafeInteger(v.characters) && v.characters >= 0 &&
      !!v.kids && typeof v.kids === "object" && Object.values(v.kids).every(k => !!k && typeof k === "object" &&
        Number.isSafeInteger(k.characters) && k.characters >= 0 && Number.isSafeInteger(k.requests) && k.requests >= 0);
  }

  available(stage: Stage): boolean {
    return this.enabled && this.client !== null && !!this.voices[stage] && this.now().getTime() >= this.blockedUntil;
  }

  register(wallet: string, stage: Stage, text: string, privateValues: readonly string[]): string | null {
    if (!this.available(stage)) return null;
    const safe = speechText(text, privateValues);
    if (!safe) return null;
    const now = this.now().getTime();
    for (const [id, reply] of this.replies) if (reply.expires <= now) this.replies.delete(id);
    while (this.replies.size >= 256) this.replies.delete(this.replies.keys().next().value!);
    const id = randomUUID();
    this.replies.set(id, { wallet, stage, text: safe, expires: now + 600_000, attempted: false });
    return id;
  }

  owns(id: string, wallet: string): boolean {
    const r = this.replies.get(id);
    return !!r && r.wallet === wallet && r.expires > this.now().getTime();
  }

  private reserve(wallet: string, characters: number, requests: number): boolean {
    const day = this.now().toISOString().slice(0, 10);
    if (this.usage.day !== day) this.usage = { day, characters: 0, kids: {} };
    const kid = this.usage.kids[wallet] ?? { requests: 0, characters: 0 };
    if (kid.requests + requests > 8 || kid.characters + characters > 1500 || this.usage.characters + characters > 2500) return false;
    kid.requests += requests; kid.characters += characters;
    this.usage.kids[wallet] = kid; this.usage.characters += characters;
    if (this.usagePath) {
      mkdirSync(path.dirname(this.usagePath), { recursive: true });
      const temp = `${this.usagePath}.tmp`;
      writeFileSync(temp, JSON.stringify(this.usage), { mode: 0o600 });
      renameSync(temp, this.usagePath);
    }
    return true;
  }

  async *audio(id: string, wallet: string): AsyncGenerator<Uint8Array> {
    const reply = this.replies.get(id);
    if (!reply || !this.owns(id, wallet) || !this.available(reply.stage)) return;
    const key = createHash("sha256").update(`${this.voices[reply.stage]}:${reply.text}`).digest("hex");
    const cached = this.cache.get(key);
    if (cached) { yield cached; return; }
    const now = this.now().getTime();
    if (reply.attempted || this.busy || now - this.lastCall < 600) return;
    this.busy = true;
    try {
      const chunks = splitSpeech(reply.text);
      const length = Array.from(reply.text).length;
      const balance = await this.client!.metadata("/v1/balance") as { free_remaining?: number; subscription_remaining?: number; topup_remaining?: number };
      // Sol documenta que consume primero free_remaining; nunca usar characters_remaining
      // (incluye créditos de suscripción). Comprobar de nuevo antes de cada síntesis.
      if (!Number.isSafeInteger(balance.free_remaining) || balance.free_remaining! < length) return;
      if (!this.reserve(wallet, length, chunks.length)) return;
      // No consume la respuesta al consultar saldo o rechazar la reserva. Después de
      // solicitar síntesis no se reintenta: el proveedor puede haber consumido caracteres.
      reply.attempted = true;
      const audio: Uint8Array[] = [];
      let size = 0;
      for (const text of chunks) {
        // Reserva global de una sola síntesis en curso; el siguiente fragmento respeta 2 req/s.
        const wait = Math.max(0, 600 - (this.now().getTime() - this.lastCall));
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
        this.lastCall = this.now().getTime();
        for await (const chunk of this.client!.speech(text, this.voices[reply.stage])) {
          size += chunk.length;
          if (size > 4_000_000) throw new SolError();
          audio.push(chunk); yield chunk;
        }
      }
      if (size <= 256_000) {
        while (this.cache.size >= 16) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, Buffer.concat(audio));
      }
    } catch (e) {
      if (e instanceof SolError && (e.status === 401 || e.status === 402)) this.blockedUntil = Infinity;
      else if (e instanceof SolError && e.status === 429) this.blockedUntil = this.now().getTime() + e.retryAfterMs;
      // Fallo silencioso en el producto. Nunca copiar errores/cuerpos del proveedor a logs o HTTP.
    } finally { this.busy = false; }
  }
}
