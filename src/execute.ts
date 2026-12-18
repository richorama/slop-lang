import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { generateModule } from "./codegen.js";
import type { LineIndex } from "./diagnostics.js";
import type { CheckedModule } from "./package.js";
import type { ModuleIr } from "./ir.js";
import { DEFAULT_PROFILE } from "./profile.js";
import { generateRuntimeMjs } from "./runtime-template.js";
import { executeExamples, type Executable } from "./outcomes.js";
export { executeExamples, runtimeFailure, type Executable } from "./outcomes.js";

// Use the actual JS facade, validation and budgets. Never publish test exports.
export async function loadExecutable(ir: ModuleIr, index: LineIndex, profile = DEFAULT_PROFILE, profileCalls = false): Promise<Executable> {
  const generated = generateModule(ir, index, profile, ir.file, { includeExamples: true, profileCalls });
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-lang-"));
  try {
    const entry = path.join(dir, "entry.mjs");
    await fs.writeFile(path.join(dir, "slop-runtime.mjs"), generateRuntimeMjs());
    await fs.writeFile(entry, generated.mjs);
    return await import(pathToFileURL(entry).href);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// Write the whole import graph before importing any example-bearing module.
export async function loadPackageExecutable(modules: readonly CheckedModule[], target?: string,
  profile = DEFAULT_PROFILE, profileCalls = false): Promise<Executable> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-package-"));
  try {
    await fs.writeFile(path.join(dir, "slop-runtime.mjs"), generateRuntimeMjs());
    const examples: Executable["__slopExamples"] = [];
    for (const { ir, lineIndex } of modules) {
      const generated = generateModule(ir, lineIndex, profile, ir.file, { includeExamples: true, splitInternal: true, profileCalls: profileCalls && ir.moduleName === target });
      await fs.writeFile(path.join(dir, `${ir.moduleName}.internal.mjs`), generated.internalMjs!);
      if (ir.moduleName === target) await fs.writeFile(path.join(dir, `${target}.mjs`), generated.mjs);
    }
    for (const { ir } of modules) {
      if (!ir.examples.length) continue;
      const entry = path.join(dir, `${ir.moduleName}.internal.mjs`);
      const mod = await import(pathToFileURL(entry).href);
      for (const example of mod.__slopExamples) examples.push({ module: ir.moduleName, ...example });
    }
    const facade = target ? await import(pathToFileURL(path.join(dir, `${target}.mjs`)).href) : undefined;
    return { slop: facade?.slop ?? {}, __slopExamples: examples, __slopProfile: facade?.__slopProfile };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function executePackageExamples(modules: readonly CheckedModule[], profile = DEFAULT_PROFILE, traceLimit?: number) {
  return executeExamples(await loadPackageExecutable(modules, undefined, profile), traceLimit);
}
