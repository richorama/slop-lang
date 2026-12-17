import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { buildFile, runExamples } from '../dist/src/build.js';
import { apply, compare, inspect, review } from '../dist/src/edit.js';
import { score } from './score.mjs';
import { score as scorePromotion } from './promotion/score.mjs';
import { seedPromotion, edits as promotions } from './promotion/controls.mjs';

const here = import.meta.dirname;
const original = path.resolve(here, '../examples/commerce');
const contract = path.join(here, 'premium.change');
const expression = path.join(here, 'premium.expr');
const tsFiles = ['checkout.mts', 'shipping.mts', 'pricing.mts'];
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v, 2);

async function prepare(language, dir, task) {
  await fs.mkdir(dir); // never merge with a previous trial
  const source = language === 'slop' ? original : path.join(here, 'typescript');
  const files = language === 'slop' ? ['slop.json', 'checkout.slop', 'shipping.slop', 'pricing.slop'] : tsFiles;
  for (const file of files) await fs.copyFile(path.join(source, file), path.join(dir, file));
  if (task === '002') await seed(language, dir, 'correct');
  await fs.copyFile(path.join(here, task === '002' ? 'promotion' : '', 'task.md'), path.join(dir, 'task.md'));
}

async function compile(language, dir, out) {
  if (language === 'slop') {
    const build = await buildFile(dir, out);
    if (!build.ok) throw new Error(json(build.diagnostics));
    const examples = await runExamples(dir);
    if (!examples.ok) throw new Error(json(examples.results));
  } else {
    await promisify(execFile)(path.resolve(here, '../node_modules/.bin/tsc'), [
      '--ignoreConfig', '--strict', '--noUncheckedIndexedAccess', '--target', 'ES2024', '--module', 'NodeNext',
      '--noEmitOnError', '--outDir', out, ...tsFiles,
    ], { cwd: dir });
  }
  async function load(name) {
    const mod = await import(pathToFileURL(path.join(out, `${name}.mjs`)).href);
    return language === 'slop' ? mod.slop : mod;
  }
  return { checkout: await load('checkout'), shipping: await load('shipping'), pricing: await load('pricing') };
}

// Exercise the same five public examples in both languages, even if the
// candidate removed the embedded examples from the slop-lang package.
async function publicExamples(language, { checkout, shipping, pricing }) {
  const order = { subtotal: 100n, discount: 101n, tax: 0n, premium: false, remote: false, blocked: false };
  assert.deepEqual(await pricing.discounted(order), language === 'slop' ? { tag: 'None' } : undefined);
  assert.deepEqual(await shipping.fee(true, false, false, 2500n), { tag: 'Ok', value: 299n });
  assert.deepEqual(await shipping.fee(false, true, false, 5000n), { tag: 'Ok', value: 250n });
  assert.deepEqual(await checkout.quote({ ...order, subtotal: 5100n, tax: 200n }),
    { tag: 'Ok', value: { net: 4999n, delivery: 499n, total: 5698n } });
  assert.deepEqual(await checkout.quote({ ...order, subtotal: 4000n, discount: 0n, premium: true, blocked: true }),
    { tag: 'Err', error: { tag: 'Blocked' } });
}

async function evaluate(language, dir, out, task, publicOnly = false, observations) {
  const app = await compile(language, dir, out);
  await publicExamples(language, app);
  const promotion = task === '002';
  if (promotion) {
    assert.deepEqual(await app.shipping.fee(true, false, false, 2999n), { tag: 'Ok', value: 299n });
    assert.deepEqual(await app.shipping.fee(true, true, false, 3000n), { tag: 'Ok', value: 250n });
  }
  const publicCount = promotion ? 7 : 5;
  if (publicOnly) return { ok: true, publicExamples: publicCount };
  const scorer = promotion ? scorePromotion : score;
  const report = await scorer(async order => {
    const result = await app.checkout.quote(order);
    observations?.push(result);
    return result;
  });
  return { ok: !report.missed && !report.regressions, publicExamples: publicCount, ...report };
}

async function replace(file, from, to) {
  const text = await fs.readFile(file, 'utf8');
  assert.equal(text.split(from).length, 2, `Expected one '${from}' in ${file}`);
  await fs.writeFile(file, text.replace(from, to));
}

async function seed(language, dir, edit) {
  if (edit === 'original') return;
  if (language === 'typescript') {
    const file = path.join(dir, 'shipping.mts');
    await replace(file, 'net >= 5000n', 'net >= 5000n || (premium && net >= 3000n)');
    if (edit === 'pre-discount') await replace(path.join(dir, 'checkout.mts'),
      'order.blocked, net)', 'order.blocked, order.premium ? order.subtotal : net)');
    if (edit === 'exclusive') await replace(file, 'net >= 3000n', 'net > 3000n');
    if (edit === 'waive surcharge') await replace(file, 'remote ?', 'remote && !(premium && net >= 3000n) ?');
  } else {
    const file = path.join(dir, 'shipping.slop');
    const { handle } = await inspect(file, 'fee');
    const result = await review(file, 'fee', handle, expression, '--generated', contract);
    assert.ok(result.approval);
    await apply(file, 'fee', handle, expression, '--generated', result.approval, contract);
    // Deliberately introduce defects into the disposable copy, not the approved expression.
    if (edit === 'pre-discount') {
      const caller = path.join(dir, 'checkout.slop');
      await replace(caller, '(field order :blocked) net', '(field order :blocked) (eligible order net)');
      await fs.appendFile(caller, `
defn eligible [order: Order, net: Int] -> Int ! pure
  body
    if field order :premium
      field order :subtotal
      net
`);
    }
    if (edit === 'exclusive') await replace(file, '>= net 3000', '> net 3000');
    if (edit === 'waive surcharge') await replace(file, 'if remote', 'if and remote (not (and premium (>= net 3000)))');
  }
}

