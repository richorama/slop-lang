// Paired maintenance mistakes, not a throughput or agent productivity test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { checkSource, COMPILER_VERSION } from '../dist/src/build.js';
import { loadExecutable } from '../dist/src/execute.js';
import { generateSamples } from '../dist/src/generate-samples.js';
import { inspect } from '../dist/src/edit.js';
import { parseSamples, reviewJson } from '../dist/src/behaviour.js';

const read = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
const ts = await read('bench/banking.mts');
const slop = await read('examples/banking.slop');
const probes = parseSamples(await read('examples/transfers.json')).map(s => s.args);
const account = (id, pence) => ({ id, pence });
const examples = [
  [account('A', 1000n), account('B', 250n), 300n],
  [account('A', 100n), account('B', 250n), 101n],
];
// Separate scoring grid: never used to decide whether a visible check flags an edit.
const grid = [];
const balances = [-1n, 0n, 1n, 2n, 5n];
for (const p of balances) {
  const a = account('A', p);
  for (const b of [a, ...balances.map(q => account('B', q))]) {
    for (const amount of [-1n, 0n, 1n, 2n, 3n, 5n, 6n]) grid.push([a, b, amount]);
  }
}

function edit(source, from, to) {
  assert.equal(source.split(from).length, 2, `Expected one occurrence of ${from}`);
  return source.replace(from, () => to);
}
function row(source, name) {
  const lines = source.split('\n').filter(l => l.startsWith(`    ${name}: () =>`) ||
    l.startsWith(`  reject TransferError.${name} when`));
  assert.equal(lines.length, 1, `Expected one rule for ${name}`);
  return lines[0] + '\n';
}
const omit = name => source => edit(source, row(source, name), '');
const swap = (first, second) => source => {
  const a = row(source, first), b = row(source, second);
  return source.replace(a, 'PLACEHOLDER').replace(b, a).replace('PLACEHOLDER', b);
};
const pair = (a, b, c, d) => (source, isSlop) => isSlop ? edit(source, c, d) : edit(source, a, b);
const credit = (tsExpr, slopExpr) => pair('pence: destination.pence + amount', `pence: ${tsExpr}`,
  ':pence (+ (field destination :pence) amount)', `:pence ${slopExpr}`);
const debit = (tsExpr, slopExpr) => pair('pence: source.pence - amount', `pence: ${tsExpr}`,
  ':pence (- (field source :pence) amount)', `:pence ${slopExpr}`);
const amount = (tsExpr, slopExpr) => pair('amount <= 0n', tsExpr, '<= amount 0', slopExpr);
const funds = (tsExpr, slopExpr) => pair('source.pence < amount', tsExpr, '< (field source :pence) amount', slopExpr);
const balance = (tsExpr, slopExpr) => pair('source.pence < 0n || destination.pence < 0n', tsExpr,
  'or (< (field source :pence) 0) (< (field destination :pence) 0)', slopExpr);
const skipCredit = (tsExpr, slopExpr) => pair('destination: { ...destination,',
  `destination: ${tsExpr} ? destination : { ...destination,`, ':destination (with destination',
  `:destination
        if ${slopExpr}
          destination
          (with destination`);
