import type { Sample } from "./behaviour.js";
import { checkFile } from "./build.js";
import type { LineIndex } from "./diagnostics.js";
import { EditError } from "./edit.js";
import { loadExecutable, runtimeFailure } from "./execute.js";
import { DEFAULT_LIMIT, generateSamples, type SampleStrategy } from "./generate-samples.js";
import { T_BOOL, type ExprIr, type FunctionIr, type ModuleIr } from "./ir.js";

// Evaluate predicates independently through the existing code generator, not a
// second interpreter. Synthetic functions only exist in the temporary module.
// Their fresh budgets never affect the real call or change short-circuiting.
async function instruments(ir: ModuleIr, fn: FunctionIr, index: LineIndex) {
  const functions = [...ir.functions];
  const exports = [...ir.exports];
  let id = functions.reduce((max, f) => Math.max(max, f.fnId), 0);
  function probe(body: ExprIr, requires: ExprIr[] = []) {
    const fnId = ++id;
    const name = `$probe${fnId}`;
    functions.push({ ...fn, name, fnId, returnType: T_BOOL, requires, ensures: [],
      decision: undefined, body, references: [] });
    exports.push(name);
    return name;
  }
  // Only a failure of the entry conditions is an input outside the domain.
  // A recursive call (even with the same declaration ID) can also fail requires.
  const entry = fn.requires.length
    ? probe({ kind: "BoolLit", value: true, type: T_BOOL, span: fn.span }, fn.requires) : undefined;
  const guards = fn.decision?.rejects.map(rule => probe(rule.predicate)) ?? [];
  const mod = await loadExecutable({ ...ir, functions, exports }, index);
  return {
    run: mod.slop[fn.name]!,
    entry: entry ? mod.slop[entry] : undefined,
    guards: guards.map(key => mod.slop[key]!),
  };
}

export async function challenge(file: string, name: string, limit = DEFAULT_LIMIT, strategy: SampleStrategy = "relations") {
  const { ir, lineIndex, diagnostics, revision } = await checkFile(file);
  if (!ir || !lineIndex) throw new EditError("Static check failed", diagnostics);
  const fn = ir.functions.find(f => f.exported && f.name === name);
  if (!fn) throw new EditError(`Expected an exported function: ${name}`);
  const inputs = generateSamples(ir, fn, limit, [fn], strategy);
  const rules = fn.decision?.rejects ?? [];
  if (rules.length > 32) throw new EditError("Challenge supports up to 32 rejection rules");
  const mod = await instruments(ir, fn, lineIndex);
  const counts = { success: 0, rejection: 0, outsideDomain: 0, failure: 0 };
  const rejections = rules.map(r => ({ error: r.error, count: 0, witness: undefined as Sample | undefined }));
  const overlaps = new Map<string, { winner: string; shadowed: string; witness: Sample }>();
  const failures = new Map<string, { code: string; witness: Sample }>();
  let success: Sample | undefined;
  let incompleteProbes = 0;
  for (const sample of inputs) {
    let result: unknown;
    try {
      result = await mod.run(...sample.args);
    } catch (error) {
      const { failureCode: code } = runtimeFailure(error);
      if (code === "C_REQUIRES" && mod.entry) {
        try {
          await mod.entry(...sample.args);
        } catch (entryError) {
          if (runtimeFailure(entryError).failureCode !== "C_REQUIRES") throw entryError;
          counts.outsideDomain++;
          continue;
        }
      }
      counts.failure++;
      if (!failures.has(code)) failures.set(code, { code, witness: sample });
      continue;
    }
    if (fn.returnType.kind !== "Result" || (result as {tag: string}).tag !== "Err") {
      success ??= sample;
      counts.success++;
      continue;
    }
    counts.rejection++;
    if (!fn.decision || fn.returnType.err.kind !== "Enum") continue;
    const tag = (result as {error: {tag: string}}).error.tag;
    const error = `${fn.returnType.err.name}.${tag}`;
    const winner = rejections.findIndex(r => r.error === error);
    if (winner < 0) throw new Error(`Unexpected rejection ${error}`);
    rejections[winner]!.count++;
    rejections[winner]!.witness ??= sample;
    // Only test later predicates. The actual returned error establishes the
    // winner; earlier predicates are false by language semantics.
    for (let i = winner + 1; i < rules.length; i++) {
      const key = `${winner}:${i}`;
      if (overlaps.has(key)) continue;
      try {
        if (await mod.guards[i]!(...sample.args)) {
          overlaps.set(key, { winner: error, shadowed: rules[i]!.error, witness: sample });
        }
      } catch (e) {
        runtimeFailure(e); // Rethrow unexpected implementation errors.
        incompleteProbes++;
      }
    }
  }
  return {
    ok: counts.failure === 0 && counts.success + counts.rejection > 0,
    evidence: "bounded exploration, not proof", revision, name, strategy, limit, generated: inputs.length,
    counts, success, rejections, overlaps: [...overlaps.values()], incompleteProbes,
    failures: [...failures.values()],
  };
}
