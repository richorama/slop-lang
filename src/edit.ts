import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { checkSource, COMPILER_VERSION } from "./build.js";
import { compareBehaviour, parseSamples, reviewJson } from "./behaviour.js";
import { generateSamples } from "./generate-samples.js";
import { measureInvocation } from "./invocations.js";
import { linearSeries } from "./scaling.js";
import { reviewExamples } from "./cost-core.js";
import { loadExecutable, loadPackageExecutable } from "./execute.js";
import { EditError } from "./edit-error.js";
import { compileChange } from "./change.js";
import { packageTarget } from "./impact.js";
import { formatType, typeKey, type FunctionIr, type ModuleIr, type SlopType } from "./ir.js";
import { DEFAULT_PROFILE } from "./profile.js";
import { isDeepStrictEqual } from "node:util";
import { obligations, standaloneSignature } from "./change-core.js";

function digest(bytes: string | Buffer) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export { EditError } from "./edit-error.js";

// Scope v1: a complete standalone module and one exported function root.
// Include *all* local nominal definitions, even those used only by contracts.
function snapshot(file: string, raw: Buffer, name: string) {
  const { ir, cst, revision, lineIndex, diagnostics } = checkSource(file, raw);
  if (!ir || !cst || !revision || !lineIndex) throw new EditError("Static check failed", diagnostics);
  const fn = ir.functions.find(f => f.name === name);
  const decl = cst.declarations.find(d => d.kind === "DefnDecl" && d.name === name);
  if (!fn?.exported || !fn.ownerId || decl?.kind !== "DefnDecl") {
    throw new EditError(`Expected an exported function with an ID: ${name}`);
  }
  const span = decl.body.expr.span;
  const bytes = raw.subarray(span.startByte, span.endByte);
  const signature = standaloneSignature(ir, fn);
  const policy = obligations(fn);
  // Versioned local descriptor, fixed field order; not a package fingerprint.
  const descriptor = { schema: "single-file-v1", ...signature, ...policy };
  const fingerprint = digest(reviewJson(descriptor));
  const subtree = digest(bytes);
  const handle = digest(reviewJson([COMPILER_VERSION, DEFAULT_PROFILE, revision, fingerprint, subtree]));
  const inspection = {
    revision, fingerprint, handle, subtree, ...descriptor, span,
    expectedType: formatType((fn.decision?.accept ?? fn.body).type),
    expression: bytes.toString(), examples: ir.examples.map(e => e.label),
    references: fn.references,
    referencedBy: ir.functions.filter(f => f.references.includes(name)).map(f => f.name),
    callables: ir.functions.filter(f => f !== fn).map(f => ({
      name: f.name, id: f.ownerId, parameters: f.params.map(p => ({ name: p.name, type: formatType(p.type) })),
      returns: formatType(f.returnType), ...obligations(f),
    })),
    omitted: ["other function bodies", "indirect and external callers", "example bodies"], diagnostics,
  };
  return { raw, cst, ir, fn, lineIndex, signature, policy, inspection };
}

type Snapshot = ReturnType<typeof snapshot>;

async function read(file: string, name: string) {
  if (!(await fs.lstat(file)).isFile()) throw new EditError("Expected a standalone, non-symlink source file");
  return snapshot(file, await fs.readFile(file), name);
}

export async function inspect(file: string, name: string) {
  return (await read(file, name)).inspection;
}

// Keep module identity and the entire transitive public data schema, without
// source spans, function ordinals or unrelated private declarations.
function packageSignature(ir: ModuleIr, fn: FunctionIr) {
  const schemas = new Map<string, unknown>();
  function visit(type: SlopType): void {
    switch (type.kind) {
      case "Option":
      case "Vec": return visit(type.element);
      case "Result": visit(type.ok); return visit(type.err);
      case "Record": case "Enum": {
        const key = typeKey(type.moduleName, type.name);
        if (schemas.has(key)) return;
        const decl = ir.typeRegistry[key]!;
        const fields = decl.kind === "RecordDecl" ? decl.fields.map(f => [f.name, f.type] as const)
          : decl.cases.map(c => [c.name, c.payloadType] as const);
        schemas.set(key, { id: decl.ownerId, fields });
        for (const [, child] of fields) if (child) visit(child);
      }
    }
  }
  for (const p of fn.params) visit(p.type);
  visit(fn.returnType);
  return { module: ir.moduleName, name: fn.name, id: fn.ownerId,
    parameters: fn.params.map(p => ({ name: p.name, type: p.type })), returns: fn.returnType, schemas: [...schemas] };
}

