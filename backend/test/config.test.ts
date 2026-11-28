import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { ConfigValidationError, loadEnvConfig } from "../src/config/env.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");
const EXTERNAL_TOKEN_PATH = path.resolve(REPO_ROOT, "..", "belo-tokens-outside", "token.json");

test("loadEnvConfig arranca por defecto en modo simulado sin credenciales", () => {
  const cfg = loadEnvConfig({}, REPO_ROOT);
  assert.equal(cfg.appEnv, "development");
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.beloProvider, "mock");
  assert.equal(cfg.beloRealEnabled, false);
  assert.equal(cfg.pomboProvider, "mock");
  assert.equal(cfg.pomboForceMock, true);
});

test("loadEnvConfig rechaza BELO_PROVIDER=real cuando BELO_REAL_ENABLED=false", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          BELO_PROVIDER: "real",
          BELO_REAL_ENABLED: "false",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_PROVIDER_REQUIRES_REAL_ENABLED"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true cuando APP_ENV != local", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "development",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_REQUIRES_LOCAL_ENV"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true cuando HOST no es 127.0.0.1", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "0.0.0.0",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_REQUIRES_LOOPBACK_HOST"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true sin BELO_MCP_URL https o redirect local", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "http://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_INVALID_MCP_URL"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "https://evil.example.com/callback",
          BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_INVALID_REDIRECT_URI"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true cuando BELO_TOKEN_PATH es relativa, vive en el repo o tiene permisos no privados", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: "./tokens.json",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_NOT_ABSOLUTE"
  );

  const insideRepoTokenPath = path.join(REPO_ROOT, "backend", ".tokens", "belo.json");
  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: insideRepoTokenPath,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_INSIDE_REPO"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          APP_ENV: "local",
          HOST: "127.0.0.1",
          BELO_REAL_ENABLED: "true",
          BELO_MCP_URL: "https://mcp.belo.app/mcp",
          BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
          BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
        },
        REPO_ROOT,
        { platform: "linux", tokenFileModeOverride: 0o644 }
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError &&
      err.code === "BELO_REAL_TOKEN_PATH_INSECURE_PERMISSIONS"
  );
});

test("loadEnvConfig acepta BELO_REAL_ENABLED=true solo cuando cumple todas las guardas locales", () => {
  const cfg = loadEnvConfig(
    {
      APP_ENV: "local",
      HOST: "127.0.0.1",
      BELO_REAL_ENABLED: "true",
      BELO_MCP_URL: "https://mcp.belo.app/mcp",
      BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
      BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
    },
    REPO_ROOT,
    { platform: "linux", tokenFileModeOverride: 0o600 }
  );
  assert.equal(cfg.beloRealEnabled, true);
  assert.equal(cfg.beloTokenPath, EXTERNAL_TOKEN_PATH);
});
