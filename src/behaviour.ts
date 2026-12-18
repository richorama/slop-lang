import { parseData, reviewJson } from "./data.js";
import { EditError } from "./edit-error.js";
import { DEFAULT_PROFILE } from "./profile.js";
import { InvocationTrace, runtimeFailure, type Executable } from "./outcomes.js";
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

// Keep values available to the behaviour observer but out of profiling reports.
export async function measureInvocation(mod: Executable, fn: FunctionIr, sample: Sample, maxFuel: number) {
  const invoke = mod.__slopProfile?.[fn.name];
  if (!invoke) throw new EditError(`Missing profiling entry for ${fn.name}`);
  const trace = new InvocationTrace(maxFuel);
  const { label, args } = sample;
  try {
    const value = await invoke(trace, args);
    const rejection = fn.returnType.kind === "Result" && (value as { tag: string }).tag === "Err";
    const outcome = rejection ? "rejection" as const : "success" as const;
    return { ok: true, value, trace, row: { label, outcome, fuel: trace.report() } } as const;
  } catch (error) {
    const row = { label, ...runtimeFailure(error), failedPhase: trace.phase, fuel: trace.report() };
    return { ok: false, error, trace, row } as const;
  }
}

export type InvocationRow = Awaited<ReturnType<typeof measureInvocation>>["row"];

type RecordMeasurement = (row: InvocationRow, trace: InvocationTrace) => void;

function observer(mod: Executable, fn: FunctionIr, record?: RecordMeasurement) {
  const uncovered = new Set(fn.decision?.rejects.map(rule => rule.error));
  let successes = 0;
  // Collect costs from the same invocation used for the value comparison.
  const invoke = async (sample: Sample) => {
    if (!record) return mod.slop[fn.name]!(...sample.args);
    const result = await measureInvocation(mod, fn, sample, DEFAULT_PROFILE.maxFuel);
    record(result.row, result.trace);
    if (!result.ok) throw result.error;
    return result.value;
  };
  const run = async (sample: Sample) => {
    try {
      const value = await invoke(sample);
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
  record?: RecordMeasurement,
) {
  const left = observer(before, oldFn);
  const right = observer(after, newFn, record);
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
