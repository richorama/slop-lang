// Separate generator stress test. Each seeded edit erroneously waives a fixed
// delivery fee. A known input confirms reachability but isn't a generator hint.
import assert from 'node:assert/strict';
import { checkSource } from '../dist/src/build.js';
import { generateSamples } from '../dist/src/generate-samples.js';
import { loadExecutable } from '../dist/src/execute.js';

const edits = [
  ['zero net', '= net 0', [8, 8, 1]],
  ['specific net', '= net 2750', [3750, 1000, 3]],
  ['one over allowance', '= net (+ allowance 1)', [502, 1, 500]],
  ['triple allowance', '= net (* 3 allowance)', [701, 101, 200]],
  ['scaled discount', '= (* 4 discount) (+ subtotal 17)', [63, 20, 2]],
  ['signed difference', '= (- discount allowance) -13', [500, 4, 17]],
  ['single threshold', '>= subtotal 10000', [10000, 0, 250]],
  ['narrow band', 'and (> net 401) (< net 405)', [407, 5, 4]],
  ['stacked conditions', 'and (= discount 75) (= net allowance)', [100, 75, 25]],
  ['two offsets', 'and (= discount (+ allowance 15)) (= net 200)', [300, 100, 85]],
  ['variable product', '= (* net allowance) 77', [15, 4, 7]],
  ['nonlinear band', 'and (> net 2) (= (* net net) 169)', [16, 3, 9]],
];

async function quote(condition) {
  const text = `module shipping
export quote

defn quote [subtotal: Int, discount: Int, allowance: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000421"
  body
    let net = - subtotal discount
      if or (< discount 0) (< net 0) (<= allowance 0)
        -1
        if ${condition}
          0
          499
`;
  const { ir, lineIndex, diagnostics } = checkSource('shipping.slop', Buffer.from(text));
  assert.ok(ir, JSON.stringify(diagnostics));
  const { slop } = await loadExecutable(ir, lineIndex);
  return { ir, fn: ir.functions[0], run: slop.quote };
}

const original = await quote('false');
const budget = 64;
const strategies = ['generic', 'guided', 'relations'];
const rows = [];
for (const [name, condition, witness] of edits) {
  const candidate = await quote(condition);
  const args = witness.map(BigInt);
  assert.equal(await original.run(...args), 499n);
  assert.equal(await candidate.run(...args), 0n);
  const row = { name };
  for (const strategy of strategies) {
    const samples = generateSamples(candidate.ir, candidate.fn, budget, [candidate.fn], strategy);
    assert.equal(samples.length, budget);
    const hit = [];
    for (const {args} of samples) hit.push(await original.run(...args) !== await candidate.run(...args));
    row[strategy] = hit.indexOf(true) + 1 || '-';
  }
  rows.push(row);
}
console.log(`Delivery fee stress test: first difference in ${budget} inputs ('-' = missed)`);
console.table(rows);
for (const strategy of strategies) console.log(`${strategy}: ${rows.filter(r => r[strategy] !== '-').length}/${edits.length}`);
