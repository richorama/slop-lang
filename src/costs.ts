import { checkProject, COMPILER_VERSION, runCheckedExamples } from "./build.js";
import { EditError } from "./edit-error.js";
import { DEFAULT_PROFILE, type BuildProfile } from "./profile.js";

type Metric = "fuel" | "vectorCopies";
type Limits = Partial<Record<Metric, number>>;

// Moving a label to a different module can change what its names refer to.
const key = (module: string, label: string) => JSON.stringify([module, label]);

async function measure(path: string, side: string, profile: BuildProfile) {
  const checked = await checkProject(path, profile);
  if (!checked.ok) throw new EditError(`Cannot check ${side} revision`, checked.diagnostics);
  const bodies = new Map<string, string>();
  for (const { cst, ir, lineIndex } of checked.modules) {
    const bytes = Buffer.from(lineIndex.text);
    for (const decl of cst.declarations) {
      if (decl.kind !== "ExampleDecl") continue;
      const { startByte, endByte } = decl.expr.span;
      bodies.set(key(ir.moduleName, decl.label), bytes.toString("utf8", startByte, endByte));
    }
  }
  const run = await runCheckedExamples(checked, profile, true);
  const examples = new Map(run.results.map(r => {
    const module = r.module ?? checked.moduleName!;
    const id = key(module, r.label);
    const result = { outcome: r.outcome, failureCode: r.failureCode, fuel: r.fuel! };
    const body = bodies.get(id);
    if (body === undefined) throw new EditError(`Missing ${side} example source for ${id}`);
    return [id, { module, label: r.label, body, result }];
  }));
  return { revision: run.revision, examples };
}

function change(before: number, after: number) {
  const delta = after - before;
  return { delta, percent: before === 0 ? null : 100 * delta / before };
}

export async function compareCosts(before: string, after: string, limits: Limits = {}, profile = DEFAULT_PROFILE) {
  for (const limit of Object.values(limits)) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new EditError("Cost limits must be non-negative whole percentages");
    }
  }
  const a = await measure(before, "before", profile);
  const b = await measure(after, "after", profile);
  const ids = new Set([...a.examples.keys(), ...b.examples.keys()]);
  const results = [...ids].map(id => {
    const old = a.examples.get(id), next = b.examples.get(id);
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
  return {
    ok: compared > 0 && results.every(r => r.ok), compilerVersion: COMPILER_VERSION, profile,
    beforeRevision: a.revision, afterRevision: b.revision, limits, compared, results,
  };
}

// Keep the decision and the underlying counts, omit repeated traces and unchanged rows.
export function summarizeCosts(report: Awaited<ReturnType<typeof compareCosts>>) {
  const results = report.results.filter(r => r.status !== "compared" || r.fuel.delta || r.vectorCopies.delta);
  function compact(run: typeof results[number]["before"]) {
    if (!run) return undefined;
    const { outcome, failureCode, fuel } = run;
    return { outcome, failureCode, fuel: fuel.used, vectorCopies: fuel.vectorCopies };
  }
  return {
    ...report, unchanged: report.results.length - results.length,
    results: results.map(({ before, after, ...row }) => ({ ...row, before: compact(before), after: compact(after) })),
  };
}