const defects = [
  ['omit identity guard', omit('SameAccount')],
  ['omit balance guard', omit('InvalidBalance')],
  ['swap error priority', swap('SameAccount', 'InsufficientFunds')],
  ['allow zero', pair('amount <= 0n', 'amount < 0n', '<= amount 0', '< amount 0')],
  ['reject unit amount', pair('amount <= 0n', 'amount <= 1n', '<= amount 0', '<= amount 1')],
  ['reject exact funds', pair('source.pence < amount', 'source.pence <= amount',
    '< (field source :pence) amount', '<= (field source :pence) amount')],
  ['require both negative', pair('0n || destination', '0n && destination', 'when or', 'when and')],
  ['allow negative amount', pair('amount <= 0n', 'amount === 0n', '<= amount 0', '= amount 0')],
  ['add to source', pair('pence: source.pence - amount', 'pence: source.pence + amount',
    ':pence (- (field source :pence) amount)', ':pence (+ (field source :pence) amount)')],
  ['subtract credit', credit('destination.pence - amount', '(- (field destination :pence) amount)')],
  ['copy wrong identity', pair('...destination,', '...source,', 'with destination', 'with source')],
  ['omit credit at three', skipCredit('amount === 3n', '= amount 3')],
  // Other omissions and transpositions in the ordered policy.
  ['omit amount guard', omit('InvalidAmount')],
  ['omit funds guard', omit('InsufficientFunds')],
  ['swap amount/balance', swap('InvalidAmount', 'InvalidBalance')],
  ['swap amount/identity', swap('InvalidAmount', 'SameAccount')],
  ['swap amount/funds', swap('InvalidAmount', 'InsufficientFunds')],
  ['swap balance/identity', swap('InvalidBalance', 'SameAccount')],
  ['swap balance/funds', swap('InvalidBalance', 'InsufficientFunds')],
  // Operator, threshold and operand mistakes.
  ['invert amount', amount('amount > 0n', '> amount 0')],
  ['amount checks source', amount('source.pence <= 0n', '<= (field source :pence) 0')],
  ['amount checks destination', amount('destination.pence <= 0n', '<= (field destination :pence) 0')],
  ['allow debt of one', balance('source.pence < -1n || destination.pence < -1n',
    'or (< (field source :pence) -1) (< (field destination :pence) -1)')],
  ['reject zero source', balance('source.pence <= 0n || destination.pence < 0n',
    'or (<= (field source :pence) 0) (< (field destination :pence) 0)')],
  ['reject zero destination', balance('source.pence < 0n || destination.pence <= 0n',
    'or (< (field source :pence) 0) (<= (field destination :pence) 0)')],
  ['check only source', balance('source.pence < 0n', '< (field source :pence) 0')],
  ['check only destination', balance('destination.pence < 0n', '< (field destination :pence) 0')],
  ['check combined balance', balance('source.pence + destination.pence < 0n',
    '< (+ (field source :pence) (field destination :pence)) 0')],
  ['invert identity', pair('source.id === destination.id', 'source.id !== destination.id',
    '= (field source :id) (field destination :id)', '!= (field source :id) (field destination :id)')],
  ['compare balances not ids', pair('source.id === destination.id', 'source.pence === destination.pence',
    '= (field source :id) (field destination :id)', '= (field source :pence) (field destination :pence)')],
  ['check destination funds', funds('destination.pence < amount', '< (field destination :pence) amount')],
  ['invert funds', funds('source.pence > amount', '> (field source :pence) amount')],
  ['allow overdraft of one', funds('source.pence + 1n < amount', '< (+ (field source :pence) 1) amount')],
  ['check combined funds', funds('source.pence + destination.pence < amount',
    '< (+ (field source :pence) (field destination :pence)) amount')],
  // Success computation mistakes, including partial and data-dependent failures.
  ['omit debit', debit('source.pence', '(field source :pence)')],
  ['swap subtraction', debit('amount - source.pence', '(- amount (field source :pence))')],
  ['wrong starting debit', debit('destination.pence - amount', '(- (field destination :pence) amount)')],
  ['extra fee', debit('source.pence - amount - 1n', '(- (- (field source :pence) amount) 1)')],
  ['copy wrong source id', pair('...source,', '...destination,', 'with source', 'with destination')],
  ['omit credit', credit('destination.pence', '(field destination :pence)')],
  ['replace credit', credit('amount', 'amount')],
  ['wrong starting credit', credit('source.pence + amount', '(+ (field source :pence) amount)')],
  ['double credit', credit('destination.pence + 2n * amount', '(+ (field destination :pence) (* 2 amount))')],
  ['skip on exact funds', skipCredit('source.pence === amount', '= (field source :pence) amount')],
  ['skip on empty target', skipCredit('destination.pence === 0n', '= (field destination :pence) 0')],
  ['skip at minimum', skipCredit('amount <= 1n', '<= amount 1')],
  ['skip on equal balances', skipCredit('destination.pence === source.pence',
    '= (field destination :pence) (field source :pence)')],
  ['skip on remainder of one', skipCredit('source.pence - amount === 1n', '= (- (field source :pence) amount) 1')],
  ['skip on total of six', skipCredit('destination.pence + amount === 6n', '= (+ (field destination :pence) amount) 6')],
  ['skip on half balance', skipCredit('source.pence === 2n * amount', '= (field source :pence) (* 2 amount)')],
];
const controls = [
  ['commute addition', credit('amount + destination.pence', '(+ amount (field destination :pence))')],
  ['equivalent integer guard', pair('amount <= 0n', 'amount < 1n', '<= amount 0', '< amount 1')],
];

