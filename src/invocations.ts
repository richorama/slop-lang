import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseSamples, reviewJson, type Sample } from "./behaviour.js";
import { checkProject, COMPILER_VERSION } from "./build.js";
import { EditError } from "./edit-error.js";
import { loadExecutable, loadPackageExecutable } from "./execute.js";
import { generateSamples } from "./generate-samples.js";
import type { FunctionIr } from "./ir.js";
import { InvocationTrace, runtimeFailure, type Executable } from "./outcomes.js";
import { linearSeries } from "./scaling.js";
import { DEFAULT_PROFILE } from "./profile.js";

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
    return { ok: true, value, row: { label, outcome, fuel: trace.report() } } as const;
  } catch (error) {
    const row = { label, ...runtimeFailure(error), failedPhase: trace.phase, fuel: trace.report() };
    return { ok: false, error, row } as const;
  }
}

export async function profileInvocations(input: string, target: string, samplesFile: string, profile = DEFAULT_PROFILE, linearBy?: string) {
  const project = await checkProject(input, profile);
  if (!project.ok) throw new EditError("Cannot profile unchecked source", project.diagnostics);
  const split = target.lastIndexOf(".");
  if (project.isPackage !== (split !== -1)) throw new EditError("Use module.function for packages and function for standalone files");
  const source = project.isPackage ? project.modules.find(m => m.ir.moduleName === target.slice(0, split)) : project.modules[0];
  const fn = source?.ir.functions.find(f => f.exported && f.name === target.slice(split + 1));
  if (!source || !fn) throw new EditError(`Expected an exported function: ${target}`);
  const generated = samplesFile === "--generated";
  if (generated && linearBy !== undefined) throw new EditError("Scaling requires an explicit sample file");
  if (generated && fn.requires.length) throw new EditError("Supply explicit in-domain samples for functions with requires");
  const samples = generated ? generateSamples(source.ir, fn) : parseSamples(await readFile(samplesFile, "utf8"));
  const series = linearBy === undefined ? undefined : linearSeries(fn, samples, linearBy);
  const mod = project.isPackage ? await loadPackageExecutable(project.modules, source.ir.moduleName, profile, true)
    : await loadExecutable(source.ir, source.lineIndex, profile, true);
  const results = [];
  let failures = 0;
  for (const sample of samples) {
    const invocation = await measureInvocation(mod, fn, sample, profile.maxFuel);
    if (!invocation.ok) failures++;
    results.push(invocation.row);
  }
  const scaling = series?.(results);
  return { ok: failures === 0 && (scaling?.ok ?? true), scaling, target, compilerVersion: COMPILER_VERSION, profile, revision: project.revision,
    sampleSource: generated ? "generated" : "file", sampleDigest: `sha256:${createHash("sha256").update(reviewJson(samples)).digest("hex")}`,
    sampled: samples.length, failures, results };
}
