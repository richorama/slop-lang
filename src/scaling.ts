import type { InvocationRow, Sample } from "./behaviour.js";
import { EditError } from "./edit-error.js";
import type { InvocationTrace } from "./outcomes.js";
import type { FunctionIr } from "./ir.js";

// A controlled workload, not a fitted complexity class. Refuse to compare
// arbitrary neighbouring samples whose sizes, contents or other inputs vary.
export function linearSeries(fn: FunctionIr, samples: Sample[], equal: (a: unknown, b: unknown) => boolean, by?: string) {
  const candidates = fn.params.filter(p => (by === undefined || p.name === by) &&
    (p.type.kind === "Vec" || p.type.kind === "String"));
  if (candidates.length !== 1) throw new EditError("Scaling needs one Vec or String parameter; select it by name");
  const param = candidates[0]!;
  const axis = fn.params.indexOf(param);
  if (samples.length < 3) throw new EditError("Linear scaling requires at least three samples in doubling order");
  const sizes = samples.map(({ args, label }, i) => {
    const value = args[axis];
    const prev = samples[i - 1];
    if (args.length !== fn.params.length || !(param.type.kind === "String" ? typeof value === "string" : Array.isArray(value))) {
      throw new EditError(`Expected ${param.name} and the original argument list in sample ${label}`);
    }
    if (prev) {
      const original = prev.args[axis];
      const doubled = typeof original === "string" ? original + original : (original as unknown[]).concat(original);
      if (!args.every((arg, j) => equal(arg, j === axis ? doubled : prev.args[j]))) {
        throw new EditError(`Sample ${label} must repeat ${param.name} twice and hold other arguments fixed`);
      }
    }
    const size = typeof value === "string" ? Array.from(value).length : (value as unknown[]).length;
    if (!size) throw new EditError(`Empty scaling input in sample ${label}`);
    return size;
  });

  // Keep only the preceding trace, never every location for the whole series.
  let previous: InvocationTrace | undefined;
  function point(row: InvocationRow, trace: InvocationTrace, i: number) {
    const execution = row.fuel.phases.execution;
    const ceiling = previous && previous.phases.execution * 2;
    const ok = row.outcome === "success" && (i === 0 || (ceiling !== undefined && execution <= ceiling));
    const growth = previous && row.outcome === "success" && !ok ? trace.largestGrowth(previous) : undefined;
    return { label: row.label, size: sizes[i]!, outcome: row.outcome, execution, ...(ceiling !== undefined && { ceiling }),
      vectorCopies: row.fuel.vectorCopies, ...("failureCode" in row && { failureCode: row.failureCode }),
      ...(growth && { growth }), ok };
  }
  const points: ReturnType<typeof point>[] = [];
  function record(row: InvocationRow, trace: InvocationTrace) {
    const i = points.length;
    if (samples[i]?.label !== row.label) throw new EditError("Out-of-order scaling evidence");
    points.push(point(row, trace, i));
    previous = row.outcome === "success" ? trace : undefined;
  }
  function report() {
    if (points.length !== samples.length) throw new EditError("Incomplete scaling evidence");
    return { ok: points.every(p => p.ok), expectation: "linear", by: param.name,
      unit: param.type.kind === "String" ? "scalars" : "elements", metric: "execution fuel", points };
  }
  return { record, report };
}

export type ScalingReport = ReturnType<ReturnType<typeof linearSeries>["report"]>;