// Expand the same ordered rules to conventional branches before running tsc.
// Both TS variants keep the same payload type and runtime postcondition.
function branches(source) {
  const rules = [...source.matchAll(/^    (\w+): \(\) => (.+),$/gm)];
  assert.ok(rules.length >= 3);
  const body = rules.map(([, name, expr]) => `  if (${expr}) return "${name}";`).join('\n');
  const expanded = source.replace(/  const rules = \{[\s\S]*?\.find\(key => rules\[key\]\(\)\);/, body);
  assert.notEqual(expanded, source, 'Branch expansion failed');
  return expanded;
}

const tsc = resolve('node_modules/.bin/tsc');
async function compileTS(dir, id, source) {
  await writeFile(join(dir, `${id}.mts`), source);
  const result = spawnSync(tsc, ['--ignoreConfig', '--strict', '--noEmitOnError', '--target', 'es2024',
    '--module', 'nodenext', '--skipLibCheck', `${id}.mts`], { cwd: dir, encoding: 'utf8' });
  if (result.status !== 0) {
    // Do not score unrelated compiler or fixture failures as detected mutations.
    if (result.status === 1 && /TS(2741|1360):.*is missing/.test(result.stdout) &&
        [...result.stdout.matchAll(/error TS(\d+):/g)].every(([, code]) => ['2741', '1360', '7053'].includes(code))) return null;
    throw result.error ?? new Error(result.stdout + result.stderr);
  }
  const { transfer } = await import(pathToFileURL(join(dir, `${id}.mjs`)).href);
  const policy = source.match(/function decide[\s\S]*?\n\}/)[0];
  return { transfer, policy };
}

async function compileSlop(dir, id, source) {
  const file = join(dir, `${id}.slop`);
  const result = checkSource(file, Buffer.from(source));
  if (!result.ok) {
    assert.match(JSON.stringify(result.diagnostics), /Missing rejection/);
    assert.ok(result.diagnostics.every(d => d.code === 'E_MATCH'));
    return null;
  }
  await writeFile(file, source);
  const policy = (await inspect(file, 'transfer')).fingerprint;
  const { slop } = await loadExecutable(result.ir, result.lineIndex);
  const fn = result.ir.functions.find(f => f.name === 'transfer');
  return { transfer: slop.transfer, policy, ir: result.ir, fn };
}

async function evaluate(program, inputs) {
  const values = [];
  for (const args of inputs) {
    try {
      values.push(await program.transfer(...args));
    } catch (e) {
      if (e.code !== 'C_ENSURES' && e.message !== 'C_ENSURES') throw e;
      values.push('C_ENSURES');
    }
  }
  return values;
}

