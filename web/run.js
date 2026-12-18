import { parseSource } from './compiler/parser.js';
import { checkModule } from './compiler/checker.js';
import { generateModule } from './compiler/codegen.js';
import { DEFAULT_PROFILE } from './compiler/profile.js';
import { reviewExamples } from './compiler/cost-core.js';
import { executeExamples } from './compiler/outcomes.js';
import { compileChangeSource, obligations, standaloneSignature } from './compiler/change-core.js';
import { compareBehaviour, reviewJson } from './compiler/behaviour.js';
import { generateSamples } from './compiler/generate-samples.js';

const encode = text => new TextEncoder().encode(text);
function check(source) {
  const parsed = parseSource('editor.slop', encode(source), DEFAULT_PROFILE);
  const { cst, lineIndex, diagnostics } = parsed;
  if (!cst || diagnostics.some(d => d.severity === 'error')) return { diagnostics };
  const checked = checkModule(cst);
  diagnostics.push(...checked.diagnostics);
  if (!checked.ir || diagnostics.some(d => d.severity === 'error')) return { diagnostics };
  return { ir: checked.ir, cst, lineIndex, diagnostics };
}

// Only the delivery challenges compare revisions. Their public values
// are Ints and tagged results with a fixed schema, not arbitrary JS objects.
const equal = (a, b) => reviewJson(a) === reviewJson(b);
async function review(item, next, mod, load) {
  const base = check(item.baseline ?? item.source);
  const fee = base.ir.functions.find(f => f.name === 'fee');
  const candidate = next.ir.functions.find(f => f.name === 'fee');
  if (!candidate?.exported || !equal(standaloneSignature(base.ir, fee), standaloneSignature(next.ir, candidate))) {
    throw new Error('Keep the original module, exported fee signature, IDs and types to compare revisions.');
  }
  if (candidate.requires.length) throw new Error('Generated review needs a fee without preconditions.');
  const samePolicy = !!candidate.decision && equal(obligations(fee).rejects, obligations(candidate).rejects);
  const probes = await compileChangeSource(item.requestName, encode(item.request), base.cst, fee, samePolicy, { load, equal });
  const samples = generateSamples(base.ir, fee, undefined, [...probes.hints, fee, candidate]);
  const original = await load(base.ir, base.lineIndex);
  const { counts, sampled } = await compareBehaviour(original, fee, mod, candidate, samples, equal, probes.observe);
  const { examples, costs } = reviewExamples({ mod: original, modules: [base] }, { mod, modules: [next] },
    `${base.ir.moduleName}.${fee.name}`, probes.limits);
  return { review: { ...probes.report(counts, costs), counts, sampled }, examples: examples.after };
}

export async function run(item, source, inputs, importModule) {
  const checked = check(source);
  const { ir, lineIndex, diagnostics } = checked;
  if (!ir) return { diagnostics };
  const generate = (ir, index) => generateModule(ir, index, DEFAULT_PROFILE, ir.file, { includeExamples: true });
  const { mjs, dts } = generate(ir, lineIndex);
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
