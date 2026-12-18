import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { checkProject } from "../src/build.js";
import { loadExecutable } from "../src/execute.js";
import { profileInvocations } from "../src/invocations.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "slop-profile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { file: join(dir, "source.slop"), cases: join(dir, "cases.json") };
}

function cli(...args: string[]) {
  const { status, stdout } = spawnSync(process.execPath, ["dist/src/cli.js", "profile", ...args], { encoding: "utf8" });
  return { status, report: JSON.parse(stdout) };
}

test("profile separates successful calls and ordinary rejections without returning arguments or payloads", async () => {
  const { status, report } = cli("examples/banking.slop", "transfer", "examples/transfers.json");
  assert.equal(status, 0);
  assert.equal(report.failures, 0);
  assert.equal(report.sampled, 7);
  assert.equal(report.results[0].outcome, "success");
  assert.equal(report.results[2].outcome, "rejection");
  for (const row of report.results) {
    assert.deepEqual(Object.keys(row).sort(), ["fuel", "label", "outcome"]);
    const { input, execution, output } = row.fuel.phases;
    assert.ok(input && execution && output);
    assert.equal(input + execution + output, row.fuel.used);
  }
  assert.equal(cli("examples/commerce", "checkout.quote", "--generated").status, 0);
  assert.equal(cli("examples/commerce", "quote", "--generated").status, 1);
  assert.equal(cli("examples/delivery.slop", "missing", "--generated").status, 1);
  assert.equal(cli("examples/delivery.slop", "fee").status, 2);
});

test("one budget spans all phases; the trace preserves denied charges and ordinary facade failures", async t => {
  const { file, cases } = await fixture(t);
  await writeFile(file, `module profile
export copy
defn helper [xs: Vec<Int>] -> Vec<Int> ! pure
  body
    vec-push xs 1
defn copy [xs: Vec<Int>] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000701"
  body
    helper xs
`);
  const args = [[1, 2, 3]];
  await writeFile(cases, JSON.stringify([{ label: "full", args }]));
  const profile = (maxFuel: number) => profileInvocations(file, "copy", cases, { ...DEFAULT_PROFILE, maxFuel });
  const { fuel } = (await profile(1000)).results[0]!;
  assert.equal(fuel.maxCallDepth, 2);
  assert.equal(fuel.vectorCopies, 3);
  assert.equal(fuel.phases.output, 5);
  assert.ok((await profile(fuel.used)).ok);
  const { ir, lineIndex } = (await checkProject(file)).modules[0]!;
  for (const [phase, maxFuel] of [["input", 1], ["execution", fuel.phases.input], ["output", fuel.used - 1]] as const) {
    const ordinary = await loadExecutable(ir, lineIndex, { ...DEFAULT_PROFILE, maxFuel });
    assert.equal(ordinary.__slopProfile, undefined);
    await assert.rejects(ordinary.slop.copy!([1n, 2n, 3n]), { code: "R_FUEL" });
    const result = await profile(maxFuel);
    assert.equal(result.ok, false);
    const row = result.results[0]!;
    assert.ok("failedPhase" in row);
    assert.equal(row.failedPhase, phase);
    assert.equal(row.failureCode, "R_FUEL");
    assert.ok(row.fuel.denied && row.fuel.used + row.fuel.denied.ticks > maxFuel);
    const { input, execution, output } = row.fuel.phases;
    assert.equal(input + execution + output, row.fuel.used);
  }
  await writeFile(cases, JSON.stringify([{ label: "short", args: [] }, { label: "wrong", args: [true] }, { label: "valid", args }]));
  const { status, report } = cli(file, "copy", cases);
  assert.equal(status, 1);
  assert.equal(report.failures, 2);
  assert.equal(report.results[0].failureCode, "B_ARITY");
  assert.equal(report.results[1].failureCode, "B_TYPE");
  assert.equal(report.results[2].fuel.used, fuel.used);
});