async function run(dir) {
  const workflows = ['TS branches', 'TS table', 'slop-lang'];
  const rows = [];
  const budget = 64;
  const fixed = [...examples, ...probes, ...grid];
  let baseline;
  for (const [name, mutate] of [['original', s => s], ...defects, ...controls]) {
    const id = baseline ? `case${rows.length}` : 'original';
    const typed = mutate(ts, false);
    const programs = [await compileTS(dir, id + 'a', branches(typed)), await compileTS(dir, id + 'b', typed),
      await compileSlop(dir, id, mutate(slop, true))];
    // Cross-feed identical rows, including to both TS programs. If a missing
    // rule prevents checking the candidate, fall back to the original IR.
    if (!baseline) assert.ok(programs.every(Boolean), 'Original must compile for every workflow');
    const target = programs[2] ?? baseline.programs[2];
    const strategies = ['generic', 'guided', 'relations'];
    const inputs = [...fixed];
    for (const strategy of strategies) {
      const rows = generateSamples(target.ir, target.fn, budget, [target.fn], strategy);
      assert.equal(rows.length, budget);
      inputs.push(...rows.map(s => s.args));
    }
    const values = await Promise.all(programs.map(p => p && evaluate(p, inputs)));
    const reference = values[0];
    assert.ok(reference, `Branch control must compile: ${name}`);
    for (const actual of values) {
      if (actual) assert.deepEqual(actual, reference, `Unpaired behaviour: ${name}`);
    }
    if (!baseline) {
      assert.ok(programs.every(Boolean) && !reference.includes('C_ENSURES'));
      baseline = { programs };
      continue;
    }
    // Evaluate the original on this candidate's inputs, NOT the original's
    // literal pool. Check the oracle agrees across all three implementations.
    const originals = await Promise.all(baseline.programs.map(p => evaluate(p, inputs)));
    for (const other of originals) assert.deepEqual(other, originals[0]);
    const original = originals[0];
    const scoringStart = examples.length + probes.length;
    const outcomes = reference.slice(scoringStart, fixed.length);
    const changed = outcomes.filter((v, i) => !isDeepStrictEqual(v, original[scoringStart + i])).length;
    const defect = rows.length < defects.length;
    assert.equal(changed > 0, defect, `Grid did not confirm classification of ${name}`);
    const firstHit = offset => reference.slice(offset, offset + budget)
      .findIndex((v, i) => !isDeepStrictEqual(v, original[offset + i])) + 1;
    const hits = Object.fromEntries(strategies.map((s, i) => [s, firstHit(fixed.length + i * budget)]));
    if (!defect) assert.ok(Object.values(hits).every(hit => hit === 0));
    const stages = programs.map((program, i) => {
      if (!program) return 'static';
      const visible = values[i].slice(0, scoringStart);
      const first = visible.findIndex((v, j) => !isDeepStrictEqual(v, original[j]));
      if (!defect) assert.equal(first, -1);
      if (first >= 0) return first < examples.length ? 'example' : 'probe';
      if (program.policy !== baseline.programs[i].policy) return 'policy';
      return defect ? 'miss' : 'clear';
    });
    const manual = reference.slice(examples.length, scoringStart)
      .some((v, i) => !isDeepStrictEqual(v, original[examples.length + i]));
    rows.push({ name, defect, stages, changed, manual, ...hits, signature: reviewJson(outcomes) });
  }
  console.log(`Node ${process.version}, TypeScript ${spawnSync(tsc, ['-v'], {encoding:'utf8'}).stdout.trim()}, slop-lang ${COMPILER_VERSION}`);
  console.log(`${defects.length} defects, ${controls.length} equivalent controls, ${examples.length} examples, ${probes.length} probes, ${grid.length} scoring inputs`);
  console.log(`${new Set(rows.filter(r => r.defect).map(r => r.signature)).size} distinct faulty outcome vectors on the scoring grid`);
  console.table(rows.map(r => ({ edit: r.name, ...Object.fromEntries(workflows.map((w,i) => [w, r.stages[i]])), 'grid changes': r.changed, 'generic #': r.generic || '-', 'guided #': r.guided || '-', 'relations #': r.relations || '-' })));
  const stages = ['static', 'example', 'probe', 'policy'];
  const score = (i, n, defect) => rows.filter(r => r.defect === defect && stages.slice(0,n).includes(r.stages[i])).length;
  console.log('Cumulative flags, not automatic rejections:');
  const augmented = (i, key) => rows.filter(r => r.defect && (r.stages[i] !== 'miss' || r[key])).length;
  console.table(workflows.map((workflow, i) => ({ workflow, static: score(i,1,true), '+ examples': score(i,2,true),
    '+ probes': score(i,3,true), '+ policy': score(i,4,true), 'then generic': augmented(i,'generic'), 'or guided': augmented(i,'guided'), 'or relations': augmented(i,'relations'), 'controls flagged': score(i,4,false) })));
  console.log('Input-only detection on runnable TS branches (no policy or static flags):');
  console.table([probes.length, budget].map(n => ({ inputs: n,
    manual: n === probes.length ? rows.filter(r => r.manual).length : '-',
    generic: rows.filter(r => r.generic && r.generic <= n).length,
    guided: rows.filter(r => r.guided && r.guided <= n).length,
    relations: rows.filter(r => r.relations && r.relations <= n).length })));
}
const dir = await mkdtemp(join(tmpdir(), 'slop-bench-'));
try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
