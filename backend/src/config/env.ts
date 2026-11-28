import { statSync } from "node:fs";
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
  pomboProvider: PomboProviderMode;
  pomboModel: string | null;
  pomboTimeoutMs: number;
  pomboForceMock: boolean;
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
  platform?: NodeJS.Platform;
  tokenFileModeOverride?: number;
}

const VALID_APP_ENVS = new Set<AppEnv>(["local", "development", "test", "production"]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

function isPathInsideRepo(targetPath: string, repoRoot: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(repoRoot);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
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
  repoRoot: string = process.cwd(),
  options: LoadEnvOptions = {}
): BackendEnvConfig {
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

    if (isPathInsideRepo(beloTokenPath, repoRoot)) {
      throw new ConfigValidationError(
        "BELO_REAL_TOKEN_PATH_INSIDE_REPO",
        "BELO_REAL_ENABLED=true prohíbe ubicar BELO_TOKEN_PATH dentro del árbol del repositorio."
      );
    }

    const platform = options.platform ?? process.platform;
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

  if (pomboProviderRaw === "gemini" && !pomboForceMock && !pomboModel) {
    throw new ConfigValidationError(
      "POMBO_MODEL_REQUIRED",
      "POMBO_MODEL es obligatorio cuando POMBO_PROVIDER=gemini y POMBO_FORCE_MOCK=false."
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
    pomboProvider: pomboProviderRaw,
    pomboModel,
    pomboTimeoutMs,
    pomboForceMock,
  });
}
