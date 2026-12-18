import { checkProject } from "./build.js";
import { EditError } from "./edit-error.js";
import { referenceGraph, traceImpact } from "./references.js";
export { referenceGraph, traceImpact } from "./references.js";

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
