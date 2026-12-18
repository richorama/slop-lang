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

// Collect pages of transaction IDs. Uneven pages include empty ones;
// check the entire sequence, not just its length, on every successful run.
const batches = `module pages

defn collect [out: Vec<Int>, page: Vec<Int>] -> Vec<Int> ! pure
  body
    vec-concat out page

defn balanced [pages: Vec<Vec<Int>>, first: Int, next: Int] -> Vec<Int> ! pure
  body
    if <= next (+ first 1)
      match at pages first
        case Some page
          page
        case None
          []
      match div (+ first next) 2
        case Some mid
          vec-concat (balanced pages first mid) (balanced pages mid next)
        case None
          []
`;
const methods = { fold: 'fold collect [] xs', balanced: 'balanced xs 0 (length xs)', flatten: 'vec-flatten xs' };
const counts = [64, 128, 256, 512, 1024, 2048];
const pagesDir = await mkdtemp(join(tmpdir(), 'slop-pages-'));
try {
  const file = join(pagesDir, 'pages.slop');
  await writeFile(file, batches + counts.map(n => {
    const pages = Array.from({ length: n }, (_, i) => i % 2 ? [i, i + 1] : []);
    return Object.entries(methods).map(([name, expr]) => `
example "${name} ${n}"
  let xs = ${JSON.stringify(pages)}
    = (${expr}) ${JSON.stringify(pages.flat())}
`).join('');
  }).join(''));
  const run = await runExamples(file, undefined, true);
  assert.equal(run.results.length, counts.length * 3, JSON.stringify(run.diagnostics));
  console.log('Transaction pages: fuel / vector slots copied per assertion');
  console.table(counts.map(n => {
    const row = { n };
    for (const name of Object.keys(methods)) {
      const { outcome, failureCode, fuel } = run.results.find(r => r.label === `${name} ${n}`);
      if (name === 'fold' && failureCode === 'R_FUEL') row[name] = failureCode;
      else {
        assert.equal(outcome, 'pass');
        if (name === 'flatten') assert.equal(fuel.vectorCopies, n);
        row[name] = `${fuel.used} / ${fuel.vectorCopies}`;
      }
    }
    return row;
  }));
} finally {
  await rm(pagesDir, { recursive: true, force: true });
}
