// Only supply source strings and sibling file names. The reference parser is
// used independently to ensure examples aren't silently dropped or reordered.
import assert from 'node:assert/strict';
import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSource } from '../dist/src/parser.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

async function writeModules(dir, modules) {
  await mkdir(dir, { recursive: true });
  for (const [name, js] of modules) await writeFile(join(dir, `${name}.mjs`), js);
}

export async function rebuild(dir, seed, emit) {
  const sources = new Map(), labels = new Map();
  for await (const file of glob(['bootstrap/*.slop', 'examples/**/*.slop'])) {
    const name = basename(file, '.slop');
    assert.ok(!sources.has(name), `duplicate fixture basename: ${file}`);
    const source = await readFile(file, 'utf8');
    sources.set(name, source);
    const ref = parseSource(file, Buffer.from(source), DEFAULT_PROFILE);
    assert.deepEqual(ref.diagnostics, [], file);
    labels.set(name, ref.cst.declarations.filter(d => d.kind === 'ExampleDecl').map(d => d.label));
  }
  const { modules } = JSON.parse(await readFile('bootstrap/slop.json', 'utf8'));
  const load = (folder, name) => import(pathToFileURL(join(folder, `${name}.mjs`)).href);
  // The seed (generation zero) builds just the compiler, not the examples.
  let folder = join(dir, 'generation-0');
  const zero = new Map();
  for (const name of Object.keys(modules)) {
    const js = seed.compile(sources.get(name));
    assert.ok(!js.startsWith('ERROR:'), `${name}: ${js.slice(0, 100)}`);
    zero.set(name, js);
  }
  await writeModules(folder, zero);
  let previous;
  for (let generation = 1; generation <= 3; generation++) {
    const { slop: compiler } = await load(folder, 'compiler');
    const output = new Map();
    for (const [name, source] of sources) {
      const js = compiler.compile(source);
      assert.ok(!js.startsWith('ERROR:'), `${name}: ${js.slice(0, 100)}`);
      if (previous) assert.equal(js, previous.get(name), `${name}: generation ${generation} differs`);
      output.set(name, js);
    }
    folder = join(dir, `generation-${generation}`);
    await writeModules(folder, output);
    let passed = 0;
    for (const [name, expected] of labels) {
      const { examples } = await load(folder, name);
      assert.deepEqual(examples.map(e => e.label), expected, `${name}: examples`);
      for (const e of examples) {
        assert.equal(e.run(), true, `${name}: ${e.label}`);
        passed++;
      }
    }
    console.log(`Self-host ${generation}: ${Object.keys(modules).length} compiler modules, ${output.size}/${sources.size} sources, ${passed} examples passed`);
    previous = output;
  }
  const { slop: compiler } = await load(folder, 'compiler');
  const { slop: arithmetic } = await load(folder, 'arithmetic');
  assert.equal(arithmetic.double(9007199254740993n), 18014398509481986n);
  assert.throws(() => arithmetic.double(0n), /C_REQUIRES/);
  const broken = sources.get('arithmetic').replace('    * value 2', '    + value 2');
  await writeModules(folder, new Map([['broken', compiler.compile(broken)]]));
  const { slop: buggy } = await load(folder, 'broken');
  assert.throws(() => buggy.double(7n), /C_ENSURES/);
  // The seed emitter is not the new emitter. Change only target.slop and
  // verify the rebuilt compiler actually uses that pass, not seed.compile.
  const mutated = sources.get('target').replace('      case or (= op "+")', '      case = op "*"\n        "+"\n      case or (= op "+")');
  assert.notEqual(mutated, sources.get('target'));
  const altered = join(dir, 'altered');
  await writeModules(altered, new Map(previous).set('target', compiler.compile(mutated)));
  const { slop: mutant } = await load(altered, 'compiler');
  await writeModules(altered, new Map([['experiment', mutant.compile(sources.get('arithmetic'))]]));
  assert.equal((await load(altered, 'experiment')).slop.double(7n), 9n);
  console.log('Self-host: identical bytes, contract failures and independent backend mutation verified');
  if (emit) {
    await writeModules('dist/selfhost', new Map(Object.keys(modules).map(name => [name, previous.get(name)])));
    console.log('Wrote self-hosted compiler: dist/selfhost/compiler.mjs');
  }
}