async function readPackage(dir: string, name: string) {
  const { ir, fn, cst, modules, lineIndex, revision, diagnostics, impact } = await packageTarget(dir, name);
  if (!fn.exported || !fn.ownerId) throw new EditError(`Expected an exported package function: ${name}`);
  const signature = packageSignature(ir, fn);
  const policy = obligations(fn);
  const fingerprint = digest(reviewJson({ schema: "package-target-v1", signature, policy }));
  const inspection = { revision, fingerprint, diagnostics, references: impact.references, referencedBy: impact.directCallers };
  return { ir, fn, cst, modules, lineIndex, signature, inspection, policy, impact };
}

type Target = Snapshot | Awaited<ReturnType<typeof readPackage>>;

async function executable(source: Target, trace = false) {
  if ("modules" in source) {
    const mod = await loadPackageExecutable(source.modules, source.ir.moduleName, DEFAULT_PROFILE, trace);
    return { mod, modules: source.modules, impact: source.impact };
  }
  return { mod: await loadExecutable(source.ir, source.lineIndex, DEFAULT_PROFILE, trace), modules: [source] };
}

async function evaluate(base: Target, next: Target, samplesFile: string, changeFile?: string) {
  const before = base.inspection;
  const after = next.inspection;
  const common = {
    before: { revision: before.revision, fingerprint: before.fingerprint },
    after: { revision: after.revision, fingerprint: after.fingerprint },
    interfaceChanged: before.fingerprint !== after.fingerprint,
    diagnostics: after.diagnostics,
  };
  if (reviewJson(base.signature) !== reviewJson(next.signature)) {
    throw new EditError("Not compared: incompatible function identity, signature or module schemas");
  }
  const unordered = (policy: Snapshot["policy"]) => reviewJson({
    ...policy, rejects: policy.rejects.map(r => reviewJson(r)).sort(),
  });
  const policyChange = !common.interfaceChanged ? "unchanged"
    : unordered(base.policy) === unordered(next.policy) ? "precedence-only" : "changed";
  // Both bodies contribute boundaries, even for a constant removed by the edit.
  const generated = samplesFile === "--generated";
  if (generated && (base.fn.requires.length || next.fn.requires.length)) {
    throw new EditError("Use explicit in-domain samples for comparisons with requires");
  }
  const change = changeFile !== undefined ? await compileChange(changeFile, base.cst, base.fn,
    reviewJson(base.policy.rejects) === reviewJson(next.policy.rejects) && !!next.fn.decision,
    "modules" in base ? new Map(base.modules.map(m => [m.ir.moduleName, m.ir])) : undefined) : undefined;
  if (change?.scaling && generated) throw new EditError("Scaling requires an explicit sample file");
  const samples = generated ? generateSamples(base.ir, base.fn, undefined, [...(change?.hints ?? []), base.fn, next.fn])
    : parseSamples(await fs.readFile(samplesFile, "utf8"));
  const series = change?.scaling ? linearSeries(next.fn, samples, change.scaling.by) : undefined;
  const left = await executable(base), right = await executable(next, !!series);
  const { examples, costs } = reviewExamples(left, right, `${base.ir.moduleName}.${base.fn.name}`, change?.limits);
  // Profile the very same candidate invocation used for the value comparison.
  const rows: Awaited<ReturnType<typeof measureInvocation>>["row"][] = [];
  const invoke = series && (async (sample: typeof samples[number]) => {
    const result = await measureInvocation(right.mod, next.fn, sample, DEFAULT_PROFILE.maxFuel);
    rows.push(result.row);
    if (!result.ok) throw result.error;
    return result.value;
  });
  const behaviour = await compareBehaviour(left.mod, base.fn, right.mod, next.fn, samples, isDeepStrictEqual, change?.observe, invoke);
  const contract = change?.report(behaviour.counts, costs, series?.(rows));
  return {
    ...common, policyChange,
    impact: "impact" in base && "impact" in next ? { before: base.impact, after: next.impact } : undefined,
    sampleSource: generated ? "generated" : "file",
    referencedBy: { before: before.referencedBy, after: after.referencedBy },
    references: { before: before.references, after: after.references },
    policyDiff: common.interfaceChanged ? { before: base.policy, after: next.policy } : undefined,
    examples, behaviour, contract, sampleDigest: digest(reviewJson(samples)),
    ok: (contract?.ok ?? true) && examples.after.every(e => e.outcome === "pass") && !behaviour.counts.failure,
  };
}

