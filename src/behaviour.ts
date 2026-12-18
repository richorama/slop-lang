import { parseData, reviewJson } from "./data.js";
import { runtimeFailure, type Executable } from "./outcomes.js";
import type { FunctionIr } from "./ir.js";

export { parseData, reviewJson };

export interface Sample {
  label: string;
  args: unknown[];
}

export function parseSamples(text: string): Sample[] {
  const rows = parseData(text);
  if (!Array.isArray(rows) || !rows.length) throw new Error("Expected a nonempty JSON array of samples");
  const seen = new Set<string>();
  for (const row of rows) {
    if (typeof row?.label !== "string" || !row.label || seen.has(row.label) || !Array.isArray(row.args)) {
      throw new Error("Each sample requires a unique label and an args array");
    }
    seen.add(row.label);
  }
  return rows;
}

function observer(mod: Executable, fn: FunctionIr, invoke?: (sample: Sample) => Promise<unknown>) {
  const uncovered = new Set(fn.decision?.rejects.map(rule => rule.error));
  let successes = 0;
  const run = async (sample: Sample) => {
    try {
      const value = invoke ? await invoke(sample) : await mod.slop[fn.name]!(...sample.args);
      if (fn.returnType.kind === "Result" && (value as { tag: string }).tag === "Err") {
        if (fn.decision && fn.returnType.err.kind === "Enum") {
          const error = (value as { error: { tag: string } }).error;
          uncovered.delete(`${fn.returnType.err.name}.${error.tag}`);
        }
        return { kind: "rejection", value } as const;
      }
      successes++;
      return { kind: "success", value } as const;
    } catch (error) {
      return { kind: "failure", ...runtimeFailure(error) } as const;
    }
  };
  return { run, coverage: () => ({ successes, unobservedRejections: [...uncovered] }) };
}

export async function compareBehaviour(
  before: Executable, oldFn: FunctionIr, after: Executable, newFn: FunctionIr, samples: Sample[],
  equal: (a: unknown, b: unknown) => boolean,
  observeSuccess?: (sample: Sample, before: unknown, after: unknown) => Promise<void>,
  invokeAfter?: (sample: Sample) => Promise<unknown>,
) {
  const left = observer(before, oldFn);
  const right = observer(after, newFn, invokeAfter);
  const counts = { unchanged: 0, changedSuccess: 0, changedRejection: 0, nowAccepted: 0, nowRejected: 0, failure: 0 };
  const witnesses = [];
  for (const sample of samples) {
    const a = await left.run(sample);
    const b = await right.run(sample);
    const change = a.kind === "failure" || b.kind === "failure" ? "failure"
      : a.kind !== b.kind ? b.kind === "success" ? "nowAccepted" : "nowRejected"
      : equal(a.value, b.value) ? "unchanged"
      : b.kind === "success" ? "changedSuccess" : "changedRejection";
    counts[change]++;
    if (observeSuccess && a.kind === "success" && b.kind === "success") await observeSuccess(sample, a.value, b.value);
    if (change !== "unchanged") witnesses.push({ ...sample, change, before: a, after: b });
  }
  return {
    sampled: samples.length, counts, witnesses,
    coverage: { before: left.coverage(), after: right.coverage() },
  };
}
