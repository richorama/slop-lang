// One feature request, several plausible edits. Score independently rather
// than labelling an edit correct just because its change contract passed.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect, review } from '../dist/src/edit.js';
import { checkSource } from '../dist/src/build.js';
import { loadExecutable } from '../dist/src/execute.js';

const file = 'examples/delivery.slop';
const request = 'examples/premium.change';
const base = await inspect(file, 'fee');
const raw = await fs.readFile(file);
const correct = (await fs.readFile('examples/premium.expr', 'utf8')).trimEnd();
const under = (condition, value) => `if ${condition}\n  ${value}\n  ${correct.replaceAll('\n','\n  ')}`;
const candidates = [
  ['direct', correct],
  ['threshold binding', 'let threshold =\n  if premium\n    3000\n    5000\n  if >= subtotal threshold\n    0\n    499'],
  ['premium first', 'if and premium (>= subtotal 3000)\n  0\n  if >= subtotal 5000\n    0\n    499'],
  ['no change', 'if >= subtotal 5000\n  0\n  499'],
  ['exclusive boundary', correct.replace('>= subtotal 3000', '> subtotal 3000')],
  ['one penny early', correct.replace('3000', '2999')],
  ['everyone eligible', 'if >= subtotal 3000\n  0\n  499'],
  ['all premium free', 'if or premium (>= subtotal 5000)\n  0\n  499'],
  ['premium threshold 3500', correct.replace('3000', '3500')],
  ['ordinary threshold 6000', correct.replace('5000', '6000')],
  ['ordinary price increase', correct.replace('499', '599')],
  ['premium still pays 1', under('and premium (= subtotal 3000)', 1)],
  ['nonlinear exception', under('and premium (= (* subtotal subtotal) 16000000)', 499)],
];

// Score over every penny in [-1, 6001], both customer classes. No calls
// to the request checker or generator here. No scoring cases are fed back.
async function score(expr) {
  const { startByte, endByte } = base.span;
  const candidate = Buffer.concat([raw.subarray(0, startByte),
    Buffer.from(expr.replaceAll('\n', '\n    ')), raw.subarray(endByte)]);
  const { ir, lineIndex, diagnostics } = checkSource(file, candidate);
  assert.ok(ir && lineIndex, JSON.stringify(diagnostics));
  const { slop } = await loadExecutable(ir, lineIndex);
  let wrong = 0;
  for (const premium of [false, true]) {
    for (let subtotal = -1n; subtotal <= 6001n; subtotal++) {
      const result = await slop.fee(premium, subtotal);
      if (subtotal < 0n) {
        assert.deepEqual(result, { tag: 'Err', error: { tag: 'InvalidSubtotal' } });
      } else {
        const expected = subtotal < (premium ? 3000n : 5000n) ? 499n : 0n;
        if (result.tag !== 'Ok' || result.value !== expected) wrong++;
      }
    }
  }
  return wrong;
}

const dir = await fs.mkdtemp(path.join(tmpdir(), 'slop-bench-changes-'));
try {
  const expression = path.join(dir, 'candidate.expr');
  const sampleFile = path.join(dir, 'manual.json');
  const cases = [ [false, 2500], [false, 5000], [true, 2999], [true, 3000], [true, 5000] ];
  await fs.writeFile(sampleFile, JSON.stringify(cases.map((args, i) => ({ label: `case-${i}`, args }))));
  const rows = [];
  for (const [name, expr] of candidates) {
    await fs.writeFile(expression, expr);
    const wrong = await score(expr);
    const run = (samples, change) => review(file, 'fee', base.handle, expression, samples, change);
    const ordinary = await run('--generated');
    const manual = await run(sampleFile, request);
    const generated = await run('--generated', request);
    for (const r of [ordinary, manual, generated]) {
      assert.equal(r.behaviour.counts.failure, 0);
      assert.equal(r.interfaceChanged, false);
      assert.equal(r.diff.after, expr.replaceAll('\n', '\n    '));
      for (const c of r.contract?.clauses ?? []) {
        assert.ok(['passed', 'violated'].includes(c.status), `${name}: ${c.status}`);
      }
    }
    rows.push({ name, wrong, ordinary: ordinary.ok, manual: manual.ok, generated: generated.ok,
      inputs: generated.behaviour.sampled });
  }
  console.table(rows);
  const bad = rows.filter(r => r.wrong), good = rows.filter(r => !r.wrong);
  for (const method of ['ordinary', 'manual', 'generated']) {
    console.log(`${method}: blocked ${bad.filter(r => !r[method]).length}/${bad.length} incorrect; ` +
      `accepted ${good.filter(r => r[method]).length}/${good.length} correct on scoring grid`);
  }
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