export async function compare(file: string, other: string, name: string, samplesFile: string, changeFile?: string) {
  const capture = name.includes(".") ? readPackage : read;
  return evaluate(await capture(file, name), await capture(other, name), samplesFile, changeFile);
}

function replace(file: string, base: Snapshot, expression: string) {
  const { name, span, fingerprint } = base.inspection;
  const { raw } = base;
  const indent = raw.subarray(raw.lastIndexOf(10, span.startByte - 1) + 1, span.startByte).toString();
  const newline = raw[span.startByte - indent.length - 2] === 13 ? "\r\n" : "\n";
  const text = expression.replaceAll("\r\n", "\n").replace(/\n$/, "");
  if (!text || /^\s/.test(text) || /\r/.test(text) || !/^ +$/.test(indent)) {
    throw new EditError("Supply one expression at relative indentation zero");
  }
  const replacement = Buffer.from(text.replaceAll("\n", newline + indent));
  const candidate = Buffer.concat([raw.subarray(0, span.startByte), replacement, raw.subarray(span.endByte)]);
  const next = snapshot(file, candidate, name);
  const node = next.inspection.span;
  if (node.startByte !== span.startByte || node.endByte !== span.startByte + replacement.length ||
      next.inspection.fingerprint !== fingerprint) {
    throw new EditError("Replacement must cover exactly one expression and preserve its interface");
  }
  return next;
}

async function prepare(file: string, name: string, handle: string, expressionFile: string, samplesFile: string, changeFile?: string) {
  const base = await read(file, name);
  if (base.inspection.handle !== handle) throw new EditError("Stale or mismatched target; inspect again");
  const expr = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await fs.readFile(expressionFile));
  const next = replace(file, base, expr);
  const evidence = await evaluate(base, next, samplesFile, changeFile);
  const diff = { span: base.inspection.span, before: base.inspection.expression, after: next.inspection.expression };
  const exercised = evidence.behaviour.coverage.after.successes > 0 || !next.fn.decision;
  const ok = evidence.ok && exercised;
  const report = {
    ...evidence, ok, diff, published: false,
    blocked: !exercised ? "No sample exercised accept" : evidence.contract?.ok === false ? "Change contract not established" : undefined,
    approval: ok ? digest(reviewJson([handle, evidence, diff])) : undefined,
  };
  return { report, base, next };
}

export async function review(file: string, name: string, handle: string, expressionFile: string, samplesFile: string, changeFile?: string) {
  return (await prepare(file, name, handle, expressionFile, samplesFile, changeFile)).report;
}

// Only cooperating writers are serialized. Never overwrite a lock we don't own.
export async function apply(file: string, name: string, handle: string, expressionFile: string, samplesFile: string, approval: string, changeFile?: string) {
  const lockPath = `${file}.slop-lock`;
  const lock = await fs.open(lockPath, "wx");
  try {
    const { report, base, next } = await prepare(file, name, handle, expressionFile, samplesFile, changeFile);
    if (!report.ok || report.approval !== approval) throw new EditError("Review did not pass or approval no longer matches");
    const staged = `${file}.${randomUUID()}.tmp`;
    const temp = await fs.open(staged, "wx", 0o600);
    try {
      await temp.writeFile(next.raw);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || !(await fs.readFile(file)).equals(base.raw)) throw new EditError("Source changed during review");
      await temp.chmod(stat.mode & 0o777);
      await fs.rename(staged, file);
    } finally {
      await temp.close();
      await fs.rm(staged, { force: true });
    }
    return { ...report, published: true };
  } finally {
    await lock.close();
    await fs.unlink(lockPath);
  }
}
