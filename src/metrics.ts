import { checkProject } from "./build.js";
import { EditError } from "./edit-error.js";
import { referenceGraph } from "./impact.js";
import type { ExprIr } from "./ir.js";
import type { CheckedModule } from "./package.js";

interface Score {
  name: string;
  file: string;
  line: number;
  closure: boolean;
  decisions: number;
  shortCircuits: number;
  traversals: number;
}

// Count checked bodies only. Ordered rejects are already lowered into Cond cases.
function measure(name: string, line: number, expr: ExprIr, scores: Score[], closure = false) {
  const score = { name, file: expr.span.file, line, closure, decisions: 0, shortCircuits: 0, traversals: 0 };
  scores.push(score);
  function visit(e: ExprIr): void {
    switch (e.kind) {
      case "Fn": return measure(name, e.span.startLine, e.body, scores, true);
      case "If":
        score.decisions++;
        visit(e.condition); visit(e.thenBranch); visit(e.elseBranch); break;
      case "Cond":
        score.decisions += e.cases.length;
        for (const c of e.cases) { visit(c.predicate); visit(c.value); }
        visit(e.elseBranch); break;
      case "Match":
        score.decisions += e.arms.length - 1;
        visit(e.subject); e.arms.forEach(a => visit(a.body)); break;
      case "PrimCall":
        if (e.op === "and" || e.op === "or") score.shortCircuits += e.args.length - 1;
        if (["map", "fold", "vec-scan", "filter", "filter-map"].includes(e.op)) score.traversals++;
        e.args.forEach(visit); break;
      case "UserCall": e.args.forEach(visit); break;
      case "IndirectCall": visit(e.callee); e.args.forEach(visit); break;
      case "Let": visit(e.init); visit(e.body); break;
      case "Construct": if (e.payload) visit(e.payload); break;
      case "RecordInit": e.fields.forEach(f => visit(f.value)); break;
      case "With": visit(e.target); e.updates.forEach(f => visit(f.value)); break;
      case "Field": visit(e.target); break;
      case "Vector": e.elements.forEach(visit); break;
      case "IntLit": case "BoolLit": case "StringLit": case "UnitLit":
      case "VarRef": case "FnRef": case "ResultRef": break;
      default: e satisfies never;
    }
  }
  visit(expr);
}

function size() { return { lines: 0, bytes: 0 }; }
function sourceMetrics(modules: CheckedModule[], exclude: Set<string>) {
  const production = size(), examples = size(), excluded = size(), ids = size(), bodyMarkers = size();
  for (const { cst, ir, lineIndex } of modules) {
    const groups = new Map<number, ReturnType<typeof size>>();
    const idLines = new Set<number>();
    for (const d of cst.declarations) {
      const group = d.kind === "ExampleDecl" ? examples : d.kind === "DefnDecl" && exclude.has(`${ir.moduleName}.${d.name}`) ? excluded : production;
      if (d.kind !== "ExampleDecl" && d.idClause) idLines.add(d.idClause.span.startLine);
      for (let i = d.span.startLine; i <= d.span.endLine; i++) groups.set(i, group);
    }
    for (const [i, text] of lineIndex.text.split(/\r\n|\r|\n/).entries()) {
      if (!text.trim() || text.trimStart().startsWith(";")) continue;
      const group = groups.get(i + 1) ?? production;
      const add = (s: ReturnType<typeof size>) => { s.lines++; s.bytes += Buffer.byteLength(text) + 1; };
      add(group);
      if (group !== production) continue;
      if (idLines.has(i + 1)) add(ids);
      if (text.trim() === "body") add(bodyMarkers);
    }
  }
  return { production, examples, excluded, ids, bodyMarkers };
}

export async function metrics(input: string, options: { modules?: string[]; exclude?: string[] } = {}) {
  const project = await checkProject(input);
  if (!project.ok) throw new EditError("Project check failed", project.diagnostics);
  const selected = new Set(options.modules ?? project.modules.map(m => m.ir.moduleName));
  const modules = project.modules.filter(m => selected.has(m.ir.moduleName));
  for (const name of selected) if (!modules.some(m => m.ir.moduleName === name)) throw new EditError(`Unknown module: ${name}`);
  const graph = referenceGraph(project.modules);
  const exclude = new Set(options.exclude);
  for (const name of exclude) {
    if (!graph.dependencies.has(name) || !selected.has(name.slice(0, name.lastIndexOf(".")))) throw new EditError(`Unknown function in selection: ${name}`);
  }
  const scores: Score[] = [];
  const functions = [];
  let requires = 0, ensures = 0, rejects = 0, examples = 0;
  for (const { ir } of modules) {
    examples += ir.examples.length;
    for (const fn of ir.functions) {
      const name = `${ir.moduleName}.${fn.name}`;
      if (exclude.has(name)) continue;
      requires += fn.requires.length;
      ensures += fn.ensures.length;
      rejects += fn.decision?.rejects.length ?? 0;
      measure(name, fn.span.startLine, fn.body, scores);
      functions.push({ name, callers: graph.callers.get(name)?.size ?? 0, references: graph.dependencies.get(name)!.length });
    }
  }
  const ordered = scores.sort((a, b) => b.decisions - a.decisions);
  const sum = (key: "decisions" | "shortCircuits" | "traversals") => scores.reduce((n, s) => n + s[key], 0);
  const decisions = sum("decisions"), total = decisions + scores.length;
  const percentile = (p: number) => ordered.length ? 1 + ordered[ordered.length - Math.ceil(p * ordered.length)]!.decisions : null;
  return {
    ok: true, revision: project.revision, diagnostics: project.diagnostics,
    modules: modules.map(m => m.ir.moduleName), excluded: [...exclude].sort(),
    source: sourceMetrics(modules, exclude), obligations: { requires, ensures, rejects, examples },
    complexity: { functions: scores.length, closures: scores.length - functions.length, decisions,
      withShortCircuits: decisions + sum("shortCircuits"), withTraversals: decisions + sum("traversals"),
      total, mean: scores.length ? total / scores.length : null, median: percentile(.5), p95: percentile(.95), max: percentile(1),
      tenOrMoreDecisions: scores.filter(s => s.decisions >= 10).length },
    scores, functions,
  };
}
