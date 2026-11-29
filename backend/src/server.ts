import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { formatAnnualTaxReportCsv, formatMonthlyStatementCsv } from "./api/csv-reports.ts";
import { buildExplicacionContexto, buildInterpretacionContexto } from "./api/pombo-context.ts";
import { registerStaticFrontendRoutes } from "./api/static-assets.ts";
import { ApprovalsService } from "./approvals/service.ts";
import { AuditChainService } from "./audit/service.ts";
import {
  loadEnvConfig,
  resolveRepoRootFromModuleDir,
  isPathInsideRepo,
  type BackendEnvConfig,
} from "./config/env.ts";
import { ContractRegistry, ContractValidationError } from "./contracts/registry.ts";
import type {
  Decision,
  EstadoPropuesta,
  PlantillaEdad,
  PomboOutput,
  Propuesta,
  ReglaPolitica,
  ResultadoEjecucion,
} from "./contracts/types.ts";
import { seedDemoDatabase, assertSafeDemoResetPath } from "./db/demo-reset.ts";
import { openSqliteDatabase, withImmediateTransaction } from "./db/sqlite.ts";
import {
  DomainError,
  type ActorSession,
  assertCanReadWalletAndMovements,
  assertIsTitular,
  assertSameFamilyOrNotFound,
} from "./families/authorization.ts";
import {
  FamiliesService,
  REQUIRED_BLOCKS_BY_COUNTRY,
  type DocumentoTyc,
} from "./families/service.ts";
import { LedgerService } from "./ledger/service.ts";
import { createDemoPinVerifier } from "./demo/operator-pin.ts";
import { createGuardedDemoP2PAdapter } from "./orchestrator/demo-p2p-runtime.ts";
import { registerDemoBalances, type DemoBalanceCaller } from "./orchestrator/demo-balances.ts";
import { buildBeloRealRuntime, type BeloRealRuntime } from "./orchestrator/belo-real-runtime.ts";
import { PomboExplanationGateway } from "./orchestrator/pombo-explanation-gateway.ts";
import { PomboProposalGateway } from "./orchestrator/pombo-proposal-gateway.ts";
import { LocalPomboReadPort, type PomboReadPort } from "./orchestrator/pombo-read-port.ts";
import {
  ProposalOrchestrator,
  createSimulatedProposalOrchestrator,
} from "./orchestrator/proposal-orchestrator.ts";
import type { PomboProvider } from "./pombo/ports.ts";
import { PomboRuntime } from "./pombo/runtime.ts";
import { SpeechService } from "./pombo/speech-service.ts";

export interface BuildServerOptions {
  rawEnv?: Record<string, string | undefined>;
  repoRoot?: string;
  sqlitePathOverride?: string;
  clock?: () => Date;
  approvalTtlSeconds?: number;
  speechFetch?: typeof fetch;
  demoBalanceCallers?: Record<"origen" | "tienda", DemoBalanceCaller>;
  demoExecutionLockHeld?: boolean;
  /** Reemplaza el proveedor principal de Pombo (solo pruebas, sin red). */
  pomboProvider?: PomboProvider;
}

export interface BackendRuntime {
  app: FastifyInstance;
  config: BackendEnvConfig;
  contracts: ContractRegistry;
  db: DatabaseSync;
  audit: AuditChainService;
  families: FamiliesService;
  ledger: LedgerService;
  approvals: ApprovalsService;
  orchestrator: ProposalOrchestrator;
  pombo: PomboRuntime;
  /** Puerto de lectura de Pombo (BK-37); respaldado por el ledger local. */
  pomboRead: PomboReadPort;
  /** Pasarela que convierte la propuesta de Pombo y la pasa por el motor (BK-37). */
  pomboProposal: PomboProposalGateway;
  /** Pasarela que arma la explicación de Pombo a partir de una decisión del motor (BK-37). */
  pomboExplanation: PomboExplanationGateway;
  /** Puente real con Belo; solo existe con `BELO_REAL_ENABLED=true` (config ya validada como local). */
  beloReal: BeloRealRuntime | null;
  close: () => Promise<void>;
}

/** Única familia que `demo:reset` siembra; el reset por HTTP solo opera sobre ella y sobre una base que no tenga otras. */
const DEMO_FAMILIA_ID = "fam_demo_01";
/** Nombre de la tienda de prueba de la demo de pago real (el mismo que usa la vista Kids). */
const DEMO_SHOP_NOMBRE = "Tienda de prueba";

/** Tope del objetivo de una meta de ahorro en el alta: 10.000.000 en unidades mayores con exponente 2. */
const MAX_META_OBJETIVO_UNIDADES_MENORES = 1_000_000_000;
const DEFAULT_META_OBJETIVO_UNIDADES_MENORES = 12_000_000;
const AVATAR_ID_PATTERN = /^[a-z0-9_-]{1,40}$/;

const ALTA_HIJO_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "nombre",
  "apodo",
  "edad",
  "avatar_id",
  "tyc",
  "meta_nombre",
  "meta_objetivo_unidades_menores",
]);

interface AltaHijoInput {
  nombre: string;
  apodo: string;
  edad: number;
  avatar_id: string;
  meta_nombre: string;
  meta_objetivo_unidades_menores: number;
  tyc: { version_documento: string; bloques: Array<{ bloque_id: string; aceptado: boolean }> };
}

function unprocessable(mensaje: string, codigo: "validacion_esquema" | "tyc_no_aceptados" = "validacion_esquema"): DomainError {
  return new DomainError({ codigo, httpStatus: 422, mensaje });
}

function optionalText(value: unknown, field: string, maxLen: number): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > maxLen) {
    throw unprocessable(`'${field}' debe ser un texto de 1 a ${maxLen} caracteres.`);
  }
  return value.trim();
}

