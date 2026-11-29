import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export type AppEnv = "local" | "development" | "test" | "production";
export type BeloProviderMode = "mock" | "real";
export type PomboProviderMode = "mock" | "gemini";

export interface BackendEnvConfig {
  appEnv: AppEnv;
  host: string;
  port: number;
  demoDbPath: string;
  beloProvider: BeloProviderMode;
  beloRealEnabled: boolean;
  beloMcpUrl: string | null;
  beloOauthRedirectUri: string | null;
  beloOauthClientId: string | null;
  beloTokenPath: string | null;
  beloAllowedBelotags: ReadonlyArray<string>;
  beloMaxTransferMinorUnits: number | null;
  pomboProvider: PomboProviderMode;
  pomboModel: string | null;
  pomboTimeoutMs: number;
  pomboForceMock: boolean;
  /** Habilita `POST /v1/demo/reset`; solo con APP_ENV local o test. */
  demoResetEnabled: boolean;
}

export class ConfigValidationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ConfigValidationError";
    this.code = code;
  }
}

export interface LoadEnvOptions {
  /** Solo para pruebas unitarias de permisos POSIX cuando se ejecutan en plataformas como Windows. */
  platform?: NodeJS.Platform;
  /**
   * Solo para pruebas unitarias de permisos de archivo (p. ej. simular 0o644 vs 0o600).
   * Nunca debe pasarse en código de producción.
   */
  tokenFileModeOverride?: number;
  /** Solo para pruebas unitarias en sistemas Windows sin privilegios de creación de symlinks. */
  realpathResolver?: (targetPath: string) => string;
}

