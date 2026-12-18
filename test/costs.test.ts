import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { runExamples } from "../src/build.js";
import { compareCosts } from "../src/costs.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-costs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return async (file: string, text: string) => {
    const name = path.join(dir, file);
    await fs.writeFile(name, text);
    return name;
  };
}

function cli(...args: string[]) {
  const { status, stdout } = spawnSync(process.execPath, ["dist/src/cli.js", "costs", ...args], { encoding: "utf8" });
  return { status, report: JSON.parse(stdout) };
}

const fast = `module pages
; 🌍
defn append [out: Vec<Int>, page: Vec<Int>] -> Vec<Int> ! pure
  body
    vec-concat out page

defn collect [xs: Vec<Vec<Int>>] -> Vec<Int> ! pure
  body
    vec-flatten xs

example "pages 🪴"
  = (collect [[1], [2], [3]]) [1, 2, 3]
`;
const slow = fast.replace("vec-flatten xs", "fold append [] xs");

test("costs measures complete examples, with independent inclusive limits and exact traces", async t => {
  const write = await fixture(t);
  const a = await write("a.slop", fast), b = await write("b.slop", slow);
  const report = await compareCosts(a, b);
  assert.equal(report.ok, true);
  assert.equal(report.compared, 1);
  assert.notEqual(report.beforeRevision, report.afterRevision);
  assert.deepEqual(report.profile, DEFAULT_PROFILE);
  const row = report.results[0]!;
  assert.equal(row.module, "pages");
  assert.equal(row.label, "pages 🪴");
  assert.deepEqual(row.before!.fuel, (await runExamples(a, undefined, true)).results[0]!.fuel);
  assert.deepEqual(row.after!.fuel, (await runExamples(b, undefined, true)).results[0]!.fuel);
  assert.equal(row.status, "compared");
  assert.ok(row.fuel.delta > 0);
  assert.deepEqual(row.vectorCopies, { delta: 3, percent: 100 });
  assert.equal(cli(a, b, "--max-copy-increase", "100").status, 0);
  const rejected = cli(a, b, "--max-copy-increase", "99", "--max-fuel-increase", "0");
  assert.equal(rejected.status, 1);
  assert.deepEqual(rejected.report.results[0].exceeded, ["fuel", "vectorCopies"]);
  const summary = cli(a, b, "--summary", "--max-copy-increase", "99");
  assert.equal(summary.status, 1);
  assert.equal(summary.report.results[0].after.vectorCopies, 6);
  assert.deepEqual(summary.report.results[0].exceeded, ["vectorCopies"]);
  const same = cli(a, a, "--summary");
  assert.equal(same.report.unchanged, 1);
  assert.deepEqual(same.report.results, []);
  assert.equal(cli(b, a, "--max-fuel-increase", "0").status, 0);
  assert.equal(cli(a, b, "--max-copy-increase", "-1").status, 2);
  assert.equal(cli(a, b, "--max-fuel-increase", "0", "--max-fuel-increase", "1").status, 2);
});

test("moved examples match, but removing, editing or failing a baseline cannot pass a cost check", async t => {
  const write = await fixture(t);
  const old = await write("old.slop", fast + `example "removed"
  true
example "edited"
  = (string-length "🌍") 1
`);
  const next = await write("next.slop", fast.replace("; 🌍", "\n; new location") + `example "edited"
  = (string-length "ab") 2
example "extra"
  true
`);
  const report = await compareCosts(old, next);
  assert.equal(report.ok, false);
  assert.equal(report.compared, 1);
  const first = report.results[0]!;
  assert.equal(first.status, "compared");
  assert.equal(first.fuel.delta, 0);
  assert.deepEqual(report.results.map(r => r.status), ["compared", "removed", "changed", "added"]);
  assert.ok(report.results.slice(1).every(r => !("fuel" in r)));
  const base = await write("base.slop", fast);
  assert.equal((await compareCosts(base, next)).ok, true);
  const bad = await write("bad.slop", fast.replace("vec-flatten xs", "[0]"));
  assert.equal((await compareCosts(base, bad)).results[0]!.status, "failed");
  const empty = await write("empty.slop", "module pages");
  assert.equal((await compareCosts(empty, base)).ok, false);
  const broken = await write("broken.slop", fast.replace("vec-flatten", "missing"));
  const invalid = cli(base, broken);
  assert.equal(invalid.status, 1);
  assert.match(invalid.report.message, /after/);
  assert.equal(invalid.report.diagnostics[0].code, "E_NAME");
});

test("exhaustion preserves the denied charge without claiming an improvement", async t => {
  const write = await fixture(t);
  const a = await write("a.slop", fast), b = await write("b.slop", slow);
  const maxFuel = (await runExamples(a, undefined, true)).results[0]!.fuel!.used;
  const report = await compareCosts(a, b, {}, { ...DEFAULT_PROFILE, maxFuel });
  assert.equal(report.ok, false);
  assert.equal(report.compared, 0);
  const row = report.results[0]!;
  assert.equal(row.before!.outcome, "pass");
  assert.equal(row.after!.failureCode, "R_FUEL");
  assert.ok(row.after!.fuel.denied);
  assert.ok(!("fuel" in row));
});

test("module identity matters across revisions and zero copies have no relative delta", async t => {
  const write = await fixture(t);
  const manifest = await write("slop.json", JSON.stringify({ language: "0.5", modules: { a: "a.slop", b: "b.slop" } }));
  const dir = path.dirname(manifest);
  const source = `module a
defn ids [] -> Vec<Int> ! pure
  body
    [1, 2]
example "same"
  = (ids) [1, 2]`;
  await write("a.slop", source);
  const other = source.replace("module a", "module b").replace("same", "other");
  await write("b.slop", other);
  const candidate = path.join(dir, "candidate");
  await fs.mkdir(candidate);
  await fs.copyFile(manifest, path.join(candidate, "slop.json"));
  await fs.copyFile(path.join(dir, "b.slop"), path.join(candidate, "b.slop"));
  await write("candidate/a.slop", source.replace("[1, 2]", "vec-push [1] 2"));
  const report = await compareCosts(dir, candidate, { vectorCopies: 100 });
  assert.equal(report.ok, false);
  assert.equal(report.compared, 2);
  const a = report.results.find(r => r.module === "a")!;
  assert.equal(a.status, "compared");
  assert.deepEqual(a.vectorCopies, { delta: 1, percent: null });
  assert.deepEqual(a.exceeded, ["vectorCopies"]);
  assert.equal(report.results.find(r => r.module === "b")!.ok, true);
  await write("candidate/a.slop", source.replace("same", "other"));
  await write("candidate/b.slop", other.replace("other", "same"));
  const moved = await compareCosts(dir, candidate);
  assert.equal(moved.compared, 0);
  assert.equal(moved.ok, false);
  assert.deepEqual(moved.results.map(r => r.status).sort(), ["added", "added", "removed", "removed"]);
});