/** Valida el cuerpo de `POST /hijos` sin corregir valores en silencio: todo lo inválido es 422. */
function parseAltaHijoBody(raw: unknown): AltaHijoInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw unprocessable("El cuerpo del alta debe ser un objeto JSON.");
  }
  const body = raw as Record<string, unknown>;
  const extra = Object.keys(body).filter((k) => !ALTA_HIJO_ALLOWED_KEYS.has(k));
  if (extra.length > 0) {
    throw unprocessable(`Campos no admitidos en el alta: ${extra.join(", ")}.`);
  }

  const nombre = optionalText(body.nombre, "nombre", 30);
  if (nombre === null) throw unprocessable("Se requiere 'nombre' (1-30 caracteres).");
  const edad = body.edad;
  if (typeof edad !== "number" || !Number.isInteger(edad) || edad < 6 || edad > 17) {
    throw unprocessable("'edad' debe ser un entero entre 6 y 17.");
  }
  const apodo = optionalText(body.apodo, "apodo", 30) ?? nombre;

  let avatarId = "leo";
  if (body.avatar_id !== undefined) {
    if (typeof body.avatar_id !== "string" || !AVATAR_ID_PATTERN.test(body.avatar_id)) {
      throw unprocessable("'avatar_id' debe cumplir ^[a-z0-9_-]{1,40}$.");
    }
    avatarId = body.avatar_id;
  }

  const metaNombre = optionalText(body.meta_nombre, "meta_nombre", 40) ?? "Mi meta de ahorro";
  let metaObjetivo = DEFAULT_META_OBJETIVO_UNIDADES_MENORES;
  if (body.meta_objetivo_unidades_menores !== undefined) {
    const v = body.meta_objetivo_unidades_menores;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > MAX_META_OBJETIVO_UNIDADES_MENORES) {
      throw unprocessable(
        `'meta_objetivo_unidades_menores' debe ser un entero entre 1 y ${MAX_META_OBJETIVO_UNIDADES_MENORES}.`
      );
    }
    metaObjetivo = v;
  }

  const tyc = body.tyc as Record<string, unknown> | undefined;
  if (typeof tyc !== "object" || tyc === null || Array.isArray(tyc)) {
    throw unprocessable("Se requiere 'tyc' con la versión del documento y las casillas aceptadas.", "tyc_no_aceptados");
  }
  if (typeof tyc.version_documento !== "string" || !Array.isArray(tyc.bloques)) {
    throw unprocessable("'tyc' requiere 'version_documento' y la lista 'bloques'.", "tyc_no_aceptados");
  }
  const bloques = tyc.bloques.map((b) => {
    const item = b as Record<string, unknown> | null;
    if (
      typeof item !== "object" ||
      item === null ||
      typeof item.bloque_id !== "string" ||
      typeof item.aceptado !== "boolean"
    ) {
      throw unprocessable("Cada bloque de 'tyc.bloques' requiere 'bloque_id' y 'aceptado'.", "tyc_no_aceptados");
    }
    return { bloque_id: item.bloque_id, aceptado: item.aceptado };
  });

  return {
    nombre,
    apodo,
    edad,
    avatar_id: avatarId,
    meta_nombre: metaNombre,
    meta_objetivo_unidades_menores: metaObjetivo,
    tyc: { version_documento: tyc.version_documento, bloques },
  };
}

/** Exige una aceptación afirmativa y explícita de cada bloque obligatorio del documento vigente de la familia. */
function assertTycPorBloque(tyc: AltaHijoInput["tyc"], vigente: DocumentoTyc): ReadonlyArray<string> {
  const requeridos = REQUIRED_BLOCKS_BY_COUNTRY[vigente.pais];
  if (tyc.version_documento !== vigente.version_documento) {
    throw unprocessable(
      `La aceptación debe corresponder al documento vigente ${vigente.version_documento}.`,
      "tyc_no_aceptados"
    );
  }
  const ids = tyc.bloques.map((b) => b.bloque_id);
  const unicos = new Set(ids);
  const completo =
    ids.length === requeridos.length &&
    unicos.size === ids.length &&
    requeridos.every((id) => unicos.has(id));
  if (!completo || tyc.bloques.some((b) => b.aceptado !== true)) {
    throw unprocessable(
      `Debe aceptar de forma individual los ${requeridos.length} bloques obligatorios (${requeridos.join(", ")}).`,
      "tyc_no_aceptados"
    );
  }
  return requeridos;
}

function safeFilenameSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "billetera";
}

function buildPomboHttpPayload(
  actor: ActorSession,
  params: {
    propuesta_id?: string;
    etapa_pombo: string;
    origen: string;
    motivo_respaldo: string | null;
    salida: PomboOutput;
  }
) {
  if (actor.rol === "hijo") {
    // Redacción estricta para perfil Kids: nunca exponer mensaje_padre ni señales/score de alerta_riesgo.
    return {
      ...(params.propuesta_id ? { propuesta_id: params.propuesta_id } : {}),
      etapa_pombo: params.etapa_pombo,
      origen: params.origen,
      motivo_respaldo: params.motivo_respaldo,
      mensaje_nino: params.salida.mensaje_nino,
      mensaje_padre: null,
      salida: {
        decision_sugerida: params.salida.decision_sugerida,
        propuesta: params.salida.propuesta,
        mensaje_nino: params.salida.mensaje_nino,
        datos_faltantes: params.salida.datos_faltantes,
      },
    };
  }
  return {
    ...(params.propuesta_id ? { propuesta_id: params.propuesta_id } : {}),
    etapa_pombo: params.etapa_pombo,
    origen: params.origen,
    motivo_respaldo: params.motivo_respaldo,
    mensaje_nino: params.salida.mensaje_nino,
    mensaje_padre: params.salida.mensaje_padre,
    salida: params.salida,
  };
}

function resolveActorFromRequest(families: FamiliesService, req: FastifyRequest): ActorSession {
  const headerUserId =
    typeof req.headers["x-actor-id"] === "string" ? req.headers["x-actor-id"].trim() : "";
  if (!headerUserId) {
    throw new DomainError({
      codigo: "no_autenticado",
      httpStatus: 401,
      mensaje: "Falta la cabecera de sesión 'x-actor-id'.",
    });
  }
  return families.resolveActorSession(headerUserId);
}

function readIdempotencyKey(req: FastifyRequest, bodyKey: unknown, accion: string): string {
  if (bodyKey !== undefined && typeof bodyKey !== "string") {
    throw new DomainError({
      codigo: "idempotency_key_requerida",
      httpStatus: 400,
      mensaje: `${accion}: 'clave_idempotencia' debe ser un texto.`,
    });
  }
  const headerIdem =
    typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"].trim() : "";
  const clave = (bodyKey as string | undefined)?.trim() || headerIdem;
  if (!clave) {
    throw new DomainError({
      codigo: "idempotency_key_requerida",
      httpStatus: 400,
      mensaje: `${accion} exige 'clave_idempotencia' o cabecera 'Idempotency-Key'.`,
    });
  }
  return clave;
}

function sendErrorEnvelope(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof DomainError) {
    return reply.status(err.httpStatus).send(err.toEnvelope());
  }
  if (err instanceof ContractValidationError) {
    return reply.status(422).send({
      error: {
        codigo: "validacion_esquema",
        mensaje: err.message,
        reintentable: false,
        detalle: {
          schema: err.schemaName,
          errores: err.errors.map((e) => ({
            path: e.instancePath || "/",
            message: e.message ?? "inválido",
          })),
        },
      },
    });
  }
  return reply.status(500).send({
    error: {
      codigo: "error_interno",
      mensaje: "Ocurrió un error interno inesperado.",
      reintentable: true,
    },
  });
}

