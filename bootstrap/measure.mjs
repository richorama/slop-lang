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
// Isolate width from scanning and facade conversion. Generate one name
// token per character; only the number of siblings changes between probes.
const arena = await readFile('bootstrap/arena.slop', 'utf8');
const widths = [64, 128, 256, 512];
const expressions = `
defn name-token [text: String] -> Token ! pure
  body
    Token :kind "name" :raw text :start-byte 0 :end-byte 1 :start-column 1 :end-column 2
${widths.map(n => `
example "parse ${n} siblings"
  let xs = map (string-split "${'x'.repeat(n)}" "") name-token
    let parsed = parse xs
      = parsed.root ${n}
`).join('')}`;

const dir = await mkdtemp(join(tmpdir(), 'seed-measure-'));
async function measure(name, source, count) {
  const file = join(dir, name + '.slop');
  await writeFile(file, source);
  const result = await runExamples(file, undefined, true);
  assert.ok(result.results.length >= count, JSON.stringify(result.diagnostics));
  for (const { label, outcome, failureCode, fuel } of result.results.slice(-count)) {
    const hot = fuel.hotspots[0];
    console.log(`${label}: ${failureCode ?? outcome}, ${fuel.used}/${fuel.limit} ticks; hottest site ${hot.line}:${hot.column} (${hot.ticks} ticks)`);
  }
  if (!result.ok) process.exitCode = 1;
}
try {
  console.log(`Input: ${Buffer.byteLength(input)} bytes; compiler: ${Buffer.byteLength(compiler)} bytes`);
  await measure('seed', compiler + probes + locations, locations ? 5 : 3);
  await measure('arena', arena + expressions, widths.length);
} finally {
  await rm(dir, { recursive: true, force: true });
}