const VALID_APP_ENVS = new Set<AppEnv>(["local", "development", "test", "production"]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
// `b2b.belo.app` es el host real del MCP (documentación oficial de Belo para agentes, hackathon 27/11).
const ALLOWED_BELO_MCP_HOSTS = new Set(["b2b.belo.app"]);
const BELOTAG_PATTERN = /^@?[A-Za-z0-9_.-]{3,64}$/;

/**
 * Deriva la raíz del repositorio a partir de `import.meta.dirname` (independiente de `process.cwd()`),
 * funcionando tanto desde `backend/src/...` como desde `backend/dist/src/...`.
 */
export function resolveRepoRootFromModuleDir(
  moduleDir: string = import.meta.dirname,
  markerPaths: readonly string[] = ["contracts/v1", "prompts/pombo/v1"]
): string {
  let current = path.resolve(moduleDir);
  for (let depth = 0; depth < 6; depth += 1) {
    if (markerPaths.every(marker => existsSync(path.join(current, marker)))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(moduleDir, "..", "..", "..");
}

/**
 * Resuelve enlaces simbólicos (`realpathSync`) sobre el ancestro existente más cercano de `targetPath`,
 * reconstruyendo los segmentos finales aún no creados. Así detecta cualquier symlink intermedio que
 * apunte hacia dentro o fuera del árbol del repositorio.
 */
export function resolveCanonicalPathWithSymlinks(
  targetPath: string,
  realpathFn: (p: string) => string = realpathSync.native ?? realpathSync
): string {
  const absoluteTarget = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let cursor = absoluteTarget;

  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  let canonicalBase = cursor;
  try {
    canonicalBase = realpathFn(cursor);
  } catch {
    canonicalBase = path.resolve(cursor);
  }

  return trailingSegments.length > 0
    ? path.join(canonicalBase, ...trailingSegments)
    : canonicalBase;
}

export function normalizePathForPlatformComparison(
  resolvedPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const normalized = path.normalize(resolvedPath).replace(/[\\/]+$/, "");
  if (platform === "win32" || platform === "darwin") {
    return normalized.toLowerCase();
  }
  return normalized;
}

export function isPathInsideRepo(
  targetPath: string,
  repoRoot: string,
  platform: NodeJS.Platform = process.platform,
  realpathFn?: (p: string) => string
): boolean {
  const canonicalTarget = normalizePathForPlatformComparison(
    resolveCanonicalPathWithSymlinks(targetPath, realpathFn),
    platform
  );
  const canonicalRoot = normalizePathForPlatformComparison(
    resolveCanonicalPathWithSymlinks(repoRoot, realpathFn),
    platform
  );

  if (canonicalTarget === canonicalRoot) {
    return true;
  }

  const rootWithSep = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : canonicalRoot + path.sep;
  return canonicalTarget.startsWith(rootWithSep);
}

function isValidUrlWithProtocol(raw: string, allowedProtocols: string[]): URL | null {
  try {
    const parsed = new URL(raw);
    if (!allowedProtocols.includes(parsed.protocol)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function resolveExistingFileMode(targetPath: string): number | null {
  try {
    return statSync(targetPath).mode;
  } catch {
    return null;
  }
}

export function loadEnvConfig(
  rawEnv: Record<string, string | undefined> = process.env,
  repoRoot: string = resolveRepoRootFromModuleDir(import.meta.dirname),
  options: LoadEnvOptions = {}
): BackendEnvConfig {
  const platform = options.platform ?? process.platform;
  const appEnvRaw = (rawEnv.APP_ENV ?? "development").trim() as AppEnv;
  if (!VALID_APP_ENVS.has(appEnvRaw)) {
    throw new ConfigValidationError(
      "INVALID_APP_ENV",
      `APP_ENV inválido (${appEnvRaw}). Valores permitidos: local, development, test, production.`
    );
  }

  const host = (rawEnv.HOST ?? "127.0.0.1").trim();
  const portRaw = (rawEnv.PORT ?? "3000").trim();
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigValidationError("INVALID_PORT", `PORT inválido (${portRaw}). Debe ser un entero entre 1 y 65535.`);
  }

  const demoDbPathInput = (rawEnv.DEMO_DB_PATH ?? "backend/data/demo.sqlite").trim();
  const demoDbPath = demoDbPathInput === ":memory:" ? ":memory:" : path.resolve(repoRoot, demoDbPathInput);

  const beloProviderRaw = (rawEnv.BELO_PROVIDER ?? "mock").trim();
  if (beloProviderRaw !== "mock" && beloProviderRaw !== "real") {
    throw new ConfigValidationError(
      "INVALID_BELO_PROVIDER",
      `BELO_PROVIDER inválido (${beloProviderRaw}). Solo se permite 'mock' o 'real'.`
    );
  }

  const beloRealEnabledRaw = (rawEnv.BELO_REAL_ENABLED ?? "false").trim().toLowerCase();
  if (beloRealEnabledRaw !== "true" && beloRealEnabledRaw !== "false") {
    throw new ConfigValidationError(
      "INVALID_BELO_REAL_ENABLED",
      `BELO_REAL_ENABLED inválido (${beloRealEnabledRaw}). Solo se permite 'true' o 'false'.`
    );
  }
  const beloRealEnabled = beloRealEnabledRaw === "true";

  if (beloProviderRaw === "real" && !beloRealEnabled) {
    throw new ConfigValidationError(
      "BELO_PROVIDER_REQUIRES_REAL_ENABLED",
      "BELO_PROVIDER=real requiere BELO_REAL_ENABLED=true y configuración local verificada."
    );
  }

  const beloMcpUrl = (rawEnv.BELO_MCP_URL ?? "").trim() || null;
  const beloOauthRedirectUri = (rawEnv.BELO_OAUTH_REDIRECT_URI ?? "").trim() || null;
  const beloOauthClientId = (rawEnv.BELO_OAUTH_CLIENT_ID ?? "").trim() || null;
  const beloTokenPath = (rawEnv.BELO_TOKEN_PATH ?? "").trim() || null;

  const rawBelotags = (rawEnv.BELO_ALLOWED_BELOTAGS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  for (const tag of rawBelotags) {
    if (!BELOTAG_PATTERN.test(tag)) {
      throw new ConfigValidationError(
        "BELO_REAL_INVALID_BELOTAG",
        `Belotag permitido inválido en BELO_ALLOWED_BELOTAGS: '${tag}'.`
      );
    }
  }

  const maxTransferRaw = (rawEnv.BELO_MAX_TRANSFER_MINOR_UNITS ?? "").trim();
  let beloMaxTransferMinorUnits: number | null = null;
  if (maxTransferRaw.length > 0) {
    const parsedMax = Number.parseInt(maxTransferRaw, 10);
    if (!Number.isInteger(parsedMax) || parsedMax <= 0 || String(parsedMax) !== maxTransferRaw) {
      throw new ConfigValidationError(
        "BELO_REAL_INVALID_MAX_TRANSFER",
        `BELO_MAX_TRANSFER_MINOR_UNITS inválido (${maxTransferRaw}). Debe ser un entero positivo en unidades menores.`
      );
    }
    beloMaxTransferMinorUnits = parsedMax;
  }

  if (beloRealEnabled) {
    if (appEnvRaw !== "local") {
      throw new ConfigValidationError(
        "BELO_REAL_REQUIRES_LOCAL_ENV",
        "BELO_REAL_ENABLED=true solo está permitido cuando APP_ENV=local."
      );
    }

    if (host !== "127.0.0.1") {
      throw new ConfigValidationError(
        "BELO_REAL_REQUIRES_LOOPBACK_HOST",
        `BELO_REAL_ENABLED=true exige HOST=127.0.0.1 (recibido: ${host}).`
      );
    }

    const parsedMcpUrl = beloMcpUrl ? isValidUrlWithProtocol(beloMcpUrl, ["https:"]) : null;
    if (!parsedMcpUrl) {
      throw new ConfigValidationError(
        "BELO_REAL_INVALID_MCP_URL",
        "BELO_REAL_ENABLED=true exige BELO_MCP_URL con esquema https:// válido."
      );
    }

    if (!ALLOWED_BELO_MCP_HOSTS.has(parsedMcpUrl.hostname.toLowerCase())) {
      throw new ConfigValidationError(
        "BELO_REAL_UNTRUSTED_MCP_HOST",
        `BELO_REAL_ENABLED=true solo admite hosts MCP autorizados (${[...ALLOWED_BELO_MCP_HOSTS].join(", ")}), recibido '${parsedMcpUrl.hostname}'.`
      );
    }

    const parsedRedirect = beloOauthRedirectUri
      ? isValidUrlWithProtocol(beloOauthRedirectUri, ["http:", "https:"])
      : null;
    if (!parsedRedirect || !LOCAL_HOSTS.has(parsedRedirect.hostname)) {
      throw new ConfigValidationError(
        "BELO_REAL_INVALID_REDIRECT_URI",
        "BELO_REAL_ENABLED=true exige BELO_OAUTH_REDIRECT_URI apuntando a 127.0.0.1 o localhost."
      );
    }

    if (!beloTokenPath || !path.isAbsolute(beloTokenPath)) {
      throw new ConfigValidationError(
        "BELO_REAL_TOKEN_PATH_NOT_ABSOLUTE",
        "BELO_REAL_ENABLED=true exige BELO_TOKEN_PATH como ruta absoluta."
      );
    }

    if (isPathInsideRepo(beloTokenPath, repoRoot, platform, options.realpathResolver)) {
      throw new ConfigValidationError(
        "BELO_REAL_TOKEN_PATH_INSIDE_REPO",
        "BELO_REAL_ENABLED=true prohíbe ubicar BELO_TOKEN_PATH dentro del árbol del repositorio (incluyendo enlaces simbólicos o variaciones de mayúsculas)."
      );
    }

    const fileMode =
      options.tokenFileModeOverride !== undefined
        ? options.tokenFileModeOverride
        : platform !== "win32"
          ? resolveExistingFileMode(beloTokenPath)
          : null;

    if (fileMode !== null && (fileMode & 0o077) !== 0) {
      throw new ConfigValidationError(
        "BELO_REAL_TOKEN_PATH_INSECURE_PERMISSIONS",
        "BELO_REAL_ENABLED=true exige permisos privados (0600/0700) en BELO_TOKEN_PATH."
      );
    }

    if (rawBelotags.length === 0) {
      throw new ConfigValidationError(
        "BELO_REAL_MISSING_ALLOWED_BELOTAGS",
        "BELO_REAL_ENABLED=true exige configurar al menos un destinatario en BELO_ALLOWED_BELOTAGS."
      );
    }

    if (beloMaxTransferMinorUnits === null || beloMaxTransferMinorUnits <= 0) {
      throw new ConfigValidationError(
        "BELO_REAL_MISSING_MAX_TRANSFER",
        "BELO_REAL_ENABLED=true exige configurar un tope positivo en BELO_MAX_TRANSFER_MINOR_UNITS."
      );
    }
  }

  const pomboProviderRaw = (rawEnv.POMBO_PROVIDER ?? "mock").trim();
  if (pomboProviderRaw !== "mock" && pomboProviderRaw !== "gemini") {
    throw new ConfigValidationError(
      "INVALID_POMBO_PROVIDER",
      `POMBO_PROVIDER inválido (${pomboProviderRaw}). Solo se permite 'mock' o 'gemini'.`
    );
  }

  const pomboTimeoutRaw = (rawEnv.POMBO_TIMEOUT_MS ?? "2500").trim();
  const pomboTimeoutMs = Number.parseInt(pomboTimeoutRaw, 10);
  if (!Number.isInteger(pomboTimeoutMs) || pomboTimeoutMs < 100 || pomboTimeoutMs > 30000) {
    throw new ConfigValidationError(
      "INVALID_POMBO_TIMEOUT",
      `POMBO_TIMEOUT_MS inválido (${pomboTimeoutRaw}). Debe ser un entero entre 100 y 30000 ms.`
    );
  }

  const pomboForceMockRaw = (rawEnv.POMBO_FORCE_MOCK ?? "true").trim().toLowerCase();
  if (pomboForceMockRaw !== "true" && pomboForceMockRaw !== "false") {
    throw new ConfigValidationError(
      "INVALID_POMBO_FORCE_MOCK",
      `POMBO_FORCE_MOCK inválido (${pomboForceMockRaw}). Solo se permite 'true' o 'false'.`
    );
  }
  const pomboForceMock = pomboForceMockRaw === "true";
  const pomboModel = (rawEnv.POMBO_MODEL ?? "").trim() || null;

  const demoResetEnabledRaw = (rawEnv.DEMO_RESET_ENABLED ?? "false").trim().toLowerCase();
  if (demoResetEnabledRaw !== "true" && demoResetEnabledRaw !== "false") {
    throw new ConfigValidationError(
      "INVALID_DEMO_RESET_ENABLED",
      `DEMO_RESET_ENABLED inválido (${demoResetEnabledRaw}). Solo se permite 'true' o 'false'.`
    );
  }
  const demoResetEnabled = demoResetEnabledRaw === "true";
  if (demoResetEnabled && appEnvRaw !== "local" && appEnvRaw !== "test") {
    throw new ConfigValidationError(
      "DEMO_RESET_REQUIRES_LOCAL_OR_TEST_ENV",
      "DEMO_RESET_ENABLED=true solo está permitido cuando APP_ENV es local o test."
    );
  }

  if (pomboProviderRaw === "gemini" && !pomboForceMock && !pomboModel) {
    throw new ConfigValidationError(
      "POMBO_MODEL_REQUIRED",
      "POMBO_MODEL es obligatorio cuando POMBO_PROVIDER=gemini y POMBO_FORCE_MOCK=false."
    );
  }

  // La identidad del MVP es la cabecera `x-actor-id` sin verificar (identidad de demo, ver
  // docs/decisiones/0001-stack-backend.md §5): cualquiera que llegue al puerto puede actuar como el
  // titular. Por eso el backend solo escucha en loopback hasta que exista autenticación real.
  const allowPublicDemo = (rawEnv.ALLOW_PUBLIC_DEMO ?? "false").trim().toLowerCase() === "true";
  if (!LOCAL_HOSTS.has(host) && !(allowPublicDemo && appEnvRaw === "production" && !beloRealEnabled)) {
    throw new ConfigValidationError(
      "DEMO_AUTH_REQUIRES_LOOPBACK_HOST",
      `HOST=${host} no está permitido: la identidad por 'x-actor-id' es de demo y el backend solo escucha en 127.0.0.1 o localhost.`
    );
  }

  return Object.freeze({
    appEnv: appEnvRaw,
    host,
    port,
    demoDbPath,
    beloProvider: beloProviderRaw,
    beloRealEnabled,
    beloMcpUrl,
    beloOauthRedirectUri,
    beloOauthClientId,
    beloTokenPath,
    beloAllowedBelotags: Object.freeze([...rawBelotags]),
    beloMaxTransferMinorUnits,
    pomboProvider: pomboProviderRaw,
    pomboModel,
    pomboTimeoutMs,
    pomboForceMock,
    demoResetEnabled,
  });
}
