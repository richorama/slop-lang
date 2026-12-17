import { checkProject } from "./build.js";
import type { DeclCst, DefnDeclCst } from "./cst.js";
import { EditError } from "./edit-error.js";
import { referenceGraph, traceImpact } from "./impact.js";
import type { SlopType } from "./ir.js";

interface ContextOptions { depth?: number; maxBytes?: number; example?: string }
interface Snippet { name: string; file: string; line: number; source: string }
interface Dependency extends Snippet { depth: number; form: "definition" | "interface" }

// A function used as a value is a possible dependency, not a guaranteed call.
function reachableCount(root: string, dependencies: Map<string, string[]>) {
  const seen = new Set([root]);
  for (const name of seen) for (const ref of dependencies.get(name)!) seen.add(ref);
  return seen.size;
}

function collectTypes(type: SlopType, names: Set<string>) {
  switch (type.kind) {
    case "Record": case "Enum": names.add(`${type.moduleName}.${type.name}`); break;
    case "Vec": case "Option": collectTypes(type.element, names); break;
    case "Result": collectTypes(type.ok, names); collectTypes(type.err, names); break;
    case "Fn": type.params.forEach(p => collectTypes(p, names)); collectTypes(type.returnType, names); break;
  }
}

export async function context(input: string, name: string, options: ContextOptions = {}) {
  const { depth = 0, maxBytes = 16384, example } = options;
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 128) throw new EditError("Expected depth 0..128");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new EditError("Expected a positive byte budget");
  const project = await checkProject(input);
  if (!project.ok) throw new EditError("Project check failed", project.diagnostics);
  const target = project.isPackage || name.includes(".") ? name : `${project.modules[0]!.ir.moduleName}.${name}`;
  const source = project.modules.find(m => m.ir.moduleName === target.slice(0, target.lastIndexOf(".")));
  const fn = source?.ir.functions.find(f => `${f.moduleName}.${f.name}` === target);
  if (!fn) throw new EditError(`Unknown function: ${name}`);
  const declarations = new Map<string, Exclude<DeclCst, { kind: "ExampleDecl" }>>();
  const examples = new Map<string, Extract<DeclCst, { kind: "ExampleDecl" }>>();
  const files = new Map<string, Buffer>();
  for (const { cst, ir, lineIndex } of project.modules) {
    files.set(cst.file, Buffer.from(lineIndex.text));
    for (const d of cst.declarations) {
      if (d.kind === "ExampleDecl") examples.set(d.label, d);
      else declarations.set(`${ir.moduleName}.${d.name}`, d);
    }
  }
  function snippet(name: string, d: DeclCst, end = d.span.endByte): Snippet {
    const { file, startLine: line, startByte } = d.span;
    return { name, file, line, source: files.get(file)!.subarray(startByte, end).toString().trimEnd() };
  }
  const graph = referenceGraph(project.modules);
  const impact = traceImpact(graph, target);
  if (example !== undefined && !impact.affectedExamples.some(e => e.label === example)) {
    throw new EditError(`No affected example with label: ${example}`);
  }
  const types = new Set<string>();
  for (const p of fn.params) collectTypes(p.type, types);
  collectTypes(fn.returnType, types);
  const report = {
    ok: true, revision: project.revision, target: snippet(target, declarations.get(target)!),
    example: example === undefined ? undefined : snippet(example, examples.get(example)!),
    depth, reachableFunctions: reachableCount(target, graph.dependencies), affectedFunctions: impact.affectedFunctions.length,
    counts: { directDependencies: impact.references.length, callers: impact.directCallers.length,
      types: types.size, examples: impact.affectedExamples.length },
    truncated: false, callers: [] as string[], types: [] as Snippet[], dependencies: [] as Dependency[],
    examples: [] as { module: string; label: string; file: string; line: number }[],
  };
  // Compact JSON + LF, accounting for escaping, multibyte characters and separators.
  // Reserve the whole target and any requested example; never cut a declaration.
  const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
  let used = bytes(report) + 1;
  if (used > maxBytes) throw new EditError(`Target and required context need at least ${used} bytes; increase --max-bytes`);
  function reserve(cost: number) {
    if (cost + used > maxBytes) { report.truncated = true; return false; }
    used += cost;
    return true;
  }
  function add<T>(list: T[], item: T) {
    if (reserve(bytes(item) + Number(list.length > 0))) list.push(item);
  }
  for (const caller of impact.directCallers) add(report.callers, caller);
  for (const type of types) add(report.types, snippet(type, declarations.get(type)!));
  // Reserve the direct interfaces before spending space on unpinned examples
  // or deeper bodies. A bigger depth should not crowd out the immediate context.
  const seen = new Set([target]);
  function includeInterfaces(parent: string, distance: number) {
    for (const ref of graph.dependencies.get(parent)!) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const d = declarations.get(ref) as DefnDeclCst;
      add(report.dependencies, { ...snippet(ref, d, d.body.span.startByte), depth: distance, form: "interface" });
    }
  }
  includeInterfaces(target, 1);
  for (const { module, label } of impact.affectedExamples) {
    const { file, startLine: line } = examples.get(label)!.span;
    add(report.examples, { module, label, file, line });
  }
  // Expand one layer at a time. If a definition does not fit, keep its
  // interface and don't spend the remaining budget on its private subtree.
  let start = 0;
  for (let level = 1; level <= depth && start < report.dependencies.length; level++) {
    const end = report.dependencies.length;
    for (let i = start; i < end; i++) {
      const item = report.dependencies[i]!;
      const full: Dependency = { ...snippet(item.name, declarations.get(item.name)!), depth: level, form: "definition" };
      if (reserve(bytes(full) - bytes(item))) report.dependencies[i] = full;
    }
    for (const item of report.dependencies.slice(start, end)) {
      if (item.form === "definition") includeInterfaces(item.name, level + 1);
    }
    start = end;
  }
  return report;
}
