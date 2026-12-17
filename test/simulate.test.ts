import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simulate } from "../src/simulate.js";

const counter = `module counter
export init update view

defn init [] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000831"
  body
    0

defn update [state: Int, event: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000832"
  requires >= event 0
  body
    + state event

defn view [state: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000833"
  body
    state

example "not run at load"
  false
`;

test("simulate streams the initial and successive views from an ordinary file", () => {
  const run = () => spawnSync(process.execPath, ["dist/src/cli.js", "simulate", "examples/alerts.slop", "examples/alerts.json"], { encoding: "utf8" });
  const { status, stdout } = run();
  assert.equal(status, 0, stdout);
  assert.equal(run().stdout, stdout);
  const lines = stdout.trim().split("\n").map(line => JSON.parse(line));
  const final = lines.pop();
  assert.equal(final.ok, true);
  assert.match(final.revision, /^sha256:/);
  assert.equal(final.events, 3);
  assert.deepEqual(lines, ["OK", "201ms, 410ms, 201ms", "410ms", "OK"].map((view, step) => ({ step, view })));
});

test("simulate validates package events exactly, preserves bigints and stops at the failing step", async t => {
  const dir = await mkdtemp(join(tmpdir(), "slop-machine-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = join(dir, "events.json");
  await writeFile(join(dir, "slop.json"), '{"language":"0.5","modules":{"counter":"counter.slop"}}');
  await writeFile(join(dir, "counter.slop"), counter);
  const run = async (data: string) => {
    await writeFile(events, data);
    const frames: unknown[] = [];
    const result = await simulate(dir, events, "counter", async frame => { frames.push(frame); });
    return { frames, result };
  };
  assert.deepEqual((await run("[]")).frames, [{ step: 0, view: 0n }]);
  const big = await run('[1,{"$int":"9007199254740993"}]');
  assert.equal(big.result.ok, true);
  assert.deepEqual(big.frames.at(-1), { step: 2, view: 9007199254740994n });
  for (const invalid of ["null", "[", "[1.00000000000000001]", "[9007199254740993]", '[{"$int":"-"}]']) {
    const bad = await run(invalid);
    assert.equal(bad.frames.length, 0);
    assert.equal(bad.result.exitCode, 1);
  }
  for (const [event, code] of [['"2"', "B_TYPE"], ["-1", "C_REQUIRES"]]) {
    const bad = await run(`[1,${event},3]`);
    assert.equal(bad.frames.length, 2);
    assert.equal(bad.result.exitCode, 1);
    assert.ok("failureCode" in bad.result);
    assert.equal(bad.result.failureCode, code);
    assert.equal(bad.result.phase, "update");
    assert.equal(bad.result.step, 2);
  }
});

test("simulate rejects incompatible state types before running init", async t => {
  const dir = await mkdtemp(join(tmpdir(), "slop-protocol-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "counter.slop");
  await writeFile(file, counter.replace("view [state: Int] -> Int", "view [state: Bool] -> Bool"));
  const result = await simulate(file, "examples/alerts.json", undefined, async () => assert.fail("unexpected frame"));
  assert.equal(result.exitCode, 1);
  assert.ok("message" in result && result.message?.includes("update"));
});
