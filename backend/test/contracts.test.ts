import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ContractRegistry,
  ContractValidationError,
  computeProposalHash,
  type ContractSchemaName,
} from "../src/contracts/registry.ts";
import type { Propuesta } from "../src/contracts/types.ts";

const REPO_ROOT =
  path.basename(path.resolve(import.meta.dirname, "..")) === "dist"
    ? path.resolve(import.meta.dirname, "..", "..", "..")
    : path.resolve(import.meta.dirname, "..", "..");

function mapExampleToSchema(fileName: string): ContractSchemaName {
  if (fileName.startsWith("propuesta-")) return "propuesta";
  if (fileName.startsWith("decision-")) return "decision";
  if (fileName.startsWith("aprobacion-")) return "aprobacion";
  if (fileName.startsWith("saldo-")) return "saldo";
  if (fileName.startsWith("auditoria-")) return "auditoria";
  if (fileName.startsWith("ejecucion-")) return "ejecucion";
  if (fileName.startsWith("politica-")) return "politica";
  if (fileName.startsWith("pombo-")) return "pombo-output";
  throw new Error(`Archivo de ejemplo sin mapeo de esquema: ${fileName}`);
}

test("ContractRegistry compila los 9 esquemas de contracts/v1/ y valida los 29 ejemplos canónicos", () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const loaded = registry.getLoadedSchemaNames();
  assert.equal(loaded.length, 9);

  const examplesDir = path.join(REPO_ROOT, "contracts", "v1", "examples");
  const files = readdirSync(examplesDir).filter((file) => file.endsWith(".json")).sort();
  assert.equal(files.length, 29);

  for (const file of files) {
    const schemaName = mapExampleToSchema(file);
    const parsed = JSON.parse(readFileSync(path.join(examplesDir, file), "utf8"));
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      assert.doesNotThrow(() => registry.assertValid(schemaName, item), `Falló ${file}`);
    }
  }
});

test("ContractRegistry rechaza payloads inválidos con ContractValidationError y calcula hash_propuesta exacto", () => {
  const registry = new ContractRegistry(REPO_ROOT);
  const samplePath = path.join(
    REPO_ROOT,
    "contracts",
    "v1",
    "examples",
    "propuesta-compra-con-aprobacion.json"
  );
  const propuesta = JSON.parse(readFileSync(samplePath, "utf8")) as Propuesta;

  assert.equal(
    computeProposalHash(propuesta),
    "ab1065a40d0d75800ffa167ccf606d23348b56bded869413d05ffb726139b92d"
  );

  assert.throws(
    () =>
      registry.assertValid("propuesta", {
        ...propuesta,
        campo_no_permitido: true,
      }),
    (err: unknown) => err instanceof ContractValidationError && err.schemaName === "propuesta"
  );
});
