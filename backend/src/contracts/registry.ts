import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { ErrorObject, Options as AjvOptions, ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { resolveRepoRootFromModuleDir } from "../config/env.ts";
import type { Propuesta } from "./types.ts";

interface Ajv2020Instance {
  addSchema(schema: object): unknown;
  getSchema(keyRef: string): ValidateFunction | undefined;
}

type Ajv2020Constructor = new (opts?: AjvOptions) => Ajv2020Instance;
type AddFormatsFn = (ajv: Ajv2020Instance) => Ajv2020Instance;

const Ajv2020 =
  (Ajv2020Module as unknown as { default?: Ajv2020Constructor }).default ??
  (Ajv2020Module as unknown as Ajv2020Constructor);
const addFormats =
  (addFormatsModule as unknown as { default?: AddFormatsFn }).default ??
  (addFormatsModule as unknown as AddFormatsFn);

export type ContractSchemaName =
  | "comun"
  | "politica"
  | "propuesta"
  | "decision"
  | "aprobacion"
  | "saldo"
  | "auditoria"
  | "ejecucion"
  | "pombo-output";

/** Tareas de Pombo cuya entrada tiene esquema propio en prompts/pombo/v1/esquemas. */
export type PomboEntryTask = "interpretacion" | "explicacion";

const ENTRY_SCHEMA_FILES: Readonly<Record<PomboEntryTask, string>> = {
  interpretacion: "interpretacion-entrada.schema.json",
  explicacion: "explicacion-entrada.schema.json",
};

const REQUIRED_V1_SCHEMAS: ReadonlyArray<ContractSchemaName> = [
  "comun",
  "politica",
  "propuesta",
  "decision",
  "aprobacion",
  "saldo",
  "auditoria",
  "ejecucion",
  "pombo-output",
];

export class ContractValidationError extends Error {
  public readonly schemaName: ContractSchemaName;
  public readonly errors: ErrorObject[];

  constructor(schemaName: ContractSchemaName, errors: ErrorObject[] | null | undefined) {
    const detail = (errors ?? [])
      .map((err) => `${err.instancePath || "/"} ${err.message ?? "inválido"}`)
      .join("; ");
    super(`Fallo de validación de contrato '${schemaName}': ${detail || "error de esquema"}`);
    this.name = "ContractValidationError";
    this.schemaName = schemaName;
    this.errors = errors ? [...errors] : [];
  }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function computeProposalHash(
  propuesta: Pick<
    Propuesta,
    "billetera_id" | "tipo" | "monto" | "categoria" | "recurrente" | "comercio" | "contraparte"
  >
): string {
  const subset: Record<string, unknown> = {};
  const orderedKeys = [
    "billetera_id",
    "tipo",
    "monto",
    "categoria",
    "recurrente",
    "comercio",
    "contraparte",
  ] as const;

  for (const key of orderedKeys) {
    if (propuesta[key] !== undefined) {
      subset[key] = propuesta[key];
    }
  }
  return sha256Hex(canonicalJson(subset));
}

export class ContractRegistry {
  private readonly validators = new Map<ContractSchemaName, ValidateFunction>();
  private readonly schemaIds = new Map<ContractSchemaName, string>();
  private readonly entryValidators = new Map<PomboEntryTask, ValidateFunction>();

  constructor(repoRoot: string = resolveRepoRootFromModuleDir(import.meta.dirname)) {
    const contractsDir = path.resolve(repoRoot, "contracts", "v1");
    const promptSchemasDir = path.resolve(repoRoot, "prompts", "pombo", "v1", "esquemas");
    const pomboPromptSchemaPath = path.resolve(promptSchemasDir, "pombo-output.schema.json");

    const ajv = new Ajv2020({
      strict: true,
      strictRequired: false,
      allErrors: true,
    });
    addFormats(ajv);

    const files = readdirSync(contractsDir).filter((file) => file.endsWith(".schema.json"));
    for (const file of files) {
      const schemaName = file.replace(".schema.json", "") as ContractSchemaName;
      const parsed = JSON.parse(readFileSync(path.join(contractsDir, file), "utf8")) as {
        $id?: string;
      };
      if (!parsed.$id) {
        throw new Error(`El esquema ${file} no declara $id.`);
      }
      ajv.addSchema(parsed);
      this.schemaIds.set(schemaName, parsed.$id);
    }

    for (const requiredName of REQUIRED_V1_SCHEMAS) {
      const schemaId = this.schemaIds.get(requiredName);
      if (!schemaId) {
        throw new Error(`Falta el esquema obligatorio contracts/v1/${requiredName}.schema.json.`);
      }
      const validator = ajv.getSchema(schemaId);
      if (!validator) {
        throw new Error(`No fue posible compilar el esquema ${requiredName} (${schemaId}).`);
      }
      this.validators.set(requiredName, validator);
    }

    const canonicalPombo = JSON.parse(
      readFileSync(path.join(contractsDir, "pombo-output.schema.json"), "utf8")
    );
    const promptPombo = JSON.parse(readFileSync(pomboPromptSchemaPath, "utf8"));
    if (canonicalJson(canonicalPombo) !== canonicalJson(promptPombo)) {
      throw new Error(
        "Desincronización detectada entre contracts/v1/pombo-output.schema.json y prompts/pombo/v1/esquemas/pombo-output.schema.json."
      );
    }

    // Esquemas de entrada de Pombo. Referencian comun.schema.json por su $id, que
    // Ajv ya tiene cargado arriba, de modo que compilan con esos $ref resueltos.
    for (const [task, file] of Object.entries(ENTRY_SCHEMA_FILES) as Array<[PomboEntryTask, string]>) {
      const parsed = JSON.parse(readFileSync(path.join(promptSchemasDir, file), "utf8")) as {
        $id?: string;
      };
      if (!parsed.$id) {
        throw new Error(`El esquema de entrada ${file} no declara $id.`);
      }
      ajv.addSchema(parsed);
      const validator = ajv.getSchema(parsed.$id);
      if (!validator) {
        throw new Error(`No fue posible compilar el esquema de entrada ${file} (${parsed.$id}).`);
      }
      this.entryValidators.set(task, validator);
    }
  }

  public getLoadedSchemaNames(): ContractSchemaName[] {
    return [...this.validators.keys()];
  }

  public validate(
    schemaName: ContractSchemaName,
    payload: unknown
  ): { valid: boolean; errors: ErrorObject[] } {
    const validator = this.validators.get(schemaName);
    if (!validator) {
      throw new Error(`Esquema no registrado: ${schemaName}`);
    }
    const valid = Boolean(validator(payload));
    return {
      valid,
      errors: validator.errors ? [...validator.errors] : [],
    };
  }

  public assertValid<T = unknown>(schemaName: ContractSchemaName, payload: T): T {
    const result = this.validate(schemaName, payload);
    if (!result.valid) {
      throw new ContractValidationError(schemaName, result.errors);
    }
    return payload;
  }

  /** Valida la entrada proyectada de una tarea de Pombo contra su esquema de entrada. */
  public validateEntry(
    task: PomboEntryTask,
    payload: unknown
  ): { valid: boolean; errors: ErrorObject[] } {
    const validator = this.entryValidators.get(task);
    if (!validator) {
      throw new Error(`Esquema de entrada no registrado: ${task}`);
    }
    const valid = Boolean(validator(payload));
    return {
      valid,
      errors: validator.errors ? [...validator.errors] : [],
    };
  }
}
