import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { apply, compare, inspect, review } from "../src/edit.js";
import { profileInvocations } from "../src/invocations.js";
import { InvocationTrace } from "../src/outcomes.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "slop-scaling-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "pages.slop");
  await copyFile("examples/pages.slop", file);
  return { dir, file, cases: join(dir, "cases.json"), change: join(dir, "pages.change") };
}

const samples = "examples/pages.json", request = "examples/pages.change", expr = "examples/pages.expr";

test("scaling catches a correct but expensive implementation, gates approval and replays on apply", async t => {
  const { file, change, cases } = await fixture(t);
  const profile = () => {
    const { status, stdout } = spawnSync(process.execPath, ["dist/src/cli.js", "profile", file, "collect", samples,
      "--linear", "pages"], { encoding: "utf8" });
    return { status, ...JSON.parse(stdout) };
  };
  const slow = profile();
  assert.equal(slow.status, 1);
  assert.equal(slow.failures, 0);
  assert.equal(slow.scaling.points[1].ceiling, 2 * slow.scaling.points[0].execution);
  assert.equal(slow.scaling.points[1].ok, false);
  assert.equal(slow.scaling.points[0].growth, undefined);
  assert.deepEqual(slow.scaling.points[1].growth, {
    file: "pages.slop", line: 6, column: 5, previousExecution: 24, execution: 80, excess: 32,
    previousVectorCopies: 20, vectorCopies: 72,
  });
  const hint = slow.scaling.suggestion;
  assert.equal(hint.expression, (await readFile(expr, "utf8")).trim());
  assert.equal(hint.line, 11);
  const plain = await profileInvocations(file, "collect", samples);
  assert.deepEqual(slow.results, JSON.parse(JSON.stringify(plain.results)));
  const { handle, expression } = await inspect(file, "collect");
  await writeFile(cases, expression);
  const blocked = await review(file, "collect", handle, cases, samples, request);
  assert.equal(blocked.approval, undefined);
  assert.equal(blocked.contract?.clauses[0]?.status, "passed");
  assert.deepEqual(blocked.contract?.scaling, slow.scaling);
  await writeFile(cases, hint.expression);
  const retry = await review(file, "collect", handle, cases, samples, request);
  assert.ok(retry.approval && retry.contract?.scaling?.ok);
  assert.equal(retry.contract.scaling.suggestion, undefined);
  assert.equal(retry.behaviour.counts.unchanged, 4);
  await writeFile(change, "change collect\n  preserve\n  expect scaling linear\n  limit copy-increase 0%\n");
  const fast = await review(file, "collect", handle, expr, samples, change);
  assert.ok(fast.approval && fast.contract?.scaling?.ok && fast.contract.costs?.ok);
  assert.equal(fast.behaviour.counts.unchanged, 4);
  await apply(file, "collect", handle, expr, samples, fast.approval, change);
  const measured = profile();
  assert.equal(measured.status, 0);
  assert.ok(measured.scaling.points.every((p: object) => !("growth" in p)));
  assert.deepEqual(measured.scaling, fast.contract.scaling);
  assert.deepEqual(measured.scaling.points.map((p: {vectorCopies: number}) => p.vectorCopies), [8, 16, 32, 64]);
});

test("scaling rejects invalid requests, non-repeated inputs and generated samples", async t => {
  const { file, cases, change } = await fixture(t);
  for (const clause of ["expect scaling", "expect scaling linear by", "expect scaling linear by missing",
    "expect scaling linear\n  expect scaling linear", "expect scaling quadratic", "expect scaling linear\n    true"]) {
    await writeFile(change, `change collect\n  preserve\n  ${clause}\n`);
    await assert.rejects(compare(file, file, "collect", samples, change));
  }
  await assert.rejects(compare(file, file, "collect", "--generated", request), /explicit/);
  for (const sizes of [[], [1, 2], [0, 0, 0], [1, 3, 6], [2, 4, 3]]) {
    await writeFile(cases, JSON.stringify(sizes.map((size, i) => ({ label: String(i), args: [Array(size).fill([1])] }))));
    await assert.rejects(compare(file, file, "collect", cases, request));
  }
  await writeFile(cases, JSON.stringify([[[1]], [[1], [2]], [[1], [2], [1], [2]]].map((xs, i) => ({ label: String(i), args: [xs] }))));
  await assert.rejects(compare(file, file, "collect", cases, request), /repeat/);
  const exhausted = await profileInvocations(file, "collect", samples, { ...DEFAULT_PROFILE, maxFuel: 500 }, "pages");
  assert.equal(exhausted.scaling?.ok, false);
  assert.equal(exhausted.scaling?.points.at(-1)?.failureCode, "R_FUEL");
  assert.equal(exhausted.scaling?.points.at(-1)?.growth, undefined);
  assert.equal(exhausted.scaling?.suggestion, undefined);
});

