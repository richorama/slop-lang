import { parseSource } from './compiler/parser.js';
import { checkModule } from './compiler/checker.js';
import { generateModule } from './compiler/codegen.js';
import { DEFAULT_PROFILE } from './compiler/profile.js';
import { reviewExamples } from './compiler/cost-core.js';
import { executeExamples } from './compiler/outcomes.js';
import { compileChangeSource, obligations, standaloneSignature } from './compiler/change-core.js';
import { linearSeries } from './compiler/scaling.js';
import { compareBehaviour, parseSamples, reviewJson } from './compiler/behaviour.js';
import { generateSamples } from './compiler/generate-samples.js';

const encode = text => new TextEncoder().encode(text);
function check(source, file = 'editor.slop') {
  const parsed = parseSource(file, encode(source), DEFAULT_PROFILE);
  const { cst, lineIndex, diagnostics } = parsed;
  if (!cst || diagnostics.some(d => d.severity === 'error')) return { diagnostics };
  const checked = checkModule(cst);
  diagnostics.push(...checked.diagnostics);
  if (!checked.ir || diagnostics.some(d => d.severity === 'error')) return { diagnostics };
  return { ir: checked.ir, cst, lineIndex, diagnostics };
}

// These challenges compare fixed schemas (Ints, vectors and tagged results).
const equal = (a, b) => reviewJson(a) === reviewJson(b);
async function review(item, next, mod, load) {
  const base = check(item.baseline ?? item.source, item.sourceName);
  const name = item.target ?? 'fee';
  const fn = base.ir.functions.find(f => f.name === name);
  const candidate = next.ir.functions.find(f => f.name === name);
  if (!candidate?.exported || !equal(standaloneSignature(base.ir, fn), standaloneSignature(next.ir, candidate))) {
    throw new Error(`Keep the original module, exported ${name} signature, IDs and types to compare revisions.`);
  }
  if (!item.samples && candidate.requires.length) throw new Error(`Generated review needs a ${name} without preconditions.`);
  const samePolicy = !!candidate.decision && equal(obligations(fn).rejects, obligations(candidate).rejects);
  const probes = await compileChangeSource(item.requestName, encode(item.request), base.cst, fn, samePolicy, { load, equal });
  const samples = item.samples ? parseSamples(item.samples) : generateSamples(base.ir, fn, undefined, [...probes.hints, fn, candidate]);
  const series = probes.scaling && linearSeries(candidate, samples, equal, probes.scaling.by);
  const original = await load(base.ir, base.lineIndex);
  const { counts, sampled } = await compareBehaviour(original, fn, mod, candidate, samples, equal, probes.observe, series?.record);
  const { examples, costs } = reviewExamples({ mod: original, modules: [base] }, { mod, modules: [next] },
    `${base.ir.moduleName}.${name}`, probes.limits);
  return { review: { ...probes.report(counts, costs, series?.report([next])), counts, sampled }, examples: examples.after };
}

export async function run(item, source, inputs, importModule) {
  const checked = check(source, item.sourceName);
  const { ir, lineIndex, diagnostics } = checked;
  if (!ir) return { diagnostics };
  const generate = (ir, index, profileCalls = false) => generateModule(ir, index, DEFAULT_PROFILE, ir.file, { includeExamples: true, profileCalls });
  const { mjs, dts } = generate(ir, lineIndex, !!item.samples);
  const mod = await importModule(mjs);
  const result = { diagnostics, mjs, dts };
  try {
    if (item.request) {
      Object.assign(result, await review(item, checked, mod, (ir, index) => importModule(generate(ir, index).mjs)));
    } else if (item.fn) {
      if (!Object.hasOwn(mod.slop, item.fn)) throw new Error(`Export ${item.fn} to use the app inputs.`);
      const values = inputs.map(value => {
        if (!/^-?\d+$/.test(value)) throw new Error('Enter a whole number in each field.');
        return BigInt(value);
      });
      const args = item.fn === 'transfer'
        ? [{ id: 'A', pence: values[0] }, { id: 'B', pence: values[1] }, values[2]] : values;
      result.value = await mod.slop[item.fn](...args);
    }
  } catch (error) {
    result.error = error.code ? `${error.code}: ${error.message}` : error.message;
  }
  result.examples ??= executeExamples(mod);
  return result;
}
