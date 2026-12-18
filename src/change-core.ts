import type { ScalingReport } from "./scaling.js";
import type { Sample } from "./behaviour.js";
import { checkModule } from "./checker.js";
import type { reviewExamples } from "./cost-core.js";
import type { ModuleCst } from "./cst.js";
import { EditError } from "./edit-error.js";
import { runtimeFailure, type Executable } from "./outcomes.js";
import type { LineIndex } from "./diagnostics.js";
import { formatType, type FunctionIr, type ModuleIr } from "./ir.js";
import { parseChange } from "./parser.js";
import { DEFAULT_PROFILE } from "./profile.js";
import { serializeExprView, serializeEnumView, serializeRecordView } from "./sexp-view.js";

export function obligations(fn: FunctionIr) {
  return {
    target: fn.decision ? "accept" : "body", effects: [], requires: fn.requires.map(serializeExprView), ensures: fn.ensures.map(serializeExprView),
    rejects: fn.decision?.rejects.map(r => ({ error: r.error, when: serializeExprView(r.predicate) })) ?? [],
  };
}

export function standaloneSignature(ir: ModuleIr, fn: FunctionIr) {
  return {
    module: ir.moduleName, name: fn.name, id: fn.ownerId,
    parameters: fn.params.map(p => ({ name: p.name, type: formatType(p.type) })),
    returns: formatType(fn.returnType),
    schemas: [...ir.records.map(serializeRecordView), ...ir.enums.map(serializeEnumView)].sort(),
  };
}

type Witness = Sample & { before: unknown; after: unknown; failureCode?: string };

// Compile the request once against the original interface. Neither the agent's
// replacement nor the original application can call or override these probes.
export async function compileChangeSource(file: string, raw: Uint8Array, cst: ModuleCst, fn: FunctionIr, samePolicy: boolean,
  host: {
    load(ir: ModuleIr, index: LineIndex): Promise<Executable>;
    equal(a: unknown, b: unknown): boolean;
  },
  modules?: Map<string, ModuleIr>) {
  const { request, diagnostics, lineIndex } = parseChange(file, raw, DEFAULT_PROFILE);
  if (!request || !lineIndex) throw new EditError("Invalid change request", diagnostics);
  const target = modules ? `${fn.moduleName}.${fn.name}` : fn.name;
  if (request.target.raw !== target) throw new EditError(`Change request must target ${target}`);
  if (request.preservePolicy && !fn.decision) throw new EditError("preserve rejection-policy requires a decision");
  const { ir, changeProbes, diagnostics: errors } = checkModule(cst, DEFAULT_PROFILE, modules, request);
  if (!ir || !changeProbes || changeProbes.length !== request.clauses.length) {
    throw new EditError("Change contract failed static checking", errors);
  }
  const functions = changeProbes.flatMap(p => [p.guard, p.predicate].filter(f => f !== undefined));
  const mod = functions.length ? await host.load({ ...ir, file, examples: [], functions,
    exports: functions.map(f => f.name) }, lineIndex) : undefined;
  const clauses = request.clauses.map(({ keyword, guard: guardExpr, predicate: predicateExpr }, i) => {
    const { guard, predicate } = changeProbes[i]!;
    if ((guardExpr && !guard) || (predicateExpr && !predicate)) throw new EditError("Missing checked change predicate");
    return {
      line: keyword.span.startLine, kind: keyword.raw,
      when: guard && serializeExprView(guard.body),
      predicate: predicate ? serializeExprView(predicate.body) : "(= before after)",
      checked: 0, violations: 0, errors: 0, witness: undefined as Witness | undefined,
    };
  });
  function payload(value: unknown) {
    return fn.returnType.kind === "Result" ? (value as { value: unknown }).value : value;
  }
  const observe = async (sample: Sample, oldValue: unknown, newValue: unknown) => {
    const before = payload(oldValue), after = payload(newValue);
    for (const [i, clause] of clauses.entries()) {
      const { guard, predicate } = changeProbes[i]!;
      try {
        if (guard && !await mod!.slop[guard.name]!(...sample.args)) continue;
        clause.checked++;
        const pass = predicate ? await mod!.slop[predicate.name]!(...sample.args, before, after)
          : host.equal(before, after);
        if (!pass) {
          clause.violations++;
          clause.witness ??= { ...sample, before, after };
        }
      } catch (error) {
        const { failureCode } = runtimeFailure(error);
        clause.errors++;
        clause.witness ??= { ...sample, before, after, failureCode };
      }
    }
  };
  const report = (counts: { nowAccepted: number; nowRejected: number; changedRejection: number; failure: number },
    costs: ReturnType<typeof reviewExamples>["costs"], scaling?: ScalingReport) => {
    if (request.scaling && !scaling) throw new EditError("Scaling requires an explicit sample file");
    if (request.limits && !costs) throw new EditError("Missing example cost evidence");
    const policy = request.preservePolicy ? (samePolicy ? "preserved" : "changed") : "not-requested";
    // A rejection or failed execution cannot be treated as a successful
    // payload. Neither can a guard that never fired establish the request.
    const outcomesPreserved = !counts.nowAccepted && !counts.nowRejected && !counts.changedRejection && !counts.failure;
    return {
      target, evidence: "sampled success pairs, not proof", policy, outcomesPreserved,
      clauses: clauses.map(c => ({ ...c, status: c.errors ? "error" : c.violations ? "violated" : c.checked ? "passed" : "unexercised" })),
      ...(costs && { costs }),
      ...(scaling && { scaling }),
      ok: (scaling?.ok ?? true) && (costs?.ok ?? true) && policy !== "changed" && outcomesPreserved && clauses.every(c => c.checked && !c.violations && !c.errors),
    };
  };
  return { hints: functions, observe, report, limits: request.limits, scaling: request.scaling };
}
