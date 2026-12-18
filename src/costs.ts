import { checkProject, COMPILER_VERSION, runCheckedExamples } from "./build.js";
import { EditError } from "./edit-error.js";
import { DEFAULT_PROFILE, type BuildProfile } from "./profile.js";
import { compactRows, compareMeasured, measureExamples, type Limits } from "./cost-core.js";

async function measure(path: string, side: string, profile: BuildProfile) {
  const checked = await checkProject(path, profile);
  if (!checked.ok) throw new EditError(`Cannot check ${side} revision`, checked.diagnostics);
  const run = await runCheckedExamples(checked, profile, true);
  return { revision: run.revision, examples: measureExamples(checked.modules, run.results, side) };
}

export async function compareCosts(before: string, after: string, limits: Limits = {}, profile = DEFAULT_PROFILE) {
  for (const limit of Object.values(limits)) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new EditError("Cost limits must be non-negative whole percentages");
    }
  }
  const a = await measure(before, "before", profile);
  const b = await measure(after, "after", profile);
  return {
    ...compareMeasured(a.examples, b.examples, limits), compilerVersion: COMPILER_VERSION, profile,
    beforeRevision: a.revision, afterRevision: b.revision,
  };
}

// Keep the decision and the underlying counts, omit repeated traces and unchanged rows.
export function summarizeCosts(report: Awaited<ReturnType<typeof compareCosts>>) {
  const results = report.results.filter(r => r.status !== "compared" || r.fuel.delta || r.vectorCopies.delta);
  return { ...report, unchanged: report.results.length - results.length, results: compactRows(results) };
}