test("scaling measures Unicode scalars, holds other inputs fixed and rejects business rejections", async t => {
  const { file, cases, change } = await fixture(t);
  await writeFile(file, `module words
export count Problem
enum Problem
  id "018f0000-0000-7000-8000-000000000731"
  Empty
defn count [text: String, prefix: String] -> Result<Int, Problem> ! pure
  id "018f0000-0000-7000-8000-000000000732"
  reject Problem.Empty when = prefix ""
  accept
    string-length text
`);
  const write = (prefix: string[]) => writeFile(cases, JSON.stringify(prefix.map((s, i) =>
    ({ label: String(i), args: ["🌳".repeat(2 ** i), s] }))));
  const check = () => compare(file, file, "count", cases, change);
  await write(["a", "a", "a"]);
  await writeFile(change, "change count\n  preserve\n  expect scaling linear\n");
  await assert.rejects(check(), /select it by name/);
  await writeFile(change, "change count\n  preserve\n  expect scaling linear by text\n");
  const valid = await check();
  assert.ok(valid.ok);
  assert.deepEqual(valid.contract?.scaling?.points.map(p => p.size), [1, 2, 4]);
  await write(["a", "b", "b"]);
  await assert.rejects(check(), /hold other arguments fixed/);
  await write(["", "", ""]);
  const rejected = await check();
  assert.equal(rejected.contract?.scaling?.ok, false);
  assert.equal(rejected.contract?.scaling?.points[0]?.outcome, "rejection");
});

test("growth uses every execution site, excluding facade costs even at the same location", () => {
  const location = (line: number) => ({ file: "example.slop", line, column: 1 });
  const previous = new InvocationTrace(10000), current = new InvocationTrace(10000);
  for (const trace of [previous, current]) {
    const multiplier = trace === previous ? 1 : 2;
    trace.charge(location(4), 100, 10000);
    trace.phase = "execution";
    for (const line of [1, 2, 3]) trace.charge(location(line), 200 * multiplier, 10000);
    trace.charge(location(4), multiplier === 1 ? 4 : 19, 10000);
    trace.phase = "output";
    trace.charge(location(5), multiplier === 1 ? 1 : 1000, 10000);
  }
  assert.ok(current.report().hotspots.every(site => site.line !== 4));
  assert.deepEqual(current.largestGrowth(previous), { ...location(4), previousExecution: 4,
    execution: 19, excess: 11, previousVectorCopies: 0, vectorCopies: 0 });
  current.phase = "execution";
  current.charge(location(6), 12, 10000);
  assert.equal(current.largestGrowth(previous)?.line, 6);
  assert.equal(current.largestGrowth(previous)?.previousExecution, 0);
});

test("suggestions require exact checked identities, not matching names or high copy counts", async t => {
  const { file } = await fixture(t);
  const source = await readFile(file, "utf8");
  for (const variant of [
    source.replace("vec-concat out page", "vec-concat page out"),
    source.replace("fold append []", "fold append [0]"),
    source.replace("  body", "  requires true\n  body"),
    source.replace("  body", "  ensures true\n  body"),
    source.replace("vec-concat out page", "vec-concat out (vec-push page 0)"),
  ]) {
    await writeFile(file, variant);
    const { scaling } = await profileInvocations(file, "collect", samples, DEFAULT_PROFILE, "pages");
    assert.ok(scaling && scaling.points.some(p => p.growth), variant);
    assert.equal(scaling.suggestion, undefined, variant);
  }
});

test("a checked inline push identity can return the original immutable input", async t => {
  const { file, cases, change } = await fixture(t);
  await writeFile(file, `module identity
export collect
defn collect [chunks: Vec<Vec<Int>>] -> Vec<Vec<Int>> ! pure
  id "018f0000-0000-7000-8000-000000000741"
  body
    fold
      fn [items: Vec<Vec<Int>>, item: Vec<Int>] -> Vec<Vec<Int>> ! pure
        vec-push items item
      []
      chunks
`);
  const { scaling } = await profileInvocations(file, "collect", samples, DEFAULT_PROFILE, "chunks");
  assert.equal(scaling?.suggestion?.expression, "chunks");
  await writeFile(cases, scaling.suggestion.expression);
  await writeFile(change, "change collect\n  preserve\n  expect scaling linear\n");
  const { handle } = await inspect(file, "collect");
  const retry = await review(file, "collect", handle, cases, samples, change);
  assert.ok(retry.approval);
  assert.equal(retry.behaviour.counts.unchanged, 4);
  assert.ok(retry.contract?.scaling?.points.every(p => p.vectorCopies === 0));
});

test("a package hint points to the edited module, growth to the imported reducer", async t => {
  const { file, dir, change } = await fixture(t);
  const source = await readFile(file, "utf8");
  const helper = source.slice(source.indexOf("defn append"), source.indexOf("defn collect"));
  await writeFile(file, source.replace(helper, "").replace("export collect", "use chunks [append]\nexport collect"));
  await writeFile(join(dir, "chunks.slop"), "module chunks\nexport append\n" +
    helper.replace("  body", '  id "018f0000-0000-7000-8000-000000000742"\n  body'));
  await writeFile(join(dir, "slop.json"), JSON.stringify({ language: "0.5", modules: { pages: "pages.slop", chunks: "chunks.slop" } }));
  const { scaling } = await profileInvocations(dir, "pages.collect", samples, DEFAULT_PROFILE, "pages");
  assert.equal(scaling?.points[1]?.growth?.file, "chunks.slop");
  assert.equal(scaling?.suggestion?.file, "pages.slop");
  assert.equal(scaling?.suggestion?.expression, "vec-flatten pages");
  await writeFile(change, "change pages.collect\n  preserve\n  expect scaling linear by pages\n");
  const comparison = await compare(dir, dir, "pages.collect", samples, change);
  assert.deepEqual(comparison.contract?.scaling, scaling);
});
