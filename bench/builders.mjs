// Compare complete assertions with the same inputs, expected values and limits.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runExamples } from '../dist/src/build.js';

const prelude = `module builders

defn positive [x: Int] -> Bool ! pure
  body
    > x 0

defn keep [xs: Vec<Int>, x: Int] -> Vec<Int> ! pure
  body
    if positive x
      vec-push xs x
      xs

defn append [a: String, b: String] -> String ! pure
  body
    string-append a b
`;
function examples(n) {
  const numbers = JSON.stringify(Array.from({ length: n }, (_, i) => i + 1));
  const parts = JSON.stringify(Array(n).fill('🪴'));
  const expected = JSON.stringify('🪴'.repeat(n));
  return `
example "push ${n}"
  let xs = ${numbers}
    = (fold keep [] xs) xs

example "filter ${n}"
  let xs = ${numbers}
    = (filter xs positive) xs

example "append ${n}"
  = (fold append "" ${parts}) ${expected}

example "join ${n}"
  = (string-join ${parts} "") ${expected}
`;
}

const dir = await mkdtemp(join(tmpdir(), 'slop-builders-'));
try {
  const file = join(dir, 'builders.slop');
  const sizes = [100, 650, 1300, 2000];
  await writeFile(file, prelude + sizes.map(examples).join(''));
  const run = await runExamples(file, undefined, true);
  assert.equal(run.results.length, sizes.length * 4, JSON.stringify(run.diagnostics));
  const rows = sizes.map(n => {
    const row = { n };
    for (const op of ['push', 'filter', 'append', 'join']) {
      const result = run.results.find(r => r.label === `${op} ${n}`);
      if (result.failureCode === 'R_FUEL' && (op === 'push' || op === 'append')) row[op] = 'R_FUEL';
      else {
        assert.equal(result.outcome, 'pass', result.label);
        row[op] = result.fuel.used;
      }
    }
    return row;
  });
  console.log('Fuel per complete assertion; default per-example budget:', run.results[0].fuel.limit);
  console.table(rows);
} finally {
  await rm(dir, { recursive: true, force: true });
}