export function buildServer(options: BuildServerOptions = {}): BackendRuntime {
  const repoRoot = options.repoRoot ?? resolveRepoRootFromModuleDir(import.meta.dirname);
  const config = loadEnvConfig(options.rawEnv ?? process.env, repoRoot);
  const contracts = new ContractRegistry(repoRoot);
  const dbPath = options.sqlitePathOverride ?? config.demoDbPath;
  if((options.rawEnv ?? process.env).BELO_DEMO_EXECUTION_ENABLED === "true" && !options.demoBalanceCallers && (dbPath===":memory:" || isPathInsideRepo(dbPath,repoRoot))) throw new Error("El pago real exige base persistente privada fuera del repositorio.");
  if((options.rawEnv ?? process.env).BELO_DEMO_EXECUTION_ENABLED === "true" && !options.demoBalanceCallers && !options.demoExecutionLockHeld)throw new Error("Usá el arranque dedicado de demo real con bloqueo de proceso.");
  const db = openSqliteDatabase(dbPath);
  const clock = options.clock ?? (() => new Date());

  const audit = new AuditChainService(db, contracts);
  const families = new FamiliesService({ db, contracts, repoRoot });
  const ledger = new LedgerService({ db, contracts, families });
  const approvals = new ApprovalsService({
    db,
    contracts,
    audit,
    approvalTtlSeconds: options.approvalTtlSeconds,
  });
  const app = Fastify({ logger: false });
  const demoBalances = registerDemoBalances(app, { raw: options.rawEnv ?? process.env, config, repoRoot,
    isTitular: request => { try { return resolveActorFromRequest(families, request).rol === "padre"; } catch { return false; } }, callers: options.demoBalanceCallers });
  if(demoBalances.executionEnabled && dbPath === ":memory:" && !options.demoBalanceCallers) throw new Error("El pago real requiere una base persistente; no se reinicia su presupuesto en memoria.");
  const demoPayments = demoBalances.paymentContext ? createGuardedDemoP2PAdapter({ db, contracts, ...demoBalances.paymentContext, clock }) : null;
  if(demoPayments)demoBalances.attachBudget(()=>demoPayments.budget());
  const verifyDemoPin=demoPayments?createDemoPinVerifier((options.rawEnv??process.env).BELO_DEMO_OPERATOR_PIN_HASH??""):null;
  const orchestrator = demoPayments ? new ProposalOrchestrator({db,contracts,audit,families,ledger,approvals,clock,belo:demoPayments})
    : createSimulatedProposalOrchestrator({db,contracts,audit,families,ledger,approvals,clock}).orchestrator;
  // Barrido periódico de cotizaciones reales vencidas: libera la reserva del niño sin depender
  // de un clic ni de escrituras en los GET de lectura.
  const realQuoteSweep = demoPayments ? setInterval(() => {
    try { orchestrator.vencerCotizacionesReales(families.resolveActorSession("usr_mama_demo"), "kid_santi"); }
    catch { /* Se reintenta en el próximo barrido. */ }
  }, 15_000) : null;
  realQuoteSweep?.unref();

  const pomboRead = new LocalPomboReadPort(ledger);
  const pomboProposal = new PomboProposalGateway(contracts);

  // El servidor (que sí puede ver config/ y contracts/) inyecta en el runtime de
  // Pombo la config mínima, la ruta del repo y el validador del esquema, para
  // que pombo/ permanezca aislado de esas capas (architecture-isolation).
  const pombo = new PomboRuntime(config, {
    repoRoot,
    apiKey: (options.rawEnv ?? process.env).GEMINI_API_KEY ?? null,
    validarSalida: (payload) => contracts.validate("pombo-output", payload),
    validarEntrada: (tarea, entrada) => contracts.validateEntry(tarea, entrada),
    ...(options.pomboProvider ? { geminiProvider: options.pomboProvider } : {}),
  });
  const speech = new SpeechService(options.rawEnv ?? process.env,
    dbPath === ":memory:" ? null : `${dbPath}.pombo-voice-usage.json`, clock, options.speechFetch);
  function registerSpeech(wallet: string, stage: PlantillaEdad, text: string, extraPrivate: string[] = []): string | null {
    if (!speech.available(stage)) return null;
    const family = db.prepare("SELECT familia_id FROM billeteras WHERE billetera_id=?").get(wallet) as {familia_id:string} | undefined;
    if (!family) return null;
    const names = db.prepare("SELECT nombre FROM usuarios WHERE familia_id=?").all(family.familia_id) as Array<{ nombre: string }>;
    const nicknames = db.prepare("SELECT apodo FROM perfiles_kids_detalle WHERE familia_id=?").all(family.familia_id) as Array<{ apodo: string }>;
    return speech.register(wallet, stage, text, [...names.map(n => n.nombre), ...nicknames.map(n => n.apodo), ...extraPrivate].filter(Boolean));
  }
  const pomboExplanation = new PomboExplanationGateway(pombo);

  const beloReal = config.beloRealEnabled ? buildBeloRealRuntime(app, config, { db, contracts }) : null;

  app.post<{Params:{proposal:string};Body:{reference?:string;hash?:string;pin?:string}}>("/api/v1/demo/belo/propuestas/:proposal/confirmar",async(request,reply)=>{
    if(!demoPayments||!demoBalances.trusted(request)||request.headers["x-belo-demo"]!=="1")return reply.code(403).send({error:{mensaje:"El pago real no está habilitado."}});
    try{
      const actor=resolveActorFromRequest(families,request);
      if(actor.rol!=="padre")return reply.code(403).send({error:{mensaje:"Solo el titular puede confirmar este pago."}});
      const pinStatus=verifyDemoPin!(request.body?.pin);
      if(pinStatus!=="ok")return reply.code(pinStatus==="locked"?429:403).send({error:{mensaje:pinStatus==="locked"?"Demasiados intentos de PIN. Esperá 5 minutos.":"PIN del titular incorrecto."}});
      const result=await orchestrator.confirmarCotizacionReal(actor,{propuesta_id:request.params.proposal,referencia_proveedor:request.body?.reference??"",hash_cotizacion:request.body?.hash??""});
      return reply.send(result);
    }catch(error){return sendErrorEnvelope(reply,error);}
  });

  app.get("/health", async () => {
    return {
      status: "ok",
      contracts_loaded: contracts.getLoadedSchemaNames(),
    };
  });

  // BK-13: Rutas nuevas exclusivamente bajo `/api/v1` (deja `/v1` intacto para BK-11/BK-12)
  const registerBk13Routes = async (scoped: FastifyInstance) => {
    // BK-13: Sesión actual, miembros de la familia, hijos/billeteras y banderas seguras
    scoped.get("/session", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const familia = db
          .prepare(
            `SELECT familia_id, nombre, pais, zona_horaria, moneda, exponente
             FROM familias WHERE familia_id = ?`
          )
          .get(actor.familia_id) as {
          familia_id: string;
          nombre: string;
          pais: string;
          zona_horaria: string;
          moneda: string;
          exponente: number;
        };

        const usuarios = db
          .prepare(
            `SELECT u.usuario_id, u.rol, u.nombre, u.edad, u.plantilla_edad, u.permisos_json,
                    p.apodo, p.avatar_id,
                    b.billetera_id, b.estado_billetera, b.disponible, b.reservado, b.ahorrado_en_metas, b.moneda, b.exponente
             FROM usuarios u
             LEFT JOIN perfiles_kids_detalle p ON p.usuario_id = u.usuario_id
             LEFT JOIN billeteras b ON b.hijo_usuario_id = u.usuario_id
             WHERE u.familia_id = ?
             ORDER BY u.creado_en ASC`
          )
          .all(actor.familia_id) as Array<{
          usuario_id: string;
          rol: string;
          nombre: string;
          edad: number | null;
          plantilla_edad: PlantillaEdad | null;
          permisos_json: string;
          apodo: string | null;
          avatar_id: string | null;
          billetera_id: string | null;
          estado_billetera: string | null;
          disponible: number | null;
          reservado: number | null;
          ahorrado_en_metas: number | null;
          moneda: string | null;
          exponente: number | null;
        }>;

        const hijos = usuarios
          .filter((u) => u.rol === "hijo" && (actor.rol !== "hijo" || u.usuario_id === actor.usuario_id))
          .map((u) => ({
            usuario_id: u.usuario_id,
            nombre: u.nombre,
            apodo: u.apodo ?? u.nombre,
            edad: u.edad ?? 11,
            plantilla_edad: u.plantilla_edad ?? "10_13",
            avatar_id: u.avatar_id ?? "leo",
            billetera_id: u.billetera_id,
            estado_billetera: u.estado_billetera,
            disponible: u.disponible,
            reservado: u.reservado,
            ahorrado_en_metas: u.ahorrado_en_metas,
            moneda: u.moneda ?? familia.moneda,
            exponente: u.exponente ?? familia.exponente,
          }));

        const adultos =
          actor.rol === "hijo"
            ? []
            : usuarios
                .filter((u) => u.rol === "padre" || u.rol === "cotutor")
                .map((u) => ({
                  usuario_id: u.usuario_id,
                  rol: u.rol,
                  nombre: u.nombre,
                  permisos: JSON.parse(u.permisos_json) as string[],
                }));

        const actorUsuario = usuarios.find((u) => u.usuario_id === actor.usuario_id);
        const tycDoc = actor.rol === "hijo" ? null : families.obtenerDocumentoTycVigente(actor.familia_id);

        return reply.status(200).send({
          actor: {
            usuario_id: actor.usuario_id,
            familia_id: actor.familia_id,
            rol: actor.rol,
            nombre: actorUsuario?.nombre ?? actor.usuario_id,
            permisos: actor.permisos,
          },
          familia,
          hijos,
          adultos,
          ...(tycDoc
            ? {
                tyc_vigente: {
                  pais: tycDoc.pais,
                  version_documento: tycDoc.version_documento,
                  bloques_requeridos: [...REQUIRED_BLOCKS_BY_COUNTRY[tycDoc.pais]],
                },
              }
            : {}),
          // Enlace público: false. Nunca expone tokens, secretos ni rutas reales de Belo.
          belo_real_enabled: beloReal !== null,
          pombo_usa_gemini: pombo.usaraGemini,
          demo_reset_enabled: config.demoResetEnabled && beloReal === null && demoPayments === null,
          demo_real_enabled: demoPayments !== null,
        });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13: Estado consolidado de una billetera para sincronizar Padre y Kids
    scoped.get("/billeteras/:billeteraId/estado", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const nowIso = clock().toISOString();

        const saldo = ledger.obtenerSaldo(actor, billeteraId, nowIso);
        const politica = families.obtenerPoliticaVigente(actor, billeteraId);
        const metas = ledger.obtenerProgresoMetas(actor, billeteraId);
        const movimientos = ledger.listarMovimientos(actor, billeteraId);

        const childRow = db
          .prepare(
            `SELECT u.usuario_id, u.nombre, u.edad, u.plantilla_edad, p.apodo, p.avatar_id
             FROM billeteras b
             JOIN usuarios u ON u.usuario_id = b.hijo_usuario_id
             LEFT JOIN perfiles_kids_detalle p ON p.usuario_id = u.usuario_id
             WHERE b.billetera_id = ?`
          )
          .get(billeteraId) as {
          usuario_id: string;
          nombre: string;
          edad: number | null;
          plantilla_edad: PlantillaEdad | null;
          apodo: string | null;
          avatar_id: string | null;
        };

        let bandejaPadre: ReturnType<ProposalOrchestrator["listarBandejaPadre"]> | null = null;
        let propuestasKids: Array<
          Omit<ReturnType<ProposalOrchestrator["obtenerVistaPropuesta"]>, "saldo"> & {
            motivo_rechazo_belo:
              | "aprobacion_proveedor_rechazada"
              | "aprobacion_proveedor_vencida"
              | null;
          }
        > = [];

        if (actor.rol === "hijo") {
          const rows = db
            .prepare(
              `SELECT propuesta_id, ultimo_resultado_ejecucion_json FROM propuestas
               WHERE billetera_id = ?
               ORDER BY actualizada_en DESC
               LIMIT 10`
            )
            .all(billeteraId) as Array<{
            propuesta_id: string;
            ultimo_resultado_ejecucion_json: string | null;
          }>;
          propuestasKids = rows.map((r) => {
            const vista = orchestrator.obtenerVistaPropuesta(actor, r.propuesta_id, nowIso);
            const { saldo: _omitSaldo, ...vistaSinSaldo } = vista as ReturnType<
              ProposalOrchestrator["obtenerVistaPropuesta"]
            > & { saldo?: unknown };
            let motivoRechazoBelo:
              | "aprobacion_proveedor_rechazada"
              | "aprobacion_proveedor_vencida"
              | null = null;
            if (vista.estado === "fallida" && r.ultimo_resultado_ejecucion_json) {
              try {
                const resEj = JSON.parse(r.ultimo_resultado_ejecucion_json) as ResultadoEjecucion;
                if (
                  resEj.motivo_rechazo === "aprobacion_proveedor_rechazada" ||
                  resEj.motivo_rechazo === "aprobacion_proveedor_vencida"
                ) {
                  motivoRechazoBelo = resEj.motivo_rechazo;
                }
              } catch {
                // ignorar JSON malformado
              }
            }
            return { ...vistaSinSaldo, motivo_rechazo_belo: motivoRechazoBelo } as (typeof propuestasKids)[number];
          });
        } else {
          bandejaPadre = orchestrator.listarBandejaPadre(actor, billeteraId, nowIso);
        }

        const umbralRule = politica.reglas.find(
          (r) => r.activa && r.tipo === "limite_transaccion" && "max" in r
        ) as Extract<ReglaPolitica, { max: unknown }> | undefined;
        const semanalRule = politica.reglas.find(
          (r) => r.activa && r.tipo === "limite_semanal" && "max" in r
        ) as Extract<ReglaPolitica, { max: unknown }> | undefined;
        const politicaRespuesta =
          actor.rol === "hijo"
            ? {
                version: politica.version,
                plantilla_edad: politica.plantilla_edad,
                voz_pombo_habilitada: politica.voz_pombo_habilitada === true,
                voz_pombo_disponible: speech.available(politica.plantilla_edad),
                umbral_unidades_menores: umbralRule?.max.unidades_menores ?? null,
                limite_semanal_unidades_menores: semanalRule?.max.unidades_menores ?? null,
              }
            : politica;

        if(bandejaPadre && demoPayments) bandejaPadre={...bandejaPadre,propuestas:bandejaPadre.propuestas.map(item=>({...item,demo_real_detalle:demoPayments.detail(item.propuesta.propuesta_id)}))};
        return reply.status(200).send({
          ...(demoPayments ? {demo_real:{enabled:true,ready:demoBalances.paymentContext!.ready(),currency:"COP",contact_id:"demo_shop",belotag:demoBalances.paymentContext!.shop,max_payment:demoBalances.paymentContext!.maxPayment,budget:demoPayments.budget()}}:{}),
          billetera_id: billeteraId,
          hijo: {
            usuario_id: childRow.usuario_id,
            nombre: childRow.nombre,
            apodo: childRow.apodo ?? childRow.nombre,
            edad: childRow.edad ?? 11,
            plantilla_edad: childRow.plantilla_edad ?? politica.plantilla_edad,
            avatar_id: childRow.avatar_id ?? "leo",
          },
          saldo,
          politica: politicaRespuesta,
          metas,
          movimientos,
          bandeja_padre: bandejaPadre,
          propuestas_kids: propuestasKids,
        });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13: Actualizar política de una billetera (solo Titular)
    scoped.put("/billeteras/:billeteraId/politica", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const body = (req.body ?? {}) as {
          plantilla_edad?: PlantillaEdad;
          reglas?: ReglaPolitica[];
          voz_pombo_habilitada?: boolean;
        };
        if (body.voz_pombo_habilitada !== undefined && typeof body.voz_pombo_habilitada !== "boolean") {
          throw unprocessable("El permiso de audio debe ser booleano.");
        }
        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
        const updated = families.actualizarPolitica(actor, {
          billetera_id: billeteraId,
          plantilla_edad: body.plantilla_edad,
          reglas: body.reglas,
          voz_pombo_habilitada: body.voz_pombo_habilitada,
          evento_auditoria_id: `aud_pol_${randTag}`,
          correlacion_id: `corr_pol_${randTag}`,
          actualizada_en: nowIso,
        });
        return reply.status(200).send(updated);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13: Descongelar billetera (solo Titular; Co-tutor y Kids reciben 403)
    scoped.post("/billeteras/:billeteraId/descongelar", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
        const saldo = ledger.descongelarBilletera(actor, {
          billetera_id: billeteraId,
          evento_auditoria_id: `aud_unfreeze_${randTag}`,
          correlacion_id: `corr_unfreeze_${randTag}`,
          now_iso: nowIso,
        });
        return reply.status(200).send({ saldo });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13: Alta de nuevo hijo atómica con TyC por bloque y saldo inicial 0 (se fondea por mesada)
    scoped.post("/hijos", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        assertIsTitular(actor, "crear un hijo y su billetera");

        const input = parseAltaHijoBody(req.body);
        const docTyc = families.obtenerDocumentoTycVigente(actor.familia_id);
        const bloquesRequeridos = assertTycPorBloque(input.tyc, docTyc);

        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 8);
        const slug =
          input.nombre
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "")
            .slice(0, 14) || "hijo";
        const hijoId = `kid_${slug}_${randTag}`;

        const created = withImmediateTransaction(db, () => {
          const perfil = families.crearPerfilKids(actor, {
            usuario_id: hijoId,
            nombre: input.nombre,
            apodo: input.apodo,
            edad: input.edad,
            avatar_id: input.avatar_id,
            creado_en: nowIso,
          });

          families.registrarAceptacionTyc(actor, {
            id: randomUUID(),
            titular_user_id: actor.usuario_id,
            hijo_id: hijoId,
            pais: docTyc.pais,
            version_documento: docTyc.version_documento,
            hash_documento_sha256: docTyc.hash_documento_sha256,
            bloques_requeridos: [...bloquesRequeridos],
            bloques_aceptados: input.tyc.bloques.map((b) => ({
              bloque_id: b.bloque_id,
              aceptado: true as const,
              timestamp_utc: nowIso,
            })),
            fecha_hora_utc: nowIso,
            dispositivo: {
              ip_address: req.ip || "127.0.0.1",
              user_agent: String(req.headers["user-agent"] || "belo-kids-web"),
              app_version: "0.1.0",
              platform: "web",
            },
            metodo_aceptacion: "clickwrap_explicit_checkboxes",
            estado: "activo",
          });

          const createdWallet = ledger.crearBilleteraParaHijo(actor, {
            billetera_id: hijoId,
            hijo_usuario_id: hijoId,
            plantilla_edad: perfil.plantilla_edad,
            saldo_inicial_unidades_menores: 0,
            meta_inicial: {
              meta_id: "meta_principal",
              nombre: input.meta_nombre,
              objetivo_unidades_menores: input.meta_objetivo_unidades_menores,
              acumulado_inicial_unidades_menores: 0,
            },
            creada_en: nowIso,
            evento_auditoria_id: `aud_wallet_${randTag}`,
            correlacion_id: `corr_wallet_${randTag}`,
          });

          return {
            perfil,
            saldo: createdWallet.saldo,
            politica: createdWallet.politica,
          };
        });

        return reply.status(201).send(created);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-20: Movimientos reales desde SQLite
    scoped.get("/billeteras/:billeteraId/movimientos", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const movimientos = ledger.listarMovimientos(actor, billeteraId);
        return reply.status(200).send({ billetera_id: billeteraId, movimientos });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-20: Extracto mensual en JSON o CSV desde movimientos reales
    scoped.get("/billeteras/:billeteraId/extractos/:periodoMes", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId, periodoMes } = req.params as {
          billeteraId: string;
          periodoMes: string;
        };
        const { format } = (req.query ?? {}) as { format?: string };
        const view = ledger.descargarExtractoMensual(actor, billeteraId, periodoMes);
        if (format === "csv") {
          const csv = formatMonthlyStatementCsv(view);
          return reply
            .status(200)
            .header("Content-Type", "text/csv; charset=utf-8")
            .header(
              "Content-Disposition",
              `attachment; filename="extracto-${safeFilenameSegment(billeteraId)}-${safeFilenameSegment(periodoMes)}.csv"`
            )
            .send(csv);
        }
        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-20 / BK-9: Reporte anual fiscal (solo Titular; Co-tutor recibe 403)
    scoped.get("/billeteras/:billeteraId/reporte-anual/:anio", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId, anio } = req.params as { billeteraId: string; anio: string };
        const { format } = (req.query ?? {}) as { format?: string };
        if (!/^\d{4}$/.test(anio)) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El año fiscal debe ser un entero válido de 4 dígitos (AAAA).",
          });
        }
        const parsedYear = Number.parseInt(anio, 10);
        if (parsedYear < 2000 || parsedYear > 2100) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El año fiscal debe estar entre 2000 y 2100.",
          });
        }
        const view = ledger.descargarReporteAnualFiscal(actor, billeteraId, parsedYear);
        if (format === "csv") {
          const csv = formatAnnualTaxReportCsv(view);
          return reply
            .status(200)
            .header("Content-Type", "text/csv; charset=utf-8")
            .header(
              "Content-Disposition",
              `attachment; filename="reporte-anual-${safeFilenameSegment(billeteraId)}-${parsedYear}.csv"`
            )
            .send(csv);
        }
        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-36: Explicación de Pombo (par espejo niño + padre, con respaldo automático sin bloqueo)
    // Solo referencias opacas del servidor. Nunca se admite texto libre para facturar TTS.
    scoped.post("/pombo/voz", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const body = req.body as Record<string, unknown> | null;
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(k => !["billetera_id", "respuesta_id"].includes(k)) ||
            typeof body.billetera_id !== "string" || typeof body.respuesta_id !== "string") {
          throw unprocessable("Se requieren billetera_id y respuesta_id, sin texto adicional.");
        }
        const policy = families.obtenerPoliticaVigente(actor, body.billetera_id);
        if (!speech.owns(body.respuesta_id, body.billetera_id)) return reply.status(204).send();
        if (!policy.voz_pombo_habilitada) return reply.status(204).send();
        const audio = speech.audio(body.respuesta_id, body.billetera_id);
        // Si el cliente corta (incluso antes de leer el cuerpo), cerrar el generador libera
        // la síntesis en curso; si no, `busy` quedaría activo y silenciaría la voz para todos.
        reply.raw.once("close", () => { void audio.return(undefined).catch(() => {}); });
        const first = await audio.next();
        if (first.done) return reply.status(204).send();
        async function* bodyStream() {
          try { yield first.value; yield* audio; }
          finally { await audio.return(undefined); }
        }
        return reply.header("Content-Type", "audio/mpeg")
          .header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff")
          .send(Readable.from(bodyStream()));
      } catch (err) { return sendErrorEnvelope(reply, err); }
    });

    scoped.post("/pombo/explicar", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const body = (req.body ?? {}) as {
          billetera_id?: string;
          propuesta_id?: string;
        };
        if (!body.billetera_id || !body.propuesta_id) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "Se requiere 'billetera_id' y 'propuesta_id'.",
          });
        }

        const walletRow = db
          .prepare(
            `SELECT b.familia_id, b.hijo_usuario_id, u.nombre, u.edad, u.plantilla_edad
             FROM billeteras b
             JOIN usuarios u ON u.usuario_id = b.hijo_usuario_id
             WHERE b.billetera_id = ?`
          )
          .get(body.billetera_id) as
          | {
              familia_id: string;
              hijo_usuario_id: string;
              nombre: string;
              edad: number | null;
              plantilla_edad: PlantillaEdad | null;
            }
          | undefined;

        if (!walletRow) {
          throw new DomainError({
            codigo: "billetera_no_encontrada",
            httpStatus: 404,
            mensaje: `Billetera '${body.billetera_id}' no encontrada.`,
          });
        }
        assertCanReadWalletAndMovements(
          actor,
          walletRow.familia_id,
          walletRow.hijo_usuario_id,
          body.billetera_id
        );

        const propRow = db
          .prepare(
            `SELECT p.estado, p.propuesta_json,
                    COALESCE(dr.decision_json, di.decision_json) AS decision_json
             FROM propuestas p
             LEFT JOIN decisiones di ON di.decision_id = p.decision_inicial_id
             LEFT JOIN decisiones dr ON dr.decision_id = p.decision_reevaluacion_id
             WHERE p.propuesta_id = ? AND p.billetera_id = ?`
          )
          .get(body.propuesta_id, body.billetera_id) as
          | {
              estado: EstadoPropuesta;
              propuesta_json: string;
              decision_json: string | null;
            }
          | undefined;

        if (!propRow || !propRow.decision_json) {
          throw new DomainError({
            codigo: "propuesta_no_encontrada",
            httpStatus: 404,
            mensaje: `Propuesta '${body.propuesta_id}' no encontrada en la billetera.`,
          });
        }

        const propuesta = JSON.parse(propRow.propuesta_json) as Propuesta;
        const decision = JSON.parse(propRow.decision_json) as Decision;
        const saldo = ledger.obtenerSaldo(actor, body.billetera_id, clock().toISOString());

        const contexto = buildExplicacionContexto({
          plantillaEdad: walletRow.plantilla_edad ?? "10_13",
          ninoNombre: walletRow.nombre,
          ninoEdad: walletRow.edad ?? 11,
          propuesta,
          estadoPropuesta: propRow.estado,
          decision,
          saldo,
        });

        const turno = await pombo.procesarTurno(contexto);
        return reply.status(200).send(
          { ...buildPomboHttpPayload(actor, {
            propuesta_id: body.propuesta_id,
            etapa_pombo: contexto.etapa_pombo,
            origen: turno.origen,
            motivo_respaldo: turno.motivoRespaldo ?? null,
            salida: turno.salida,
          }), respuesta_voz_id: registerSpeech(body.billetera_id, walletRow.plantilla_edad ?? "10_13",
            turno.salida.mensaje_nino ?? "", [propuesta.comercio?.nombre ?? "", propuesta.contraparte?.nombre ?? ""]) }
        );
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-36: Interpretación de pedido del niño por Pombo (Gemini o respaldo)
    scoped.post("/pombo/interpretar", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const body = (req.body ?? {}) as {
          billetera_id?: string;
          mensaje_nino?: string;
        };
        const mensaje = typeof body.mensaje_nino === "string" ? body.mensaje_nino.trim() : "";
        if (!body.billetera_id || !mensaje || mensaje.length > 500) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "Se requiere 'billetera_id' y 'mensaje_nino' (1 a 500 caracteres).",
          });
        }

        const walletRow = db
          .prepare(
            `SELECT b.familia_id, b.hijo_usuario_id, b.moneda, b.exponente, u.nombre, u.edad, u.plantilla_edad
             FROM billeteras b
             JOIN usuarios u ON u.usuario_id = b.hijo_usuario_id
             WHERE b.billetera_id = ?`
          )
          .get(body.billetera_id) as
          | {
              familia_id: string;
              hijo_usuario_id: string;
              moneda: string;
              exponente: number;
              nombre: string;
              edad: number | null;
              plantilla_edad: PlantillaEdad | null;
            }
          | undefined;

        if (!walletRow) {
          throw new DomainError({
            codigo: "billetera_no_encontrada",
            httpStatus: 404,
            mensaje: `Billetera '${body.billetera_id}' no encontrada.`,
          });
        }
        assertCanReadWalletAndMovements(
          actor,
          walletRow.familia_id,
          walletRow.hijo_usuario_id,
          body.billetera_id
        );

        const contexto = buildInterpretacionContexto({
          turnoId: `turno_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          plantillaEdad: walletRow.plantilla_edad ?? "10_13",
          ninoNombre: walletRow.nombre,
          ninoEdad: walletRow.edad ?? 11,
          moneda: walletRow.moneda,
          mensajeNino: mensaje,
        });

        const turno = await pombo.procesarTurno(contexto);
        // Lo que Pombo entendió, listo para que el niño lo confirme y se envíe a
        // POST /solicitudes. Pombo solo sugiere: al enviarse, el motor decide.
        // En la demo de pago real, el único destino es la tienda de prueba.
        const sugerencia = pomboProposal.sugerirSolicitud(
          turno.salida,
          { billetera_id: body.billetera_id, moneda: walletRow.moneda, exponente: walletRow.exponente },
          demoPayments
            ? { contacto_id: "demo_shop", nombre: DEMO_SHOP_NOMBRE, max_payment: demoBalances.paymentContext!.maxPayment }
            : null
        );
        // El chat también ofrece voz: solo se registra la respuesta validada de Pombo,
        // nunca el mensaje libre del niño ni la sugerencia.
        return reply.status(200).send({
          ...buildPomboHttpPayload(actor, {
            etapa_pombo: contexto.etapa_pombo,
            origen: turno.origen,
            motivo_respaldo: turno.motivoRespaldo ?? null,
            salida: turno.salida,
          }),
          respuesta_voz_id: registerSpeech(body.billetera_id!, walletRow.plantilla_edad ?? "10_13", turno.salida.mensaje_nino ?? ""),
          solicitud_sugerida: sugerencia?.solicitud ?? null,
          solicitud_sugerida_aviso: sugerencia?.aviso ?? null,
        });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-13 / BK-31: Reiniciar base de demo (solo con DEMO_RESET_ENABLED=true, ruta demo segura y solo fam_demo_01)
    scoped.post("/demo/reset", async (req, reply) => {
      try {
        if (
          !config.demoResetEnabled ||
          beloReal !== null || demoPayments !== null ||
          (config.appEnv !== "local" && config.appEnv !== "test")
        ) {
          throw new DomainError({
            codigo: "sin_permiso",
            httpStatus: 403,
            mensaje:
              "El reinicio de demo requiere DEMO_RESET_ENABLED=true en entorno local o test sin Belo real.",
          });
        }
        const actor = resolveActorFromRequest(families, req);
        assertIsTitular(actor, "reiniciar los datos de demo");
        if (actor.familia_id !== DEMO_FAMILIA_ID) {
          throw new DomainError({
            codigo: "sin_permiso",
            httpStatus: 403,
            mensaje: "El reinicio de demo solo puede operar sobre la familia de demostración.",
          });
        }
        const otrasFamilias = db
          .prepare("SELECT COUNT(*) AS n FROM familias WHERE familia_id != ?")
          .get(DEMO_FAMILIA_ID) as { n: number };
        if (otrasFamilias.n > 0) {
          throw new DomainError({
            codigo: "sin_permiso",
            httpStatus: 403,
            mensaje: "No se permite reiniciar la base por HTTP cuando existen otras familias registradas.",
          });
        }
        assertSafeDemoResetPath(dbPath, repoRoot);
        const summary = seedDemoDatabase(db, contracts);
        return reply.status(200).send({ ok: true, summary });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });
  };

  // Rutas originales de BK-11 y BK-12 (se mantienen intactas en `/v1` y `/api/v1`)
  const registerBk11And12Routes = async (scoped: FastifyInstance) => {

    // BK-11: Crear y evaluar solicitud de compra/suscripción/P2P
    scoped.post("/solicitudes", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const headerIdem =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"].trim()
            : "";
        const body = (req.body ?? {}) as {
          billetera_id?: string;
          idempotency_key?: string;
          tipo?: "compra" | "suscripcion" | "transferencia_p2p" | "ahorro_meta" | "mesada";
          monto?: { unidades_menores: number; exponente: number; moneda: string };
          categoria?: string;
          recurrente?: boolean;
          comercio?: { id?: string; nombre: string };
          contraparte?: { contacto_id: string; nombre?: string };
          contexto?: { resumen_para_padre?: string; solicitud_nino?: string };
        };

        const idempotencyKey = body.idempotency_key?.trim() || headerIdem;
        if (!idempotencyKey) {
          throw new DomainError({
            codigo: "idempotency_key_requerida",
            httpStatus: 400,
            mensaje: "La solicitud exige 'idempotency_key' o cabecera 'Idempotency-Key'.",
          });
        }

        if (!body.billetera_id || !body.tipo || !body.monto || !body.categoria) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "Faltan campos obligatorios ('billetera_id', 'tipo', 'monto', 'categoria').",
          });
        }

        const view = await orchestrator.procesarSolicitud(actor, {
          billetera_id: body.billetera_id,
          idempotency_key: idempotencyKey,
          tipo: body.tipo,
          monto: body.monto,
          categoria: body.categoria as Parameters<ProposalOrchestrator["procesarSolicitud"]>[1]["categoria"],
          recurrente: body.recurrente,
          comercio: body.comercio,
          contraparte: body.contraparte,
          contexto: body.contexto,
          creada_en: clock().toISOString(),
        });

        return reply.status(200).send(actor.rol === "hijo" ? orchestrator.toKidsView(view) : view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Consultar estado de propuesta (vista Padre completa o vista Kids redactada)
    scoped.get("/propuestas/:propuestaId", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { propuestaId } = req.params as { propuestaId: string };
        const view = orchestrator.obtenerVistaPropuesta(actor, propuestaId);
        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Bandeja de aprobaciones y propuestas para Padre/Cotutor
    scoped.get("/billeteras/:billeteraId/bandeja-padre", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const bandeja = orchestrator.listarBandejaPadre(actor, billeteraId);
        return reply.status(200).send(bandeja);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Aprobar o rechazar una solicitud pendiente desde Padre
    scoped.post("/aprobaciones/:aprobacionId/decision", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { aprobacionId } = req.params as { aprobacionId: string };
        const headerIdem =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"].trim()
            : "";
        const body = (req.body ?? {}) as {
          resultado?: "aprobar" | "rechazar";
          hash_propuesta?: string;
          canal?: "app_padre" | "notificacion_push";
          comentario?: string;
          idempotency_key?: string;
        };

        const idempotencyKey = body.idempotency_key?.trim() || headerIdem;
        if (!idempotencyKey) {
          throw new DomainError({
            codigo: "idempotency_key_requerida",
            httpStatus: 400,
            mensaje: "Decidir una aprobación exige 'idempotency_key' o cabecera 'Idempotency-Key'.",
          });
        }

        if (
          (body.resultado !== "aprobar" && body.resultado !== "rechazar") ||
          !body.hash_propuesta
        ) {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "Se requiere 'resultado' ('aprobar' | 'rechazar') y 'hash_propuesta'.",
          });
        }

        const view = await orchestrator.decidirAprobacion(actor, {
          aprobacion_id: aprobacionId,
          resultado: body.resultado,
          hash_propuesta: body.hash_propuesta,
          canal: body.canal,
          comentario: body.comentario,
          idempotency_key: idempotencyKey,
          decidido_en: clock().toISOString(),
        });

        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Conciliar operación incierto o pendiente_proveedor por referencia_proveedor
    scoped.post("/propuestas/:propuestaId/conciliar", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { propuestaId } = req.params as { propuestaId: string };
        const view = await orchestrator.conciliarPropuesta(actor, {
          propuesta_id: propuestaId,
          now_iso: clock().toISOString(),
        });
        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Resolución manual tras agotamiento de conciliación
    scoped.post("/propuestas/:propuestaId/revision-manual", async (req, reply) => {
      if(demoPayments)return reply.code(403).send({error:{mensaje:"Los pagos reales se concilian con Belo; no se pueden confirmar ni liberar manualmente."}});
      try {
        const actor = resolveActorFromRequest(families, req);
        const { propuestaId } = req.params as { propuestaId: string };
        const body = (req.body ?? {}) as { resolucion?: "confirmar" | "liberar" };
        if (body.resolucion !== "confirmar" && body.resolucion !== "liberar") {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "Se requiere 'resolucion' ('confirmar' | 'liberar').",
          });
        }
        const view = orchestrator.resolverRevisionManual(actor, {
          propuesta_id: propuestaId,
          resolucion: body.resolucion,
          now_iso: clock().toISOString(),
        });
        return reply.status(200).send(view);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Congelar billetera y cancelar aprobaciones pendientes en la misma familia
    scoped.post("/billeteras/:billeteraId/congelar", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const body = (req.body ?? {}) as { correlacion_id?: string };
        const result = await orchestrator.congelarBilleteraYCancelarPendientes(actor, {
          billetera_id: billeteraId,
          now_iso: clock().toISOString(),
          correlacion_id: body.correlacion_id,
        });
        return reply.status(200).send(result);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-11: Consultar auditoría verificable de una billetera (solo Padre / Cotutor)
    scoped.get("/billeteras/:billeteraId/auditoria", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const walletRow = db
          .prepare("SELECT familia_id FROM billeteras WHERE billetera_id = ?")
          .get(billeteraId) as { familia_id: string } | undefined;
        if (!walletRow) {
          throw new DomainError({
            codigo: "billetera_no_encontrada",
            httpStatus: 404,
            mensaje: `Billetera '${billeteraId}' no encontrada.`,
          });
        }
        assertSameFamilyOrNotFound(actor, walletRow.familia_id, billeteraId);
        if (actor.rol === "hijo") {
          throw new DomainError({
            codigo: "sin_permiso",
            httpStatus: 403,
            mensaje: "El perfil Kids no tiene acceso al registro interno de auditoría.",
          });
        }
        const eventos = audit
          .listFamilyEvents(walletRow.familia_id)
          .filter((e) => e.billetera_id === billeteraId);
        const cadena = audit.verifyFamilyAuditChain(walletRow.familia_id);
        return reply.status(200).send({
          billetera_id: billeteraId,
          cadena_valida: cadena.valid,
          eventos,
        });
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-12: Recibir evento sintético de mesada y separar ahorro para la meta
    scoped.post("/billeteras/:billeteraId/mesadas", async (req, reply) => {
      if(demoPayments)return reply.code(403).send({error:{mensaje:"El presupuesto global de esta demo es fijo y no se recarga como mesada."}});
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        // Los ids de propuesta, movimientos y auditoría los genera siempre el servidor.
        const body = (req.body ?? {}) as { clave_idempotencia?: unknown; unidades_menores?: unknown };
        const claveIdempotencia = readIdempotencyKey(req, body.clave_idempotencia, "El evento de mesada");

        if (typeof body.unidades_menores !== "number") {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El cuerpo debe incluir 'unidades_menores' como entero positivo.",
          });
        }

        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
        const result = ledger.procesarEventoMesada(actor, {
          billetera_id: billeteraId,
          clave_idempotencia: claveIdempotencia,
          propuesta_id: `prop_mesada_${randTag}`,
          unidades_menores: body.unidades_menores,
          movimiento_mesada_id: `mov_mesada_${randTag}`,
          movimiento_ahorro_id: `mov_ahorro_${randTag}`,
          evento_auditoria_id: `aud_mesada_${randTag}`,
          correlacion_id: `corr_mesada_${randTag}`,
          now_iso: nowIso,
        });

        return reply.status(200).send(result);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-12: Configurar porcentaje de ahorro automático de una meta (0..100%)
    scoped.put("/billeteras/:billeteraId/metas/:metaId/ahorro", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId, metaId } = req.params as { billeteraId: string; metaId: string };
        const body = (req.body ?? {}) as { porcentaje_mesada?: unknown };

        if (typeof body.porcentaje_mesada !== "number") {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El cuerpo debe incluir 'porcentaje_mesada' como entero entre 0 y 100.",
          });
        }

        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
        const result = ledger.configurarAhorroMeta(actor, {
          billetera_id: billeteraId,
          meta_id: metaId,
          porcentaje_mesada: body.porcentaje_mesada,
          evento_auditoria_id: `aud_cfg_meta_${randTag}`,
          correlacion_id: `corr_cfg_meta_${randTag}`,
          actualizada_en: nowIso,
        });

        return reply.status(200).send(result);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-12: Separar saldo disponible hacia una meta de ahorro
    scoped.post("/billeteras/:billeteraId/metas/:metaId/aportes", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId, metaId } = req.params as { billeteraId: string; metaId: string };
        const body = (req.body ?? {}) as { clave_idempotencia?: unknown; unidades_menores?: unknown };
        const claveIdempotencia = readIdempotencyKey(req, body.clave_idempotencia, "El aporte a meta");

        if (typeof body.unidades_menores !== "number") {
          throw new DomainError({
            codigo: "validacion_esquema",
            httpStatus: 422,
            mensaje: "El cuerpo debe incluir 'unidades_menores' como entero positivo.",
          });
        }

        const nowIso = clock().toISOString();
        const randTag = randomUUID().replace(/-/g, "").slice(0, 12);
        const result = ledger.separarAhorroDisponibleAMeta(actor, {
          billetera_id: billeteraId,
          meta_id: metaId,
          clave_idempotencia: claveIdempotencia,
          unidades_menores: body.unidades_menores,
          movimiento_ahorro_id: `mov_aporte_${randTag}`,
          evento_auditoria_id: `aud_aporte_${randTag}`,
          correlacion_id: `corr_aporte_${randTag}`,
          now_iso: nowIso,
        });

        return reply.status(200).send(result);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });

    // BK-12: Consultar progreso de metas y saldos para Kids y Padre
    scoped.get("/billeteras/:billeteraId/metas", async (req, reply) => {
      try {
        const actor = resolveActorFromRequest(families, req);
        const { billeteraId } = req.params as { billeteraId: string };
        const progress = ledger.obtenerProgresoMetas(actor, billeteraId);
        return reply.status(200).send(progress);
      } catch (err) {
        return sendErrorEnvelope(reply, err);
      }
    });
  };

  // `/v1` mantiene únicamente las rutas originales de BK-11/BK-12; `/api/v1` agrega las rutas BK-13
  void app.register(registerBk11And12Routes, { prefix: "/v1" });
  void app.register(registerBk11And12Routes, { prefix: "/api/v1" });
  void app.register(registerBk13Routes, { prefix: "/api/v1" });

  // Vistas integradas y recursos visuales en el mismo origen
  registerStaticFrontendRoutes(app, repoRoot);

  app.addHook("onClose", async () => {
    if (realQuoteSweep) clearInterval(realQuoteSweep);
    await beloReal?.close().catch(() => undefined);
    await demoBalances.close().catch(() => undefined);
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  return {
    app,
    config,
    contracts,
    db,
    audit,
    families,
    ledger,
    approvals,
    orchestrator,
    pombo,
    pomboRead,
    pomboProposal,
    pomboExplanation,
    beloReal,
    close: async () => {
      await app.close();
    },
  };
}
