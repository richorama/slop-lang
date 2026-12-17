// Feed a fixed workload to ordinary test --fuel. No compiler instrumentation
// or raised limits. To compare revisions, keep the input argument unchanged.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runExamples } from '../dist/src/build.js';

const compiler = await readFile('bootstrap/seed.slop', 'utf8');
const input = process.argv[2] ? await readFile(process.argv[2], 'utf8') : compiler;
const src = JSON.stringify(input);
const quoted = JSON.stringify('"' + 'a'.repeat(300) + '"');
const probes = `
example "compile input"
  > (string-length (compile ${src})) 0

example "tokenize input"
  > (length (map (string-split ${src} "\\n") tokenize)) 0

example "long literal"
  let row = tokenize ${quoted}
    = row.words [${quoted}]
`;
// Earlier seed revisions did not have a location pass.
const locations = compiler.includes('defn locate [') ? `
example "locate input"
  > (length (locate ${src})) 0

example "1400 rows"
  = (length (locate ${JSON.stringify('module lines' + '\n'.repeat(1399))})) 1400
` : '';
const dir = await mkdtemp(join(tmpdir(), 'seed-measure-'));
try {
  const file = join(dir, 'seed.slop');
  await writeFile(file, compiler + probes + locations);
  const result = await runExamples(file, undefined, true);
  assert.ok(result.results.length, JSON.stringify(result.diagnostics));
  console.log(`Input: ${Buffer.byteLength(input)} bytes; compiler: ${Buffer.byteLength(compiler)} bytes`);
  for (const { label, outcome, failureCode, fuel } of result.results.slice(locations ? -5 : -3)) {
    const hot = fuel.hotspots[0];
    console.log(`${label}: ${failureCode ?? outcome}, ${fuel.used}/${fuel.limit} ticks; hottest site ${hot.line}:${hot.column} (${hot.ticks} ticks)`);
  }
  if (!result.ok) process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
