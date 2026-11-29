/**
 * Lectura de los resultados de herramientas del MCP real de Belo.
 *
 * Belo responde con un bloque de texto: JSON si la llamada salió bien, o un texto con este formato si falló
 * (observado el 2026-11-28, `.ai/spikes/belo-mcp-estudio.md` §6 y §13):
 *
 *   belo call failed: <mensaje>
 *   hint: <qué hacer>
 *   code: <código> (for you only ...)
 *
 * El confirm que pide aprobación por enlace también llega como error (`code: approval_required`), con la URL
 * de Belo y su vencimiento en el texto. No es un fallo: no se ejecutó nada y se espera al titular.
 */

export interface BeloToolCallResult {
  readonly isError: boolean;
  readonly text: string;
}

/** Llama una herramienta `belo_*` y devuelve su texto. Una excepción indica un problema de transporte. */
export interface BeloToolCaller {
  callTool(name: string, args: Record<string, unknown>): Promise<BeloToolCallResult>;
}

export type BeloToolOutcome =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly code: string | null;
      readonly message: string;
      readonly approvalUrl: string | null;
      readonly approvalExpiresAt: string | null;
      /**
       * `transactionId` que repite el texto de `approval_required` ("... with the same transactionId (<uuid>) ..."),
       * extraído con un patrón anclado fuera de la línea del enlace; `null` si falta o aparece más de uno.
       */
      readonly approvalTransactionId: string | null;
    };

const CODE_RE = /^code:\s*([a-z0-9_]+)/im;
const APPROVAL_URL_RE =
  /^https:\/\/bifrost\.belo\.app\/oauth\/consent\/transactions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPIRES_RE = /expires at\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/i;

export function parseBeloToolResult(result: BeloToolCallResult): BeloToolOutcome {
  if (!result.isError) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      throw new BeloResponseError(`Respuesta de Belo no es JSON: ${result.text.slice(0, 120)}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new BeloResponseError("Respuesta de Belo no es un objeto JSON.");
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  }

  const code = CODE_RE.exec(result.text)?.[1] ?? null;
  const firstLine = result.text.split(/\r?\n/, 1)[0] ?? "";
  const message = firstLine.replace(/^belo call failed:\s*/i, "").trim();
  return {
    ok: false,
    code,
    message,
    approvalUrl: code === "approval_required" ? extractApprovalUrl(result.text) : null,
    approvalExpiresAt: code === "approval_required" ? (EXPIRES_RE.exec(result.text)?.[1] ?? null) : null,
    approvalTransactionId: code === "approval_required" ? extractApprovalTransactionId(result.text) : null,
  };
}

const TRANSACTION_ID_RE =
  /\btransactionId \(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

/** Un único `transactionId (<uuid>)` en las líneas que no son el enlace, normalizado a minúsculas. */
function extractApprovalTransactionId(text: string): string | null {
  const ids = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (APPROVAL_URL_RE.test(line.trim())) {
      continue;
    }
    for (const match of line.matchAll(TRANSACTION_ID_RE)) {
      ids.add(match[1]!.toLowerCase());
    }
  }
  return ids.size === 1 ? [...ids][0]! : null;
}

/** Exactamente una línea con el enlace de consentimiento de Belo; cualquier otra forma se descarta. */
function extractApprovalUrl(text: string): string | null {
  const matches = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => APPROVAL_URL_RE.test(line));
  return matches.length === 1 ? matches[0]! : null;
}

/** La respuesta de Belo no tiene la forma esperada. */
export class BeloResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BeloResponseError";
  }
}

/** Belo rechazó la llamada con un código conocido. Nada se cobró en una lectura o cotización. */
export class BeloToolError extends Error {
  public readonly code: string | null;

  constructor(code: string | null, message: string) {
    super(message);
    this.name = "BeloToolError";
    this.code = code;
  }
}

export function requireString(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new BeloResponseError(`Falta el campo '${key}' en la respuesta de Belo.`);
  }
  return value;
}
