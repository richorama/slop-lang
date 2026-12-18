// Feed a fixed workload to ordinary test --fuel. No compiler instrumentation
// or raised limits. To compare revisions, keep the input argument unchanged.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { profileInvocations } from '../dist/src/invocations.js';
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
const widths = [8, 32, 64, 128, 256, 512, 1024];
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

// Same token payload, either as separate roots or inside one open group.
// Measure the cost of line growth separately from source scanning.
const layout = await readFile('bootstrap/layout.slop', 'utf8');
const heights = [128, 256, 512, 1024, 2048];
const rows = `
defn sample-kind [raw: String] -> String ! pure
  body
    cond
      case = raw "("
        "lparen"
      case = raw ")"
        "rparen"
      else
        "name"

defn sample-row [raw: String] -> Vec<Token> ! pure
  body
    [(Token :kind (sample-kind raw) :raw raw :start-byte 0 :end-byte 1 :start-column 1 :end-column 2)]

defn names [text: String] -> Vec<Vec<Token>> ! pure
  body
    map (string-split text "") sample-row
${heights.map(n => `
example "layout ${n} roots"
  let out = layout (names "${'x'.repeat(n)}")
    = (length out.lines) ${n}

example "layout ${n} continuations"
  let open = vec-push (names "${'x'.repeat(n)}") (sample-row ")")
    let out = layout (vec-concat [(sample-row "(")] open)
      match at out.lines 0
        case Some first
          and (= (length out.lines) 1) (= (length first.tokens) ${n + 2})
        case None
          false
`).join('')}`;

const dir = await mkdtemp(join(tmpdir(), 'seed-measure-'));
async function measure(name, source, count) {
  const file = join(dir, name + '.slop');
  await writeFile(file, source);
  const manifest = { language: '0.5', modules: { seed: 'seed.slop', [name]: name + '.slop' } };
  await writeFile(join(dir, 'slop.json'), JSON.stringify(manifest));
  const result = await runExamples(dir, undefined, true);
  assert.ok(result.results.length >= count, JSON.stringify(result.diagnostics));
  for (const { label, outcome, failureCode, fuel } of result.results.slice(-count)) {
    const hot = fuel.hotspots[0];
    console.log(`${label}: ${failureCode ?? outcome}, ${fuel.used}/${fuel.limit} ticks; ${fuel.vectorCopies} vector slots copied; hottest site ${hot.line}:${hot.column} (${hot.ticks} ticks)`);
  }
  if (!result.ok) process.exitCode = 1;
  return new Map(result.results.map(r => [r.label, r.fuel]));
}
try {
  console.log(`Input: ${Buffer.byteLength(input)} bytes; compiler: ${Buffer.byteLength(compiler)} bytes`);
  await measure('seed', compiler + probes + locations, locations ? 5 : 3);
  const seed = join(dir, 'seed.slop');
  await writeFile(seed, compiler);
  const cases = join(dir, 'samples.json');
  // Probe the public calls separately: input and output share the budget.
  async function profile(name, samples, linearBy) {
    await writeFile(cases, JSON.stringify(samples));
    const calls = await profileInvocations(seed, name, cases, undefined, linearBy);
    for (const { label, fuel, failedPhase, failureCode } of calls.results) {
      const { input, execution, output } = fuel.phases;
      const status = failedPhase ? `${failureCode} during ${failedPhase}` : `${fuel.limit - fuel.used} remaining`;
      console.log(`${name} ${label}: ${input} input + ${execution} execution + ${output} output; depth ${fuel.maxCallDepth}; ${status}`);
      assert.equal(input + execution + output, fuel.used);
    }
    assert.ok(calls.ok, JSON.stringify(calls.scaling ?? calls.results));
    return calls;
  }
  const workload = [{ label: 'public input', args: [input] }];
  await profile('compile', workload);
  if (locations) {
    await profile('locate', workload);
    // Double both ordinary lines and rows that need the full scanner.
    for (const row of ['  x y\n', 'x; comment\n']) {
      const samples = [32, 64, 128, 256, 512, 1024].map(n => ({
        label: `${n} lines of ${row.trim()}`, args: [row.repeat(n)],
      }));
      await profile('locate', samples, 'source');
    }
    // Row count alone missed both quadratic appends in the seed scanner.
    // Exercise the plain and quoted paths on a single increasingly wide line.
    for (const piece of ['x ', 'x "hello" ']) {
      const samples = [16, 32, 64, 128, 256].map(n => ({
        label: `${n} repeats of ${piece.trim()}`, args: [piece.repeat(n)],
      }));
      const { scaling } = await profile('locate', samples, 'source');
      for (const point of scaling.points) {
        assert.ok(point.vectorCopies <= point.size, `scanner copy regression at ${point.label}`);
      }
    }
    // Double just the payload. Doubling the entire argument with --linear
    // would measure many short literals, not growth inside a single one.
    for (const [shape, piece] of [['plain', 'aa'], ['spaces', 'a '], ['escapes', '\\"'], ['Unicode', '🌍;']]) {
      const samples = [32, 64, 128, 256, 512, 1024].map(n => ({
        label: `${shape} literal, ${2 * n} payload scalars`, args: ['"' + piece.repeat(n) + '"'],
      }));
      const { results } = await profile('locate', samples);
      for (const [i, { label, fuel }] of results.entries()) {
        if (i) assert.ok(fuel.phases.execution <= 2 * results[i - 1].fuel.phases.execution, `literal growth at ${label}`);
      }
    }
  }
  const parsed = await measure('arena', arena + expressions, widths.length);
  const laidOut = await measure('layout', layout + rows, heights.length * 2);
  // Allow small constant changes, but catch copying a growing prefix
  // (or moving it into an uncounted but fuel-consuming traversal).
  for (const n of widths) {
    const fuel = parsed.get(`parse ${n} siblings`);
    assert.ok(fuel.vectorCopies <= 4 * n, `parser copy regression at ${n}`);
    assert.ok(fuel.used <= 500 + 350 * n, `parser fuel regression at ${n}`);
  }
  for (const n of heights) {
    const fuel = laidOut.get(`layout ${n} continuations`);
    assert.ok(fuel.vectorCopies <= 5 * n, `layout copy regression at ${n}`);
    assert.ok(fuel.used <= 1000 + 190 * n, `layout fuel regression at ${n}`);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
