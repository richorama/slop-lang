// Exercise the actual static build, including its portable compiler imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { library } from '../dist/site/library.js';
import { run } from '../dist/site/run.js';
import { compare } from '../dist/src/edit.js';

// Node has no blob module imports. Use a data URL with the same runtime.
const runtime = new URL('../dist/site/slop-runtime.mjs', import.meta.url).href;
function load(mjs) {
  const js = mjs.replace('"./slop-runtime.mjs"', JSON.stringify(runtime));
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
}
const { challenge, lessons, apps } = library;

test('playground: include the whole exercise paragraph without terminal-only notes', async () => {
  const tutorial = await readFile('learn.md', 'utf8');
  const prompts = tutorial.split(/\r?\n\r?\n/).filter(p => p.startsWith('**Try:** '));
  assert.deepEqual(lessons.map(l => l.prompt), prompts.map(p => p.slice('**Try:** '.length).replace(/\r?\n/g, ' ')));
});

for (const item of [...lessons, ...apps]) {
  test(`playground: ${item.title}`, async () => {
    const data = await run(item, item.source, item.fields?.map(([, v]) => String(v)), load);
    assert.ok(data.examples?.length, JSON.stringify(data.diagnostics));
    assert.ok(data.examples.every(e => e.outcome === 'pass'));
    assert.equal(data.error, undefined);
    if (item.fn) {
      assert.equal(data.value.tag, 'Ok');
      assert.match(data.dts, /SlopModuleFacade/);
    }
  });
}

test('playground: browser and CLI agree on missing, overbroad, off-by-one, policy and corrected edits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'slop-playground-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'delivery.slop');
  for (const [source, expected] of [
    [challenge.source, false],
    [challenge.source.replace('5000', '3000'), false],
    [challenge.fixed.replace('>= subtotal 3000', '> subtotal 3000'), false],
    [challenge.fixed.replace('< subtotal 0', '<= subtotal 0'), false],
    [challenge.fixed, true],
  ]) {
    await writeFile(candidate, source);
    const cli = await compare('examples/delivery.slop', candidate, 'fee', '--generated', 'examples/premium.change');
    const { review, examples } = await run(challenge, source, [], load);
    assert.ok(examples.every(e => e.outcome === 'pass'));
    assert.equal(review.ok, expected);
    const { digest, ...contract } = cli.contract;
    assert.deepEqual(review, { ...contract, sampled: cli.behaviour.sampled, counts: cli.behaviour.counts });
  }
});

test('playground: report bad source, incompatible edits, invalid input and ordinary business rejection separately', async () => {
  const source = challenge.source.replace('499', '"bad"');
  const broken = await run(challenge, source, [], load);
  assert.ok(broken.diagnostics.some(d => d.code === 'E_TYPE' && d.span.startLine === 14));
  assert.equal(broken.mjs, undefined);
  const changed = await run(challenge, challenge.fixed.replace('module delivery', 'module renamed'), [], load);
  assert.match(changed.error, /signature/);
  const split = apps.find(item => item.id === 'split');
  const badInput = await run(split, split.source, ['10.5', '1'], load);
  assert.match(badInput.error, /whole number/);
  const empty = await run(split, split.source, ['1000', '0'], load);
  assert.equal(empty.value.error.tag, 'EmptyTable');
});

test('playground and CLI agree on one-level flatten and clamped slices', async t => {
  const source = `module batches
example "saved inputs"
  let batches = [[1], [], [2, 2], [3]]
    let page = vec-slice batches -1 3
      and (= (vec-flatten page) [1, 2, 2]) (= page [[1], [], [2, 2]]) (= (vec-flatten batches) [1, 2, 2, 3])
`;
  const dir = await mkdtemp(join(tmpdir(), 'slop-batches-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'batches.slop');
  await writeFile(file, source);
  const { runExamples } = await import('../dist/src/build.js');
  const cli = await runExamples(file);
  assert.ok(cli.ok, JSON.stringify(cli.diagnostics));
  const browser = await run({}, source, [], load);
  assert.deepEqual(browser.examples, cli.results);
});

test('budget challenge: CLI and browser distinguish two correct implementations by example cost', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'slop-budget-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'delivery.slop');
  const { budget } = library;
  for (const [source, expected] of [[budget.source, false], [budget.fixed, true]]) {
    await writeFile(candidate, source);
    const cli = await compare('examples/delivery.slop', candidate, 'fee', '--generated', 'examples/premium-budget.change');
    const { review, examples } = await run(budget, source, [], load);
    assert.ok(examples.every(e => e.outcome === 'pass'));
    assert.ok(review.clauses.every(c => c.status === 'passed'));
    assert.equal(review.costs.ok, expected);
    assert.equal(review.ok, expected);
    const { digest, ...contract } = cli.contract;
    assert.deepEqual(review, { ...contract, sampled: cli.behaviour.sampled, counts: cli.behaviour.counts });
  }
});

test('doubling challenge: browser and CLI check both values and scaling on identical pages', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'slop-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'pages.slop');
  const { scaling } = library;
  for (const [source, correct, linear] of [
    [scaling.source, true, false],
    [scaling.fixed.replace('vec-flatten pages', '[1, 2, 3]'), false, true],
    [scaling.fixed, true, true],
  ]) {
    await writeFile(candidate, source);
    const cli = await compare('examples/pages.slop', candidate, 'collect', 'examples/pages.json', 'examples/pages.change');
    const { review, examples, error } = await run(scaling, source, [], load);
    assert.equal(error, undefined);
    assert.ok(examples.every(e => e.outcome === 'pass'));
    assert.equal(review.clauses[0].status === 'passed', correct);
    assert.equal(review.scaling.ok, linear);
    assert.equal(review.scaling.points[1].growth?.line, linear ? undefined : 6);
    assert.equal(review.scaling.suggestion?.expression, linear ? undefined : 'vec-flatten pages');
    assert.equal(review.ok, correct && linear);
    const { digest, ...contract } = cli.contract;
    assert.deepEqual(review, { ...contract, sampled: cli.behaviour.sampled, counts: cli.behaviour.counts });
  }
});

test('playground: worker formats a draft with the CLI rules without running or checking it', async t => {
  const { formatSource } = await import('../dist/src/format.js');
  let reply;
  globalThis.self = { postMessage(data) { reply = data; } };
  t.after(() => { delete globalThis.self; });
  await import('../dist/site/worker.js');
  const format = async source => {
    reply = undefined;
    await self.onmessage({ data: { id: challenge.id, action: 'format', source } });
    return reply;
  };
  const draft = 'module   draft\nexample  "oops"\n  missing-name';
  const result = await format(draft);
  assert.deepEqual(result, await formatSource('editor.slop', Buffer.from(draft)));
  assert.equal(result.source, 'module draft\nexample "oops"\n  missing-name\n');
  assert.equal((await format(result.source)).changed, false);
  const broken = await format('module draft\n  [');
  assert.equal(broken.ok, false);
  assert.equal(broken.source, undefined);
  assert.equal(broken.diagnostics[0].code, 'E_SYNTAX');
});
