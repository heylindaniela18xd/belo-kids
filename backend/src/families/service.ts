import { readFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ErrorObject, Options as AjvOptions, ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { AuditChainService } from "../audit/service.ts";
import { resolveRepoRootFromModuleDir } from "../config/env.ts";
import { canonicalJson, sha256Hex, type ContractRegistry } from "../contracts/registry.ts";
import type { PlantillaEdad, Politica, ReglaPolitica } from "../contracts/types.ts";
import { withImmediateTransaction } from "../db/sqlite.ts";
import {
  DomainError,
  assertCanEditPolicy,
  assertIsTitular,
  assertSameFamilyOrNotFound,
  type ActorSession,
  type PermisoCotutor,
} from "./authorization.ts";
import { buildTemplatePolicy } from "./policy-templates.ts";

/** Documento legal de TyC vigente que el servidor reconoce para un país y versión. */
export interface DocumentoTyc {
  pais: PaisTyc;
  version_documento: string;
  hash_documento_sha256: string;
}

const TYC_TEXTOS_PATH = ["docs", "tyc", "02-textos-borrador-por-pais.md"] as const;

/**
 * Calcula el catálogo de documentos `v1.0.0-{PAIS}`: el hash es el SHA-256 de la sección de cada país en
 * `docs/tyc/02-textos-borrador-por-pais.md` (desde su encabezado `## N. Recorrido Completo: ... (`XX`)`
 * hasta el siguiente encabezado de nivel 2).
 */
export function buildTycCatalogFromDocs(repoRoot: string): DocumentoTyc[] {
  const texto = readFileSync(path.resolve(repoRoot, ...TYC_TEXTOS_PATH), "utf8").replace(/\r\n/g, "\n");
  const secciones = texto.split(/^(?=## )/m);
  const catalogo: DocumentoTyc[] = [];
  for (const pais of ["AR", "BR", "MX", "CO"] as const) {
    const seccion = secciones.find((s) => s.startsWith("## ") && s.split("\n")[0].includes(`(\`${pais}\`)`));
    if (!seccion) {
      throw new Error(`No se encontró la sección de TyC para ${pais} en ${TYC_TEXTOS_PATH.join("/")}.`);
    }
    catalogo.push({
      pais,
      version_documento: `v1.0.0-${pais}`,
      hash_documento_sha256: sha256Hex(seccion.trimEnd()),
    });
  }
  return catalogo;
}

interface Ajv2020Instance {
  compile(schema: object): ValidateFunction;
}
type Ajv2020Constructor = new (opts?: AjvOptions) => Ajv2020Instance;
type AddFormatsFn = (ajv: Ajv2020Instance) => Ajv2020Instance;

const Ajv2020 =
  (Ajv2020Module as unknown as { default?: Ajv2020Constructor }).default ??
  (Ajv2020Module as unknown as Ajv2020Constructor);
const addFormats =
  (addFormatsModule as unknown as { default?: AddFormatsFn }).default ??
  (addFormatsModule as unknown as AddFormatsFn);

export type PaisTyc = "AR" | "BR" | "MX" | "CO";

export interface RegistroAceptacionTyc {
  id: string;
  titular_user_id: string;
  hijo_id: string;
  pais: PaisTyc;
  version_documento: string;
  hash_documento_sha256: string;
  bloques_requeridos: string[];
  bloques_aceptados: Array<{
    bloque_id: string;
    aceptado: true;
    timestamp_utc: string;
  }>;
  fecha_hora_utc: string;
  dispositivo: {
    ip_address: string;
    user_agent: string;
    app_version: string;
    platform: "ios" | "android" | "web";
    device_model?: string;
    os_version?: string;
    locale?: string;
  };
  metodo_aceptacion: "clickwrap_explicit_checkboxes";
  estado: "activo" | "revocado" | "superado_por_nueva_version";
  revocacion?: {
    fecha_hora_utc: string;
    motivo: string;
    solicitante_user_id: string;
  };
}

export const FAMILIES_EXTRA_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS aceptaciones_tyc (
  aceptacion_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  titular_user_id TEXT NOT NULL REFERENCES usuarios(usuario_id),
  hijo_id TEXT NOT NULL,
  pais TEXT NOT NULL CHECK (pais IN ('AR', 'BR', 'MX', 'CO')),
  version_documento TEXT NOT NULL,
  hash_documento_sha256 TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('activo', 'revocado', 'superado_por_nueva_version')),
  fecha_hora_utc TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tyc_activo_por_familia_hijo
  ON aceptaciones_tyc(familia_id, hijo_id)
  WHERE estado = 'activo';

CREATE TABLE IF NOT EXISTS perfiles_kids_detalle (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(usuario_id) ON DELETE CASCADE,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  apodo TEXT NOT NULL,
  avatar_id TEXT NOT NULL,
  actualizado_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS config_familia (
  familia_id TEXT PRIMARY KEY REFERENCES familias(familia_id) ON DELETE CASCADE,
  ttl_aprobacion_segundos INTEGER NOT NULL DEFAULT 1800 CHECK (ttl_aprobacion_segundos >= 60 AND ttl_aprobacion_segundos <= 86400),
  version_tyc_requerida TEXT
);

CREATE TABLE IF NOT EXISTS borradores_politica_pombo (
  borrador_id TEXT PRIMARY KEY,
  familia_id TEXT NOT NULL REFERENCES familias(familia_id) ON DELETE CASCADE,
  billetera_id TEXT NOT NULL REFERENCES billeteras(billetera_id) ON DELETE CASCADE,
  instruccion_natural TEXT NOT NULL,
  reglas_propuestas_json TEXT NOT NULL,
  creado_en TEXT NOT NULL,
  confirmado INTEGER NOT NULL DEFAULT 0 CHECK (confirmado IN (0, 1)),
  politica_version_base INTEGER NOT NULL,
  politica_version_resultante INTEGER
);
`;

export const REQUIRED_BLOCKS_BY_COUNTRY: Record<PaisTyc, ReadonlyArray<string>> = {
  AR: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"],
  MX: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"],
  BR: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5", "CHK_BR_ECA_6"],
  CO: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5", "CHK_CO_COL_7"],
};

export interface CreateFamilyInput {
  familia_id: string;
  nombre: string;
  pais: PaisTyc;
  zona_horaria: string;
  moneda?: string;
  exponente?: number;
  titular: {
    usuario_id: string;
    nombre: string;
    edad?: number;
  };
  ttl_aprobacion_segundos?: number;
  creada_en: string;
}

export interface AddCotutorInput {
  usuario_id: string;
  nombre: string;
  edad?: number;
  permisos?: PermisoCotutor[];
  creado_en: string;
}

export interface CreateKidsProfileInput {
  usuario_id: string;
  nombre: string;
  apodo?: string;
  edad: number;
  plantilla_edad?: PlantillaEdad;
  avatar_id?: string;
  creado_en: string;
}

export function inferTemplateFromAge(edad: number): PlantillaEdad {
  if (edad <= 9) return "6_9";
  if (edad <= 13) return "10_13";
  return "14_17";
}

export class FamiliesService {
  private readonly db: DatabaseSync;
  private readonly contracts: ContractRegistry;
  private readonly audit: AuditChainService;
  private readonly validateTycSchema: ValidateFunction;
  private readonly tycCatalog: ReadonlyMap<string, DocumentoTyc>;

  constructor(options: {
    db: DatabaseSync;
    contracts: ContractRegistry;
    repoRoot?: string;
    /** Versiones adicionales de TyC publicadas (p. ej. una v1.1.0) además de las de `docs/tyc`. */
    documentosTycAdicionales?: ReadonlyArray<DocumentoTyc>;
  }) {
    this.db = options.db;
    this.contracts = options.contracts;
    this.audit = new AuditChainService(this.db, this.contracts);
    this.db.exec(FAMILIES_EXTRA_SQLITE_DDL);

    const repoRoot = options.repoRoot ?? resolveRepoRootFromModuleDir(import.meta.dirname);
    const tycSchemaPath = path.resolve(repoRoot, "docs", "tyc", "aceptacion-tyc.schema.json");
    const tycSchema = JSON.parse(readFileSync(tycSchemaPath, "utf8")) as object;
    const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
    addFormats(ajv);
    this.validateTycSchema = ajv.compile(tycSchema);

    const catalogo = [
      ...buildTycCatalogFromDocs(repoRoot),
      ...(options.documentosTycAdicionales ?? []),
    ];
    this.tycCatalog = new Map(catalogo.map((d) => [`${d.pais}:${d.version_documento}`, d]));
  }

  /** País de la familia y versión de TyC que el servidor exige hoy, con el hash del texto legal. */
  public obtenerDocumentoTycVigente(familiaId: string): DocumentoTyc {
    const row = this.db
      .prepare(
        `SELECT f.pais AS pais, c.version_tyc_requerida AS version
         FROM familias f LEFT JOIN config_familia c ON c.familia_id = f.familia_id
         WHERE f.familia_id = ?`
      )
      .get(familiaId) as { pais: PaisTyc; version: string | null } | undefined;
    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "La familia indicada no existe.",
      });
    }
    const version = row.version ?? `v1.0.0-${row.pais}`;
    const documento = this.tycCatalog.get(`${row.pais}:${version}`);
    if (!documento) {
      throw new DomainError({
        codigo: "error_interno",
        httpStatus: 500,
        mensaje: `No hay un documento de TyC publicado para ${row.pais} ${version}.`,
      });
    }
    return documento;
  }

  public resolveActorSession(usuarioId: string): ActorSession {
    const row = this.db
      .prepare(
        `SELECT usuario_id, familia_id, rol, permisos_json
         FROM usuarios
         WHERE usuario_id = ?`
      )
      .get(usuarioId) as
      | {
          usuario_id: string;
          familia_id: string;
          rol: "padre" | "cotutor" | "hijo";
          permisos_json: string;
        }
      | undefined;

    if (!row) {
      throw new DomainError({
        codigo: "no_autenticado",
        httpStatus: 401,
        mensaje: `Sesión inválida: el usuario '${usuarioId}' no está registrado.`,
      });
    }

    return Object.freeze({
      usuario_id: row.usuario_id,
      familia_id: row.familia_id,
      rol: row.rol,
      permisos: Object.freeze(JSON.parse(row.permisos_json) as string[]),
    });
  }

  public crearFamilia(input: CreateFamilyInput): ActorSession {
    const moneda = input.moneda ?? "ARS";
    const exponente = input.exponente ?? 2;
    const ttl = input.ttl_aprobacion_segundos ?? 1800;

    if (ttl < 60 || ttl > 86400) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: "ttl_aprobacion_segundos debe estar entre 60 y 86400 segundos (OQ-5).",
      });
    }

    return withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO familias (familia_id, nombre, pais, zona_horaria, moneda, exponente, creada_en)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.familia_id,
          input.nombre,
          input.pais,
          input.zona_horaria,
          moneda,
          exponente,
          input.creada_en
        );

      this.db
        .prepare(
          `INSERT INTO config_familia (familia_id, ttl_aprobacion_segundos, version_tyc_requerida)
           VALUES (?, ?, ?)`
        )
        .run(input.familia_id, ttl, `v1.0.0-${input.pais}`);

      this.db
        .prepare(
          `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
           VALUES (?, ?, 'padre', ?, ?, NULL, ?, ?)`
        )
        .run(
          input.titular.usuario_id,
          input.familia_id,
          input.titular.nombre,
          input.titular.edad ?? 38,
          JSON.stringify(["*"]),
          input.creada_en
        );

      return this.resolveActorSession(input.titular.usuario_id);
    });
  }

  /** OQ-7: Un titular y hasta un cotutor por familia. */
  public agregarCotutor(actor: ActorSession, input: AddCotutorInput): ActorSession {
    assertIsTitular(actor, "agregar un cotutor");

    return withImmediateTransaction(this.db, () => {
      const existingCotutor = this.db
        .prepare(
          `SELECT COUNT(*) as total
           FROM usuarios
           WHERE familia_id = ? AND rol = 'cotutor'`
        )
        .get(actor.familia_id) as { total: number };

      if (existingCotutor.total >= 1) {
        throw new DomainError({
          codigo: "cotutor_limite_excedido",
          httpStatus: 409,
          mensaje: "La familia ya cuenta con el máximo permitido de un cotutor (OQ-7).",
        });
      }

      const permisos = input.permisos ?? ["aprobaciones.decidir", "billetera.congelar"];
      this.db
        .prepare(
          `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
           VALUES (?, ?, 'cotutor', ?, ?, NULL, ?, ?)`
        )
        .run(
          input.usuario_id,
          actor.familia_id,
          input.nombre,
          input.edad ?? 40,
          JSON.stringify(permisos),
          input.creado_en
        );

      return this.resolveActorSession(input.usuario_id);
    });
  }

  public actualizarPermisosCotutor(
    actor: ActorSession,
    cotutorUsuarioId: string,
    permisos: PermisoCotutor[]
  ): ActorSession {
    assertIsTitular(actor, "modificar los permisos del cotutor");

    return withImmediateTransaction(this.db, () => {
      const row = this.db
        .prepare("SELECT familia_id, rol FROM usuarios WHERE usuario_id = ?")
        .get(cotutorUsuarioId) as { familia_id: string; rol: string } | undefined;

      if (!row || row.familia_id !== actor.familia_id || row.rol !== "cotutor") {
        throw new DomainError({
          codigo: "billetera_no_encontrada",
          httpStatus: 404,
          mensaje: "Cotutor no encontrado en la familia.",
        });
      }

      this.db
        .prepare("UPDATE usuarios SET permisos_json = ? WHERE usuario_id = ?")
        .run(JSON.stringify(permisos), cotutorUsuarioId);

      return this.resolveActorSession(cotutorUsuarioId);
    });
  }

  public crearPerfilKids(actor: ActorSession, input: CreateKidsProfileInput): {
    usuario_id: string;
    familia_id: string;
    nombre: string;
    apodo: string;
    edad: number;
    plantilla_edad: PlantillaEdad;
    avatar_id: string;
  } {
    assertIsTitular(actor, "crear un perfil Kids");
    if (!Number.isInteger(input.edad) || input.edad < 6 || input.edad > 17) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: "La edad de un perfil Kids debe estar entre 6 y 17 años.",
      });
    }

    const plantillaEdad = input.plantilla_edad ?? inferTemplateFromAge(input.edad);
    const apodo = (input.apodo ?? input.nombre).trim();
    const avatarId = (input.avatar_id ?? "avatar_pombo_01").trim();

    return withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO usuarios (usuario_id, familia_id, rol, nombre, edad, plantilla_edad, permisos_json, creado_en)
           VALUES (?, ?, 'hijo', ?, ?, ?, '[]', ?)`
        )
        .run(
          input.usuario_id,
          actor.familia_id,
          input.nombre,
          input.edad,
          plantillaEdad,
          input.creado_en
        );

      this.db
        .prepare(
          `INSERT INTO perfiles_kids_detalle (usuario_id, familia_id, apodo, avatar_id, actualizado_en)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.usuario_id, actor.familia_id, apodo, avatarId, input.creado_en);

      return {
        usuario_id: input.usuario_id,
        familia_id: actor.familia_id,
        nombre: input.nombre,
        apodo,
        edad: input.edad,
        plantilla_edad: plantillaEdad,
        avatar_id: avatarId,
      };
    });
  }

  public registrarAceptacionTyc(
    actor: ActorSession,
    registro: RegistroAceptacionTyc
  ): RegistroAceptacionTyc {
    assertIsTitular(actor, "registrar la aceptación de Términos y Condiciones");

    if (registro.titular_user_id !== actor.usuario_id) {
      throw new DomainError({
        codigo: "sin_permiso",
        httpStatus: 403,
        mensaje: "El titular_user_id de la aceptación debe coincidir con el titular en sesión.",
      });
    }

    const validSchema = Boolean(this.validateTycSchema(registro));
    if (!validSchema) {
      const errs = (this.validateTycSchema.errors ?? []) as ErrorObject[];
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: `El registro de aceptación de TyC no cumple aceptacion-tyc.schema.json: ${errs.map((e) => e.message).join("; ")}`,
      });
    }

    // El servidor fija país, versión y hash esperados: no se aceptan los que trae el registro.
    const vigente = this.obtenerDocumentoTycVigente(actor.familia_id);
    if (
      registro.pais !== vigente.pais ||
      registro.version_documento !== vigente.version_documento ||
      registro.hash_documento_sha256 !== vigente.hash_documento_sha256
    ) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: `La aceptación debe corresponder al documento vigente de la familia (${vigente.pais} ${vigente.version_documento}) y a su hash SHA-256.`,
        detalle: {
          pais_esperado: vigente.pais,
          version_esperada: vigente.version_documento,
        },
      });
    }

    const hijoRow = this.db
      .prepare("SELECT familia_id, rol FROM usuarios WHERE usuario_id = ?")
      .get(registro.hijo_id) as { familia_id: string; rol: string } | undefined;
    if (!hijoRow || hijoRow.familia_id !== actor.familia_id || hijoRow.rol !== "hijo") {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "El perfil Kids de la aceptación no existe en la familia.",
      });
    }

    const requiredBlocks = REQUIRED_BLOCKS_BY_COUNTRY[registro.pais];
    const acceptedIds = new Set(
      registro.bloques_aceptados.filter((b) => b.aceptado === true).map((b) => b.bloque_id)
    );

    if (
      registro.bloques_requeridos.length !== requiredBlocks.length ||
      registro.bloques_aceptados.length !== requiredBlocks.length ||
      requiredBlocks.some((reqId) => !acceptedIds.has(reqId))
    ) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: `El país ${registro.pais} exige aceptar los ${requiredBlocks.length} bloques obligatorios (${requiredBlocks.join(", ")}).`,
      });
    }

    return withImmediateTransaction(this.db, () => {
      // Si existía una aceptación previa activa para este hijo, pasa a superado_por_nueva_version
      this.db
        .prepare(
          `UPDATE aceptaciones_tyc
           SET estado = 'superado_por_nueva_version'
           WHERE familia_id = ? AND hijo_id = ? AND estado = 'activo'`
        )
        .run(actor.familia_id, registro.hijo_id);

      this.db
        .prepare(
          `INSERT INTO aceptaciones_tyc (
            aceptacion_id, familia_id, titular_user_id, hijo_id, pais, version_documento,
            hash_documento_sha256, estado, fecha_hora_utc, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          registro.id,
          actor.familia_id,
          registro.titular_user_id,
          registro.hijo_id,
          registro.pais,
          registro.version_documento,
          registro.hash_documento_sha256,
          registro.estado,
          registro.fecha_hora_utc,
          JSON.stringify(registro)
        );

      return registro;
    });
  }

  public exigirNuevaVersionTyc(actor: ActorSession, nuevaVersionDocumento: string): void {
    assertIsTitular(actor, "actualizar la versión requerida de Términos y Condiciones");
    const familia = this.db
      .prepare("SELECT pais FROM familias WHERE familia_id = ?")
      .get(actor.familia_id) as { pais: PaisTyc } | undefined;
    if (!familia || !this.tycCatalog.has(`${familia.pais}:${nuevaVersionDocumento}`)) {
      throw new DomainError({
        codigo: "validacion_esquema",
        httpStatus: 422,
        mensaje: `La versión ${nuevaVersionDocumento} no es un documento de TyC publicado para el país de la familia.`,
      });
    }
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE aceptaciones_tyc
           SET estado = 'superado_por_nueva_version'
           WHERE familia_id = ? AND estado = 'activo' AND version_documento != ?`
        )
        .run(actor.familia_id, nuevaVersionDocumento);

      this.db
        .prepare(
          `INSERT INTO config_familia (familia_id, ttl_aprobacion_segundos, version_tyc_requerida)
           VALUES (?, 1800, ?)
           ON CONFLICT(familia_id) DO UPDATE SET
             version_tyc_requerida = excluded.version_tyc_requerida`
        )
        .run(actor.familia_id, nuevaVersionDocumento);
    });
  }

  public assertActiveTycForChild(familiaId: string, hijoUsuarioId: string): RegistroAceptacionTyc {
    const configRow = this.db
      .prepare("SELECT version_tyc_requerida FROM config_familia WHERE familia_id = ?")
      .get(familiaId) as { version_tyc_requerida: string | null } | undefined;

    const row = this.db
      .prepare(
        `SELECT version_documento, estado, payload_json
         FROM aceptaciones_tyc
         WHERE familia_id = ? AND hijo_id = ?
         ORDER BY CASE WHEN estado = 'activo' THEN 0 ELSE 1 END, fecha_hora_utc DESC
         LIMIT 1`
      )
      .get(familiaId, hijoUsuarioId) as
      | { version_documento: string; estado: string; payload_json: string }
      | undefined;

    if (!row || row.estado !== "activo") {
      throw new DomainError({
        codigo: row?.estado === "superado_por_nueva_version" ? "tyc_version_superada" : "tyc_no_aceptados",
        httpStatus: 403,
        mensaje:
          row?.estado === "superado_por_nueva_version"
            ? "La versión de Términos y Condiciones cambió; el titular debe aceptar la nueva versión antes de crear o activar la billetera."
            : "No se puede crear la billetera sin una aceptación vigente de Términos y Condiciones por el titular.",
      });
    }

    if (
      configRow?.version_tyc_requerida &&
      row.version_documento !== configRow.version_tyc_requerida
    ) {
      throw new DomainError({
        codigo: "tyc_version_superada",
        httpStatus: 403,
        mensaje: `Se requiere aceptar la versión vigente de TyC (${configRow.version_tyc_requerida}).`,
      });
    }

    return JSON.parse(row.payload_json) as RegistroAceptacionTyc;
  }

  public obtenerPoliticaVigente(actor: ActorSession, billeteraId: string): Politica {
    const row = this.db
      .prepare(
        `SELECT familia_id, payload_json
         FROM politicas
         WHERE billetera_id = ?
         ORDER BY version DESC
         LIMIT 1`
      )
      .get(billeteraId) as { familia_id: string; payload_json: string } | undefined;

    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "La billetera solicitada no existe.",
      });
    }

    assertSameFamilyOrNotFound(actor, row.familia_id, billeteraId);

    if (actor.rol === "hijo") {
      const wallet = this.db
        .prepare("SELECT hijo_usuario_id FROM billeteras WHERE billetera_id = ?")
        .get(billeteraId) as { hijo_usuario_id: string } | undefined;
      if (!wallet || wallet.hijo_usuario_id !== actor.usuario_id) {
        throw new DomainError({
          codigo: "sin_permiso",
          httpStatus: 403,
          mensaje: "Un perfil Kids solo puede consultar las reglas de su propia billetera.",
        });
      }
    }

    const politica = JSON.parse(row.payload_json) as Politica;
    this.contracts.assertValid("politica", politica);
    return politica;
  }

  /** Conserva la historia de política; solo ignora cambios de audio en la autorización financiera. */
  public reglasSinCambiosDesde(actor: ActorSession, billeteraId: string, version: number): boolean {
    const current = this.obtenerPoliticaVigente(actor, billeteraId);
    const history = this.db.prepare("SELECT payload_json FROM politicas WHERE billetera_id = ? AND version >= ? AND version <= ? ORDER BY version")
      .all(billeteraId, version, current.version) as Array<{ payload_json: string }>;
    if (!history.length || history.length !== current.version - version + 1) return false;
    const financial = (p: Politica) => {
      const { voz_pombo_habilitada, schema_version, version, vigente_desde, editada_por, ...rules } = p;
      return canonicalJson(rules);
    };
    const baseline = financial(JSON.parse(history[0].payload_json) as Politica);
    return history.every(row => financial(JSON.parse(row.payload_json) as Politica) === baseline);
  }

  public actualizarPolitica(
    actor: ActorSession,
    params: {
      billetera_id: string;
      plantilla_edad?: PlantillaEdad;
      voz_pombo_habilitada?: boolean;
      reglas?: ReglaPolitica[];
      evento_auditoria_id: string;
      correlacion_id: string;
      actualizada_en: string;
    }
  ): Politica {
    const editadaPor = assertCanEditPolicy(actor);
    if (params.voz_pombo_habilitada !== undefined &&
        (actor.rol !== "padre" || typeof params.voz_pombo_habilitada !== "boolean")) {
      throw new DomainError({ codigo: "sin_permiso", httpStatus: 403,
        mensaje: "Solo el titular puede cambiar el permiso de audio de Pombo." });
    }

    return withImmediateTransaction(this.db, () => {
      const current = this.obtenerPoliticaVigente(actor, params.billetera_id);
      const nuevaPlantilla = params.plantilla_edad ?? current.plantilla_edad;
      const nuevasReglas =
        params.reglas ??
        (params.plantilla_edad === undefined && params.voz_pombo_habilitada !== undefined ? current.reglas : buildTemplatePolicy({
          billetera_id: current.billetera_id,
          familia_id: current.familia_id,
          plantilla_edad: nuevaPlantilla,
          zona_horaria: current.zona_horaria,
          moneda: current.moneda,
          exponente: current.exponente,
          version: current.version + 1,
          vigente_desde: params.actualizada_en,
          editada_por: editadaPor,
        }).reglas);

      const nuevaPolitica: Politica = {
        schema_version: params.voz_pombo_habilitada !== undefined ? "1.2.0" : current.schema_version,
        ...(params.voz_pombo_habilitada !== undefined || current.voz_pombo_habilitada !== undefined
          ? { voz_pombo_habilitada: params.voz_pombo_habilitada ?? current.voz_pombo_habilitada ?? false }
          : {}),
        billetera_id: current.billetera_id,
        familia_id: current.familia_id,
        version: current.version + 1,
        plantilla_edad: nuevaPlantilla,
        zona_horaria: current.zona_horaria,
        moneda: current.moneda,
        exponente: current.exponente,
        reglas: nuevasReglas,
        vigente_desde: params.actualizada_en,
        editada_por: editadaPor,
      };

      this.contracts.assertValid("politica", nuevaPolitica);

      this.db
        .prepare(
          `INSERT INTO politicas (
            billetera_id, familia_id, version, plantilla_edad, zona_horaria, moneda, exponente,
            vigente_desde, editada_por_tipo, editada_por_id, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          nuevaPolitica.billetera_id,
          nuevaPolitica.familia_id,
          nuevaPolitica.version,
          nuevaPolitica.plantilla_edad,
          nuevaPolitica.zona_horaria,
          nuevaPolitica.moneda,
          nuevaPolitica.exponente,
          nuevaPolitica.vigente_desde,
          nuevaPolitica.editada_por.tipo,
          nuevaPolitica.editada_por.id,
          JSON.stringify(nuevaPolitica)
        );

      this.sincronizarLimitesDelSaldoInTx(nuevaPolitica, params.actualizada_en);

      this.audit.appendInTx({
        evento_id: params.evento_auditoria_id,
        ts: params.actualizada_en,
        familia_id: nuevaPolitica.familia_id,
        billetera_id: nuevaPolitica.billetera_id,
        propuesta_id: null,
        correlacion_id: params.correlacion_id,
        actor: editadaPor,
        accion: "regla_modificada",
        de_estado: null,
        a_estado: null,
        motivos: ["cumple_reglas"],
        payload: {
          version_anterior: current.version,
          version_nueva: nuevaPolitica.version,
          plantilla_edad: nuevaPolitica.plantilla_edad,
        },
        explicacion: null,
      });

      return nuevaPolitica;
    });
  }

  /**
   * Copia a `saldo.periodos` los límites diario, semanal y mensual de la política nueva, para que el
   * saldo que lee el motor de reglas no quede en desacuerdo con la política vigente.
   */
  private sincronizarLimitesDelSaldoInTx(politica: Politica, actualizadaEn: string): void {
    const wallet = this.db
      .prepare("SELECT periodos_json, version FROM billeteras WHERE billetera_id = ?")
      .get(politica.billetera_id) as { periodos_json: string; version: number } | undefined;
    if (!wallet) {
      return;
    }
    const limitePorPeriodo = { dia: "limite_diario", semana: "limite_semanal", mes: "limite_mensual" } as const;
    const periodos = JSON.parse(wallet.periodos_json) as Array<{ tipo: "dia" | "semana" | "mes"; limite: number | null }>;
    const actualizados = periodos.map((p) => {
      const regla = politica.reglas.find((r) => r.activa && r.tipo === limitePorPeriodo[p.tipo]);
      const limite = regla && "max" in regla ? regla.max.unidades_menores : null;
      return { ...p, limite };
    });
    if (JSON.stringify(actualizados) === wallet.periodos_json) {
      return;
    }
    const res = this.db
      .prepare(
        `UPDATE billeteras SET periodos_json = ?, version = version + 1, as_of = ?
         WHERE billetera_id = ? AND version = ?`
      )
      .run(JSON.stringify(actualizados), actualizadaEn, politica.billetera_id, wallet.version);
    if (res.changes !== 1) {
      throw new DomainError({
        codigo: "saldo_cambiado",
        httpStatus: 409,
        mensaje: "El saldo cambió mientras se actualizaban los límites de la política.",
        reintentable: true,
      });
    }
  }

  /**
   * OQ-15: Pombo nunca guarda una política directamente; solo prepara un borrador
   * a partir de lenguaje natural para que el padre o cotutor con permiso lo confirme.
   */
  public prepararBorradorPoliticaPombo(params: {
    borrador_id: string;
    familia_id: string;
    billetera_id: string;
    instruccion_natural: string;
    reglas_propuestas: ReglaPolitica[];
    creado_en: string;
  }): { borrador_id: string; confirmado: false; reglas_propuestas: ReglaPolitica[] } {
    const base = this.db
      .prepare("SELECT MAX(version) AS version FROM politicas WHERE billetera_id = ?")
      .get(params.billetera_id) as { version: number | null } | undefined;
    if (!base || base.version === null) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "La billetera del borrador no existe.",
      });
    }
    this.db
      .prepare(
        `INSERT INTO borradores_politica_pombo (
          borrador_id, familia_id, billetera_id, instruccion_natural, reglas_propuestas_json, creado_en,
          confirmado, politica_version_base
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        params.borrador_id,
        params.familia_id,
        params.billetera_id,
        params.instruccion_natural,
        JSON.stringify(params.reglas_propuestas),
        params.creado_en,
        base.version
      );

    return {
      borrador_id: params.borrador_id,
      confirmado: false,
      reglas_propuestas: params.reglas_propuestas,
    };
  }

  public confirmarBorradorPoliticaPombo(
    actor: ActorSession,
    params: {
      borrador_id: string;
      evento_auditoria_id: string;
      correlacion_id: string;
      confirmado_en: string;
    }
  ): Politica {
    assertCanEditPolicy(actor);
    const row = this.db
      .prepare(
        `SELECT familia_id, billetera_id, reglas_propuestas_json, confirmado,
                politica_version_base, politica_version_resultante
         FROM borradores_politica_pombo
         WHERE borrador_id = ?`
      )
      .get(params.borrador_id) as
      | {
          familia_id: string;
          billetera_id: string;
          reglas_propuestas_json: string;
          confirmado: number;
          politica_version_base: number;
          politica_version_resultante: number | null;
        }
      | undefined;

    if (!row) {
      throw new DomainError({
        codigo: "billetera_no_encontrada",
        httpStatus: 404,
        mensaje: "Borrador de política no encontrado.",
      });
    }

    assertSameFamilyOrNotFound(actor, row.familia_id, row.billetera_id);
    const reglas = JSON.parse(row.reglas_propuestas_json) as ReglaPolitica[];

    // Reintento: el borrador ya confirmado devuelve la política que produjo, sin crear otra versión.
    if (row.confirmado === 1 && row.politica_version_resultante !== null) {
      const previa = this.db
        .prepare("SELECT payload_json FROM politicas WHERE billetera_id = ? AND version = ?")
        .get(row.billetera_id, row.politica_version_resultante) as { payload_json: string };
      return JSON.parse(previa.payload_json) as Politica;
    }

    return withImmediateTransaction(this.db, () => {
      const actual = this.obtenerPoliticaVigente(actor, row.billetera_id);
      if (actual.version !== row.politica_version_base && !this.reglasSinCambiosDesde(actor,row.billetera_id,row.politica_version_base)) {
        throw new DomainError({
          codigo: "hash_no_coincide",
          httpStatus: 409,
          mensaje: `La política cambió desde que Pombo preparó el borrador (versión base ${row.politica_version_base}, vigente ${actual.version}); hay que preparar un borrador nuevo.`,
        });
      }

      const politica = this.actualizarPolitica(actor, {
        billetera_id: row.billetera_id,
        reglas,
        evento_auditoria_id: params.evento_auditoria_id,
        correlacion_id: params.correlacion_id,
        actualizada_en: params.confirmado_en,
      });

      const marcado = this.db
        .prepare(
          `UPDATE borradores_politica_pombo
           SET confirmado = 1, politica_version_resultante = ?
           WHERE borrador_id = ? AND confirmado = 0`
        )
        .run(politica.version, params.borrador_id);
      if (marcado.changes !== 1) {
        throw new DomainError({
          codigo: "hash_no_coincide",
          httpStatus: 409,
          mensaje: "El borrador ya fue confirmado por otra solicitud.",
        });
      }
      return politica;
    });
  }
}
