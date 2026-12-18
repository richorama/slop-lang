// Run from the repo root. Host responsibilities: files, invoking the trusted
// compiler, importing complete modules, and comparing evidence. No parsing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkLayout } from './layout.mjs';
import { checkForms } from './forms.mjs';
import { rebuild } from './rebuild.mjs';
import { checkArena } from './arena.mjs';
import { checkScanner } from './scanner.mjs';

const dir = await mkdtemp(join(tmpdir(), 'slop-bootstrap-'));
const cli = (...args) => execFileSync(process.execPath, ['dist/src/cli.js', ...args], { encoding: 'utf8' });
const load = async file => (await import(pathToFileURL(file).href)).slop;
async function reference(file, module) {
  const out = join(dir, module);
  cli('build', file, '--out-dir', out);
  return load(join(out, `${module}.mjs`));
}
async function generated(name, js) {
  assert.ok(!js.startsWith('ERROR:'), js.slice(0, 100));
  const path = join(dir, name + '.mjs');
  await writeFile(path, js, { flag: 'wx' });
  return load(path);
}

try {
  const source = await readFile('bootstrap/seed.slop', 'utf8');
  cli('test', 'bootstrap/seed.slop');
  const initial = await reference('bootstrap/seed.slop', 'seed');
  const first = await initial.compile(source);
  // Remove the reference build before loading the standalone Slop output.
  await rm(join(dir, 'seed'), { recursive: true });
  const one = await generated('one', first);
  const second = await one.compile(source);
  assert.equal(second, first, 'compiler generation 2 differs from generation 1');
  const two = await generated('two', second);
  const third = await two.compile(source);
  assert.equal(third, second, 'compiler generation 3 differs from generation 2');
  const three = await generated('three', third);
  console.log(`Fixed point: three identical generations, ${Buffer.byteLength(third)} bytes, SHA-256 ${createHash('sha256').update(third).digest('hex')}`);

  // Check the private compile path as well as the public location pass.
  const inspect = source.replace('export compile', 'export compile tokenize');
  assert.notEqual(inspect, source);
  const scanner = await generated('scanner', await three.compile(inspect));
  await checkScanner({ tokenize: scanner.tokenize, locate: three.locate, checkedLocate: initial.locate });

  cli('test', 'bootstrap');
  const checked = join(dir, 'checked');
  cli('build', 'bootstrap', '--out-dir', checked);
  const checkedLayout = await load(join(checked, 'layout.mjs'));
  await writeFile(join(dir, 'seed.mjs'), third);
  const layoutJs = three.compile(await readFile('bootstrap/layout.slop', 'utf8'));
  const { layout } = await generated('layout', layoutJs);
  await checkLayout({ locate: three.locate, layout, checkedLayout: checkedLayout.layout });

  const checkedArena = await load(join(checked, 'arena.mjs'));
  const arenaJs = three.compile(await readFile('bootstrap/arena.slop', 'utf8'));
  const arena = await generated('arena', arenaJs);
  await checkArena({ locate: three.locate, layout, parse: arena.parse, checkedParse: checkedArena.parse });

  const formsJs = three.compile(await readFile('bootstrap/forms.slop', 'utf8'));
  const parser = await generated('forms', formsJs);
  await checkForms({ locate: three.locate, layout, parser, checked: await load(join(checked, 'forms.mjs')) });

  const arithmetic = await readFile('examples/arithmetic.slop', 'utf8');
  // Exercise the original depth failure through the bounded compiler, not
  // just the standalone generations (which have no Slop resource counters).
  const literal = 'a'.repeat(300);
  const long = `module long
export message

defn message [] -> String ! pure
  id "018f0000-0000-7000-8000-000000000924"
  body
    "${literal}"
`;
  const longJs = await initial.compile(long);
  assert.equal(await three.compile(long), longJs);
  assert.equal((await generated('long', longJs)).message(), literal);
  const calc = await generated('calc', await three.compile(arithmetic));
  assert.equal(await calc.double(9007199254740993n), 18014398509481986n);
  assert.throws(() => calc.double(0n), /C_REQUIRES/);
  const broken = arithmetic.replace('    * value 2', '    + value 2');
  assert.notEqual(broken, arithmetic);
  const buggy = await generated('buggy', await three.compile(broken));
  assert.throws(() => buggy.double(7n), /C_ENSURES/);
  console.log('Arithmetic: exact large integers and both contract failures verified');

  cli('test', 'bootstrap/probe.slop');
  const expected = await reference('bootstrap/probe.slop', 'probe');
  const probe = await readFile('bootstrap/probe.slop', 'utf8');
  const actual = await generated('probe-output', await three.compile(probe));
  const compare = async (name, ...args) => assert.deepEqual(await actual[name](...args), await expected[name](...args), name);
  for (const n of [-3n, 0n, 2999n, 3000n, 3001n, 9007199254740993n]) {
    await compare('outcome', n);
    for (const premium of [false, true]) await compare('rate', n, premium);
  }
  for (const s of ['', 'a', 'a🌍b', 'a; ', '🌍🍐']) await compare('describe', s);
  for (const n of [0n, 1n, 12n]) await compare('sum-down', n);
  for (const ns of [[], [-1n, 2n, 3n], [8n, 0n, 12n]]) await compare('combine', ns);
  // A comma inside an erased type must not emit an extra JS parameter.
  await compare('offset', [], 42n);
  for (const b of [-3n, 0n, 2n]) await compare('quotient', 9007199254740995n, b);
  console.log('Differential checks: records, branches, strings, recursion and vector functions agree with TypeScript compiler');

  // Negative control: change the compiler, not the program. Its output must
  // now implement multiplication as addition, including in the postcondition.
  const mutant = source.replace('case = op "*"\n        "*"', 'case = op "*"\n        "+"');
  assert.notEqual(mutant, source);
  const altered = await generated('altered', await three.compile(mutant));
  const experiment = await generated('experiment', await altered.compile(arithmetic));
  assert.equal(await calc.double(7n), 14n);
  assert.equal(await experiment.double(7n), 9n);
  console.log('Negative control: changed code generator turns double(7) from 14 into 9');
  await rebuild(dir, three, process.argv.includes("--emit"));
  if (process.argv.includes('--emit')) {
    await writeFile('dist/seed.mjs', third);
    await writeFile('dist/layout.mjs', layoutJs);
    await writeFile('dist/arena.mjs', arenaJs);
    await writeFile('dist/forms.mjs', formsJs);
    console.log('Wrote standalone compiler, layout and parser: dist/seed.mjs, dist/layout.mjs, dist/arena.mjs, dist/forms.mjs');
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
