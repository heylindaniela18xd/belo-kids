import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ConfigValidationError,
  isPathInsideRepo,
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
} from "../src/config/env.ts";

const REPO_ROOT = resolveRepoRootFromModuleDir(import.meta.dirname);
const EXTERNAL_TOKEN_PATH = path.resolve(REPO_ROOT, "..", "belo-tokens-outside", "token.json");

const VALID_REAL_ENV = {
  APP_ENV: "local",
  HOST: "127.0.0.1",
  BELO_REAL_ENABLED: "true",
  BELO_MCP_URL: "https://b2b.belo.app/mcp",
  BELO_OAUTH_REDIRECT_URI: "http://127.0.0.1:3000/oauth/callback",
  BELO_TOKEN_PATH: EXTERNAL_TOKEN_PATH,
  BELO_ALLOWED_BELOTAGS: "@abuela.demo,@tio.demo",
  BELO_MAX_TRANSFER_MINOR_UNITS: "500000",
};

test("loadEnvConfig arranca por defecto en modo simulado sin credenciales y deriva repoRoot desde import.meta.dirname aunque cwd sea backend/", () => {
  const originalCwd = process.cwd();
  try {
    process.chdir(path.join(REPO_ROOT, "backend"));
    const cfg = loadEnvConfig({});
    assert.equal(cfg.appEnv, "development");
    assert.equal(cfg.host, "127.0.0.1");
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.beloProvider, "mock");
    assert.equal(cfg.beloRealEnabled, false);
    assert.equal(cfg.pomboProvider, "mock");
    assert.equal(cfg.pomboForceMock, true);
    assert.equal(
      path.normalize(cfg.demoDbPath).toLowerCase(),
      path.normalize(path.join(REPO_ROOT, "backend", "data", "demo.sqlite")).toLowerCase()
    );

    // Con cwd en backend/, un token en la raíz del repo sigue siendo rechazado como dentro del repo
    const rootTokenPath = path.join(REPO_ROOT, "token.json");
    assert.throws(
      () =>
        loadEnvConfig({
          ...VALID_REAL_ENV,
          BELO_TOKEN_PATH: rootTokenPath,
        }),
      (err: unknown) =>
        err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_INSIDE_REPO"
    );
  } finally {
    process.chdir(originalCwd);
  }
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

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true cuando APP_ENV != local o HOST != 127.0.0.1", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          APP_ENV: "development",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_REQUIRES_LOCAL_ENV"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          HOST: "0.0.0.0",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_REQUIRES_LOOPBACK_HOST"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true con host MCP no autorizado, sin https o sin redirect local", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_MCP_URL: "http://b2b.belo.app/mcp",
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
          ...VALID_REAL_ENV,
          BELO_MCP_URL: "https://cualquier-host.example/mcp",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_UNTRUSTED_MCP_HOST"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_OAUTH_REDIRECT_URI: "https://evil.example.com/callback",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_INVALID_REDIRECT_URI"
  );
});

test("loadEnvConfig rechaza BELO_REAL_ENABLED=true cuando falta BELO_ALLOWED_BELOTAGS o BELO_MAX_TRANSFER_MINOR_UNITS", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_ALLOWED_BELOTAGS: "",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_MISSING_ALLOWED_BELOTAGS"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_MAX_TRANSFER_MINOR_UNITS: "",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_MISSING_MAX_TRANSFER"
  );

  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_MAX_TRANSFER_MINOR_UNITS: "-100",
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_INVALID_MAX_TRANSFER"
  );
});

