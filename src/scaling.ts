import { isDeepStrictEqual } from "node:util";
import type { Sample } from "./behaviour.js";
import { EditError } from "./edit-error.js";
import type { FunctionIr } from "./ir.js";
import type { measureInvocation } from "./invocations.js";

type Row = Awaited<ReturnType<typeof measureInvocation>>["row"];

// A controlled workload, not a fitted complexity class. Refuse to compare
// arbitrary neighbouring samples whose sizes, contents or other inputs vary.
export function linearSeries(fn: FunctionIr, samples: Sample[], by?: string) {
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
      if (!args.every((arg, j) => isDeepStrictEqual(arg, j === axis ? doubled : prev.args[j]))) {
        throw new EditError(`Sample ${label} must repeat ${param.name} twice and hold other arguments fixed`);
      }
    }
    const size = typeof value === "string" ? Array.from(value).length : (value as unknown[]).length;
    if (!size) throw new EditError(`Empty scaling input in sample ${label}`);
    return size;
  });
  return (rows: Row[]) => {
    if (rows.length !== samples.length) throw new EditError("Incomplete scaling evidence");
    const points = rows.map((row, i) => {
      const prev = rows[i - 1];
      const execution = row.fuel.phases.execution;
      const ceiling = prev?.outcome === "success" ? prev.fuel.phases.execution * 2 : undefined;
      return { label: row.label, size: sizes[i]!, outcome: row.outcome, execution, ...(ceiling !== undefined && { ceiling }),
        vectorCopies: row.fuel.vectorCopies, ...("failureCode" in row && { failureCode: row.failureCode }),
        ok: row.outcome === "success" && (!prev || (ceiling !== undefined && execution <= ceiling)) };
    });
    return { ok: points.every(p => p.ok), expectation: "linear", by: param.name,
      unit: param.type.kind === "String" ? "scalars" : "elements", metric: "execution fuel", points };
  };
}

export type ScalingReport = ReturnType<ReturnType<typeof linearSeries>>;
