import { checkProject } from "./build.js";
import { EditError } from "./edit-error.js";
import type { CheckedModule } from "./package.js";

// References include named function values (even when passed into a closure).
// Imports are unaliased and local declarations cannot shadow them.
export function referenceGraph(modules: CheckedModule[]) {
  const dependencies = new Map<string, string[]>();
  const callers = new Map<string, Set<string>>();
  const exported = new Set<string>();
  const examples = [];
  for (const { ir } of modules) {
    const imports = new Map(ir.imports.filter(i => i.kind === "Function").map(i => [i.name, i.moduleName]));
    const resolve = (name: string) => `${imports.get(name) ?? ir.moduleName}.${name}`;
    for (const fn of ir.functions) {
      const caller = `${ir.moduleName}.${fn.name}`;
      if (fn.exported) exported.add(caller);
      const refs = fn.references.map(resolve).sort();
      dependencies.set(caller, refs);
      for (const ref of refs) {
        if (!callers.has(ref)) callers.set(ref, new Set());
        callers.get(ref)!.add(caller);
      }
    }
    for (const example of ir.examples) {
      examples.push({ module: ir.moduleName, label: example.label, refs: example.references.map(resolve) });
    }
  }
  return { dependencies, callers, exported, examples };
}

export function traceImpact(graph: ReturnType<typeof referenceGraph>, target: string) {
  const { dependencies, callers, exported, examples } = graph;
  // Set iteration visits newly added elements once, including in recursive groups.
  const affected = new Set([target]);
  for (const name of affected) {
    for (const caller of callers.get(name) ?? []) affected.add(caller);
  }
  return {
    target, references: dependencies.get(target) ?? [], directCallers: [...(callers.get(target) ?? [])].sort(),
    affectedFunctions: [...affected].sort(),
    affectedExports: [...affected].filter(name => exported.has(name)).sort(),
    affectedExamples: examples.filter(ex => ex.refs.some(name => affected.has(name)))
      .map(({ module, label }) => ({ module, label })),
  };
}

export async function packageTarget(dir: string, target: string) {
  const split = target.lastIndexOf(".");
  if (split < 1 || split === target.length - 1) throw new EditError("Expected module.function");
  const { ok, isPackage, modules, revision, diagnostics } = await checkProject(dir);
  if (!isPackage) throw new EditError("Expected a package directory for a qualified target");
  if (!ok || !revision) throw new EditError("Package check failed", diagnostics);
  const source = modules.find(m => m.ir.moduleName === target.slice(0, split));
  const fn = source?.ir.functions.find(f => f.name === target.slice(split + 1));
  if (!source || !fn) throw new EditError(`Unknown package function: ${target}`);
  return { ...source, fn, modules, revision, diagnostics, impact: traceImpact(referenceGraph(modules), target) };
}

export async function impact(dir: string, target: string) {
  const checked = await packageTarget(dir, target);
  return { ok: true, revision: checked.revision, diagnostics: checked.diagnostics, ...checked.impact };
}