async function reviewCheckout(base, dir, samples, request) {
  const application = await compare(base, dir, 'checkout.quote', samples, request);
  assert.equal(application.examples.after.length, 5);
  assert.equal(application.behaviour.counts.failure, 0);
  assert.ok(application.contract.clauses.every(c => c.checked > 0 && !c.errors));
  assert.equal(application.contract.ok, application.ok);
  return application;
}

async function smoke(tmp, task) {
  const rows = [];
  const promotion = task === '002';
  const base = promotion ? path.join(tmp, 'premium') : original;
  if (promotion) await prepare('slop', base, task);
  const controls = promotion ? promotions : ['original', 'exclusive', 'waive surcharge', 'pre-discount', 'correct'];
  const requests = promotion ? path.join(here, 'promotion') : here;
  const request = path.join(requests, 'checkout.change');
  const verdict = ok => ok ? 'pass' : 'fail';
  for (const edit of controls) {
    const pair = [];
    for (const language of ['typescript', 'slop']) {
      const dir = path.join(tmp, `${task}-${language}-${edit}`);
      await prepare(language, dir, task);
      if (promotion) await seedPromotion(language, dir, edit, replace);
      else await seed(language, dir, edit);
      const observations = [];
      const { ok, required, missed, preserved, regressions, firstFailure } =
        await evaluate(language, dir, `${dir}-out`, task, false, observations);
      assert.equal(observations.length, required + preserved);
      assert.equal(ok, edit === 'correct', json(firstFailure));
      if (edit === 'original') assert.ok(required > 0 && missed === required && !regressions);
      if (edit === 'exclusive') assert.ok(missed > 0 && missed < required && !regressions);
      if (edit === 'waive surcharge') assert.ok(regressions > 0 && missed > 0);
      if (edit === 'pre-discount') assert.ok(regressions > 0 && !missed);
      pair.push(observations);
      const review = promotion ? { generated: '-', named: '-' } : { local: '-', checkout: '-' };
      if (language === 'slop') {
        const generated = await reviewCheckout(base, dir, '--generated', request);
        if (promotion) {
          const named = await reviewCheckout(base, dir, path.join(requests, 'orders.json'), request);
          review.generated = verdict(generated.ok);
          review.named = verdict(named.ok);
          assert.equal(required, 260);
          assert.equal(preserved, 4156);
          assert.equal(generated.ok, ok || edit === 'uncapped', json(generated.contract));
          assert.equal(named.ok, ok, json(named.contract));
        } else {
          const report = await compare(path.join(original, 'shipping.slop'), path.join(dir, 'shipping.slop'),
            'fee', '--generated', contract);
          review.local = verdict(report.ok);
          review.checkout = verdict(generated.ok);
          assert.equal(report.ok, ok || edit === 'pre-discount');
          assert.equal(generated.ok, ok, json(generated.contract));
          if (edit === 'pre-discount') assert.ok(generated.contract.clauses[1].violations > 0);
        }
      }
      rows.push({ language, edit, required, missed, preserved, regressions, ...review, ok });
    }
    assert.deepEqual(pair[0], pair[1]);
  }
  console.log(`Commerce ${task} — paired controls; ok = independent score`);
  console.table(rows);
}

const args = process.argv.slice(2);
const task = args[0] === '--task' ? args.splice(0, 2)[1] : '001';
const [command = 'smoke', language, workspace, extra] = args;
const tmp = await fs.mkdtemp(path.join(tmpdir(), 'changebench-'));
try {
  if (!['001', '002'].includes(task)) throw new Error('Expected --task 001 or 002');
  if (command === 'smoke' && !language) await smoke(tmp, task);
  else if (['prepare', 'public', 'score'].includes(command) && ['slop', 'typescript'].includes(language) && workspace && !extra) {
    const dir = path.resolve(workspace);
    if (command === 'prepare') await prepare(language, dir, task);
    else {
      const result = await evaluate(language, dir, path.join(tmp, 'out'), task, command === 'public');
      console.log(json(result));
      if (!result.ok) process.exitCode = 1;
    }
  } else throw new Error('Usage: node changebench/run.mjs [--task 001|002] [smoke | prepare|public|score slop|typescript <dir>]');
} catch (error) {
  console.error(error.stdout || error);
  process.exitCode = 1;
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
