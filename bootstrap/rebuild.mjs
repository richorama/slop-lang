// Only supply source strings and sibling file names. The reference parser is
// used independently to ensure examples aren't silently dropped or reordered.
import assert from 'node:assert/strict';
import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkProject } from '../dist/src/build.js';
import { parseSource } from '../dist/src/parser.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';

async function writeModules(dir, modules) {
  await mkdir(dir, { recursive: true });
  for (const [name, js] of modules) await writeFile(join(dir, `${name}.mjs`), js);
}

function compile(compiler, sources) {
  const batch = compiler['compile-package']([...sources.values()]);
  const { error, declaration, byte } = batch.issue;
  const name = [...sources.keys()][Number(batch.index)];
  assert.equal(error, '', `${name}.${declaration} at ${byte}: ${error}`);
  assert.deepEqual(batch.names, [...sources.keys()]);
  assert.equal(batch.code.length, sources.size);
  return new Map(batch.names.map((name, i) => [name, batch.code[i]]));
}

// Each edit is valid syntax. Check that the reference rejects it and the
// self-host reports the affected module without emitting even earlier files.
async function negativeChecks(dir, compiler, sources, modules) {
  const edits = {
    seed: ['+ c.end-byte (string-utf8-length raw)', '+ c.end-byte raw'],
    layout: [':parent (parent ids)', ':parent false'],
    arena: ['resume d.id [d, wrapper]', 'resume d.id [d, true]'],
    forms: ['inline pieces.tail', 'inline pieces.missing'],
    target: ['emit tree.nodes root', 'emit tree.nodes'],
    backend: ['render f.expr []', 'render f.expr [1]'],
    compiler: ['layout (locate text)', 'layout (missing text)'],
    types: ['= a b', '= a false'],
    symbols: ['lookup s b.name', 'lookup s b.keys'],
    calls: ['case = op "map"', 'case op'],
    infer: ['case None\n        get xs -1', ''],
    check: ['visit inner xs (child xs arm 0)', 'visit inner xs false'],
  };
  const names = Object.keys(modules);
  assert.deepEqual(Object.keys(edits).sort(), [...names].sort());
  const fixture = join(dir, 'mutations');
  await mkdir(fixture);
  await writeFile(join(fixture, 'slop.json'), JSON.stringify({ language: '0.5', modules }));
  for (const name of names) await writeFile(join(fixture, modules[name]), sources.get(name));
  for (const [i, name] of names.entries()) {
    const source = sources.get(name);
    const changed = source.replace(...edits[name]);
    assert.notEqual(changed, source, name);
    const path = join(fixture, modules[name]);
    await writeFile(path, changed);
    const ref = await checkProject(fixture);
    await writeFile(path, source);
    assert.equal(ref.ok, false, name);
    const result = compiler['compile-package'](names.map(n => n === name ? changed : sources.get(n)));
    assert.equal(result.index, BigInt(i), name);
    assert.deepEqual(result.code, [], name);
    assert.deepEqual(result.names, [], name);
    assert.ok(['E_NAME', 'E_TYPE', 'E_ARITY', 'E_MATCH'].includes(result.issue.error), `${name}: ${result.issue.error}`);
    assert.ok(ref.diagnostics.some(d => d.code === result.issue.error), `${name}: ${result.issue.error} vs ${ref.diagnostics.map(d => d.code)}`);
  }
  const mod = (name, other) => `module ${name}\nuse ${other} [g${other}]\nexport g${name}\ndefn g${name} [] -> Int ! pure\n  body\n    1`;
  for (const texts of [['module x', 'module x'], [mod('a', 'b')], [mod('a', 'b'), mod('b', 'a')]]) {
    const result = compiler['compile-package'](texts);
    assert.equal(result.issue.error, 'E_NAME');
    assert.deepEqual(result.code, []);
  }
  console.log(`Checker: ${names.length} compiler mutations rejected, plus duplicate, missing and cyclic modules`);
}

export async function rebuild(dir, seed, emit) {
  const sources = new Map(), labels = new Map();
  for await (const file of glob(['bootstrap/*.slop', 'examples/**/*.slop', 'tools/*.slop'])) {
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
    const output = compile(compiler, sources);
    if (previous) {
      for (const [name, js] of output) assert.equal(js, previous.get(name), `${name}: generation ${generation} differs`);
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
  await negativeChecks(dir, compiler, sources, modules);
  const self = new Map(Object.keys(modules).reverse().map(name => [name, sources.get(name)]));
  // Exclude all example modules and reverse the manifest traversal. Neither
  // the input ordering nor unrelated sources should affect emitted bytes.
  for (const [name, js] of compile(compiler, self)) assert.equal(js, previous.get(name), name);
  await writeModules(altered, compile(compiler, self.set('target', mutated)));
  const { slop: mutant } = await load(altered, 'compiler');
  await writeModules(altered, new Map([['experiment', mutant.compile(sources.get('arithmetic'))]]));
  assert.equal((await load(altered, 'experiment')).slop.double(7n), 9n);
  console.log('Self-host: identical bytes, contract failures and independent backend mutation verified');
  if (emit) {
    await writeModules('dist/selfhost', new Map(Object.keys(modules).map(name => [name, previous.get(name)])));
    console.log('Wrote self-hosted compiler: dist/selfhost/compiler.mjs');
  }
}