test("loadEnvConfig rechaza BELO_TOKEN_PATH relativa, dentro del repo, con distinta capitalización (darwin/win32), vía symlink o con permisos inseguros", () => {
  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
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
          ...VALID_REAL_ENV,
          BELO_TOKEN_PATH: insideRepoTokenPath,
        },
        REPO_ROOT
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_INSIDE_REPO"
  );

  // Ruta del repo con otras mayúsculas/minúsculas en darwin y win32
  const upperCaseInsidePath = insideRepoTokenPath.toUpperCase();
  assert.equal(isPathInsideRepo(upperCaseInsidePath, REPO_ROOT.toLowerCase(), "darwin"), true);
  assert.equal(isPathInsideRepo(upperCaseInsidePath, REPO_ROOT.toLowerCase(), "win32"), true);
  assert.throws(
    () =>
      loadEnvConfig(
        {
          ...VALID_REAL_ENV,
          BELO_TOKEN_PATH: upperCaseInsidePath,
        },
        REPO_ROOT.toLowerCase(),
        { platform: "darwin", tokenFileModeOverride: 0o600 }
      ),
    (err: unknown) =>
      err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_INSIDE_REPO"
  );

  // Enlace simbólico fuera del repo que apunta hacia dentro del repo
  const tempOutsideDir = mkdtempSync(path.join(os.tmpdir(), "bk-symlink-test-"));
  try {
    const symlinkToRepoBackend = path.join(tempOutsideDir, "link-to-repo");
    const targetInsideRepo = path.join(REPO_ROOT, "backend");
    let createdRealSymlink = false;
    try {
      symlinkSync(
        targetInsideRepo,
        symlinkToRepoBackend,
        process.platform === "win32" ? "junction" : "dir"
      );
      createdRealSymlink = true;
    } catch {
      // En Windows sin privilegios de symlink/reparse point en sandbox, simulamos realpath del directorio enlazado
    }

    const tokenThroughSymlink = createdRealSymlink
      ? path.join(symlinkToRepoBackend, ".tokens", "belo.json")
      : path.join(tempOutsideDir, ".tokens", "belo.json");

    assert.throws(
      () =>
        loadEnvConfig(
          {
            ...VALID_REAL_ENV,
            BELO_TOKEN_PATH: tokenThroughSymlink,
          },
          REPO_ROOT,
          {
            platform: "linux",
            tokenFileModeOverride: 0o600,
            ...(createdRealSymlink
              ? {}
              : {
                  realpathResolver: (p: string) =>
                    path.resolve(p) === path.resolve(tempOutsideDir)
                      ? targetInsideRepo
                      : p,
                }),
          }
        ),
      (err: unknown) =>
        err instanceof ConfigValidationError && err.code === "BELO_REAL_TOKEN_PATH_INSIDE_REPO"
    );
  } finally {
    rmSync(tempOutsideDir, { recursive: true, force: true });
  }

  assert.throws(
    () =>
      loadEnvConfig(VALID_REAL_ENV, REPO_ROOT, {
        platform: "linux",
        tokenFileModeOverride: 0o644,
      }),
    (err: unknown) =>
      err instanceof ConfigValidationError &&
      err.code === "BELO_REAL_TOKEN_PATH_INSECURE_PERMISSIONS"
  );
});

test("loadEnvConfig acepta BELO_REAL_ENABLED=true solo cuando cumple todas las guardas locales", () => {
  const cfg = loadEnvConfig(VALID_REAL_ENV, REPO_ROOT, {
    platform: "linux",
    tokenFileModeOverride: 0o600,
  });
  assert.equal(cfg.beloRealEnabled, true);
  assert.equal(cfg.beloTokenPath, EXTERNAL_TOKEN_PATH);
  assert.deepEqual(cfg.beloAllowedBelotags, ["@abuela.demo", "@tio.demo"]);
  assert.equal(cfg.beloMaxTransferMinorUnits, 500000);
});

test("loadEnvConfig rechaza un HOST que no sea loopback: la identidad por x-actor-id es de demo (BK-11)", () => {
  for (const host of ["0.0.0.0", "192.168.1.20", "::"]) {
    assert.throws(
      () => loadEnvConfig({ APP_ENV: "development", HOST: host }, REPO_ROOT),
      (err) => err instanceof ConfigValidationError && err.code === "DEMO_AUTH_REQUIRES_LOOPBACK_HOST",
      host
    );
  }
  for (const host of ["127.0.0.1", "localhost"]) {
    assert.equal(loadEnvConfig({ APP_ENV: "development", HOST: host }, REPO_ROOT).host, host);
  }
});
