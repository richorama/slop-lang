import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { compileChangeSource } from "./change-core.js";
import type { ModuleCst } from "./cst.js";
import { loadExecutable } from "./execute.js";
import type { FunctionIr, ModuleIr } from "./ir.js";

export async function compileChange(file: string, cst: ModuleCst, fn: FunctionIr, samePolicy: boolean,
  modules?: Map<string, ModuleIr>) {
  const raw = await fs.readFile(file);
  const change = await compileChangeSource(file, raw, cst, fn, samePolicy,
    { load: loadExecutable, equal: isDeepStrictEqual }, modules);
  const digest = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
  return {
    hints: change.hints, observe: change.observe,
    report: (counts: Parameters<typeof change.report>[0]) => ({ digest, ...change.report(counts) }),
  };
}
