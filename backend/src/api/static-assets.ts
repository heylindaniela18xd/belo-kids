import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webm": "video/webm",
};

function sendSafeStaticFile(
  reply: FastifyReply,
  baseDir: string,
  relativePath: string,
  range?: string,
  headOnly = false
): FastifyReply {
  if (!relativePath || relativePath.includes("\0")) {
    return reply.status(400).send({ error: { codigo: "ruta_invalida", mensaje: "Ruta de archivo inválida." } });
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return reply.status(400).send({ error: { codigo: "ruta_invalida", mensaje: "Ruta mal codificada." } });
  }

  if (decoded.includes("\\") || decoded.includes("..") || path.isAbsolute(decoded)) {
    return reply.status(400).send({ error: { codigo: "ruta_invalida", mensaje: "Ruta fuera de directorio permitido." } });
  }

  const normalizeCmp = (p: string) =>
    process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p;

  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, decoded);
  const cmpBase = normalizeCmp(resolvedBase);
  const basePrefix = cmpBase.endsWith(path.sep) ? cmpBase : `${cmpBase}${path.sep}`;
  const cmpCandidate = normalizeCmp(candidate);

  if (cmpCandidate !== cmpBase && !cmpCandidate.startsWith(basePrefix)) {
    return reply.status(403).send({ error: { codigo: "acceso_denegado", mensaje: "Ruta fuera del directorio permitido." } });
  }

  const ext = path.extname(candidate).toLowerCase();
  const contentType = MIME_BY_EXTENSION[ext];
  if (!contentType) {
    return reply.status(404).send({ error: { codigo: "recurso_no_encontrado", mensaje: "Recurso no encontrado." } });
  }

  if (!existsSync(candidate)) {
    return reply.status(404).send({ error: { codigo: "recurso_no_encontrado", mensaje: "Recurso no encontrado." } });
  }

  const stat = statSync(candidate);
  if (!stat.isFile()) {
    return reply.status(404).send({ error: { codigo: "recurso_no_encontrado", mensaje: "Recurso no encontrado." } });
  }

  // Defensa contra symlinks que escapen del directorio raíz permitido
  const realBase = normalizeCmp(realpathSync(resolvedBase));
  const realBasePrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
  const realCandidate = normalizeCmp(realpathSync(candidate));
  if (realCandidate !== realBase && !realCandidate.startsWith(realBasePrefix)) {
    return reply.status(403).send({ error: { codigo: "acceso_denegado", mensaje: "Ruta fuera del directorio permitido." } });
  }

  // Safari y los lectores nativos de video solicitan intervalos; conservar el
  // mismo control de rutas y tipos antes de procesar Range.
  if (ext === ".webm") {
    reply.header("Accept-Ranges", "bytes");
    const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
    // Rangos no entendidos (incluido multipart) se ignoran. 416 se reserva a
    // intervalos válidos que no pueden satisfacerse con este archivo.
    if (match && (match[1] || match[2])) {
      const first = match[1] ? Number(match[1]) : null;
      const last = match[2] ? Number(match[2]) : null;
      const valid = (first === null || Number.isSafeInteger(first)) &&
        (last === null || Number.isSafeInteger(last)) && (first === null || last === null || first <= last);
      const start = first ?? Math.max(0, stat.size - last!);
      const end = first !== null && last !== null ? Math.min(last, stat.size - 1) : stat.size - 1;
      if (valid && (start >= stat.size || start > end)) {
        return reply.code(416).header("Content-Range", `bytes */${stat.size}`).send();
      }
      if (valid) return reply.code(206).type(contentType).header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "public, max-age=300").header("Content-Range", `bytes ${start}-${end}/${stat.size}`)
        .header("Content-Length", end - start + 1).send(headOnly ? Readable.from([]) : createReadStream(realCandidate, {start, end}));
    }
    return reply.code(200).type(contentType).header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "public, max-age=300").header("Content-Length", stat.size)
      .send(headOnly ? Readable.from([]) : createReadStream(realCandidate));
  }
  return reply
    .status(200)
    .header("Content-Type", contentType)
    .header("X-Content-Type-Options", "nosniff")
    .header("X-Frame-Options", "DENY")
    .header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'self'; frame-ancestors 'none'"
    )
    .header("Cache-Control", ext === ".html" ? "no-cache" : "public, max-age=300")
    .send(readFileSync(realCandidate));
}

/**
 * Sirve las vistas integradas de BK-13 (`frontend/`) y los recursos visuales compartidos
 * (`prototypes/shared/`, `pombo/`, avatares y logos) en el mismo origen que `/api/v1/`,
 * manteniendo los prototipos autónomos en `prototypes/` intactos y abribles sin servidor.
 */
export function registerStaticFrontendRoutes(app: FastifyInstance, repoRoot: string): void {
  const frontendDir = path.resolve(repoRoot, "frontend");
  const sharedDir = path.resolve(repoRoot, "prototypes", "shared");
  const pomboDir = path.resolve(repoRoot, "pombo");
  const avatarsDir = path.resolve(repoRoot, "prototypes", "padre", "assets", "avatars");

  app.get("/", async (_req, reply) => sendSafeStaticFile(reply, frontendDir, "index.html"));
  app.get("/padre", async (_req, reply) => sendSafeStaticFile(reply, frontendDir, "padre.html"));
  app.get("/padre/", async (_req, reply) => sendSafeStaticFile(reply, frontendDir, "padre.html"));
  app.get("/kids", async (_req, reply) => sendSafeStaticFile(reply, frontendDir, "kids.html"));
  app.get("/kids/", async (_req, reply) => sendSafeStaticFile(reply, frontendDir, "kids.html"));

  app.get("/Logo.png", async (_req, reply) => sendSafeStaticFile(reply, repoRoot, "Logo.png"));
  app.get("/Pombo.png", async (_req, reply) => sendSafeStaticFile(reply, repoRoot, "Pombo.png"));

  app.get<{ Params: { "*": string } }>("/app/*", async (req, reply) =>
    sendSafeStaticFile(reply, frontendDir, req.params["*"], req.headers.range, req.method === "HEAD")
  );

  app.get<{ Params: { "*": string } }>("/shared/*", async (req, reply) =>
    sendSafeStaticFile(reply, sharedDir, req.params["*"])
  );

  app.get<{ Params: { "*": string } }>("/pombo/*", async (req, reply) =>
    sendSafeStaticFile(reply, pomboDir, req.params["*"])
  );

  app.get<{ Params: { "*": string } }>("/avatars/*", async (req, reply) =>
    sendSafeStaticFile(reply, avatarsDir, req.params["*"])
  );
}
