import { EditError } from "./edit-error.js";
import { executeExamples, type Executable } from "./outcomes.js";
import { DEFAULT_PROFILE } from "./profile.js";
import { referenceGraph, traceImpact } from "./references.js";
import type { CheckedModule } from "./package.js";

type Metric = "fuel" | "vectorCopies";
export type Limits = Partial<Record<Metric, number>>;

// Moving a label to a different module can change what its names refer to.
const key = (module: string, label: string) => JSON.stringify([module, label]);

export function measureExamples(modules: CheckedModule[], results: ReturnType<typeof executeExamples>, side: string) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const bodies = new Map<string, string>();
  for (const { cst, ir, lineIndex } of modules) {
    if (!ir.examples.length) continue;
    const bytes = encoder.encode(lineIndex.text);
    for (const decl of cst.declarations) {
      if (decl.kind !== "ExampleDecl") continue;
      const { startByte, endByte } = decl.expr.span;
      bodies.set(key(ir.moduleName, decl.label), decoder.decode(bytes.subarray(startByte, endByte)));
    }
  }
  return new Map(results.map(r => {
    const module = r.module ?? modules[0]!.ir.moduleName;
    const id = key(module, r.label);
    if (!r.fuel) throw new EditError(`Missing ${side} cost measurement for ${id}`);
    const result = { outcome: r.outcome, failureCode: r.failureCode, fuel: r.fuel };
    const body = bodies.get(id);
    if (body === undefined) throw new EditError(`Missing ${side} example source for ${id}`);
    return [id, { module, label: r.label, body, result }];
  }));
}

function change(before: number, after: number) {
  const delta = after - before;
  return { delta, percent: before === 0 ? null : 100 * delta / before };
}

type Measurements = ReturnType<typeof measureExamples>;

export function compareMeasured(before: Measurements, after: Measurements, limits: Limits) {
  const ids = new Set([...before.keys(), ...after.keys()]);
  const results = [...ids].map(id => {
    const old = before.get(id), next = after.get(id);
    const { module, label } = (old ?? next)!;
    const row = { module, label, before: old?.result, after: next?.result };
    const failed = [old, next].some(e => e && e.result.outcome !== "pass");
    if (!old) return { ...row, status: "added" as const, ok: !failed };
    if (!next) return { ...row, status: "removed" as const, ok: false };
    if (old.body !== next.body) return { ...row, status: "changed" as const, ok: false };
    if (failed) return { ...row, status: "failed" as const, ok: false };

    const left = old.result.fuel, right = next.result.fuel;
    const fuel = change(left.used, right.used);
    const vectorCopies = change(left.vectorCopies, right.vectorCopies);
    // Compare counts without rounding. From zero, a relative limit permits zero only.
    const exceeded: Metric[] = [];
    if (limits.fuel !== undefined && fuel.delta * 100 > left.used * limits.fuel) exceeded.push("fuel");
    if (limits.vectorCopies !== undefined && vectorCopies.delta * 100 > left.vectorCopies * limits.vectorCopies) exceeded.push("vectorCopies");
    return { ...row, status: "compared" as const, fuel, vectorCopies, exceeded, ok: !exceeded.length };
  });
  const compared = results.filter(r => r.status === "compared").length;
  return { ok: compared > 0 && results.every(r => r.ok), limits, compared, results };
}

export function compactRows(results: ReturnType<typeof compareMeasured>["results"]) {
  function compact(run: typeof results[number]["before"]) {
    if (!run) return undefined;
    const { outcome, failureCode, fuel } = run;
    return { outcome, failureCode, fuel: fuel.used, vectorCopies: fuel.vectorCopies };
  }
  return results.map(({ before, after, ...row }) => ({ ...row, before: compact(before), after: compact(after) }));
}

interface Revision {
  mod: Executable;
  modules: CheckedModule[];
  impact?: ReturnType<typeof traceImpact>;
}

// Use the already-checked snapshots, including the unpublished edit. Run each
// assertion once; only examples in the target's caller graph supply cost evidence.
export function reviewExamples(base: Revision, next: Revision, target: string, limits?: Limits) {
  const trace = limits && DEFAULT_PROFILE.maxFuel;
  const before = executeExamples(base.mod, trace);
  const after = executeExamples(next.mod, trace);
  if (!limits) return { examples: { before, after } };

  function affected({ modules, impact }: Revision, results: typeof before, side: string) {
    const graph = impact ?? traceImpact(referenceGraph(modules), target);
    const ids = new Set(graph.affectedExamples.map(e => key(e.module, e.label)));
    return measureExamples(modules, results.filter(r => ids.has(key(r.module ?? modules[0]!.ir.moduleName, r.label))), side);
  }
  const report = compareMeasured(affected(base, before, "before"), affected(next, after, "after"), limits);
  // Keep path-dependent hotspot locations out of approval hashes.
  const outcomes = (rows: typeof before) => rows.map(({ fuel, ...result }) => result);
  return {
    examples: { before: outcomes(before), after: outcomes(after) },
    costs: { ...report, results: compactRows(report.results) },
  };
}
