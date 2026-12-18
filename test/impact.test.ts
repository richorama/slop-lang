import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { reviewJson } from "../src/behaviour.js";
import { compare } from "../src/edit.js";
import { impact } from "../src/impact.js";

const commerce = "examples/commerce";
const request = "changebench/checkout.change";

async function temporary(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-impact-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("impact resolves dotted modules, named values, recursive private helpers and transitive callers", async t => {
  const dir = await temporary(t);
  const modules = { "rates.base": "rates.slop", store: "store.slop", host: "host.slop", other: "other.slop" };
  await fs.writeFile(path.join(dir, "slop.json"), JSON.stringify({ language: "0.5", modules }));
  await fs.writeFile(path.join(dir, "rates.slop"), `module rates.base
export fee
defn fee [x: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000601"
  body
    + x 1
`);
  await fs.writeFile(path.join(dir, "store.slop"), `module store
use rates.base [fee]
export prices
defn helper [xs: Vec<Int>] -> Vec<Int> ! pure
  body
    if false
      helper xs
      map xs fee
defn prices [xs: Vec<Int>] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000602"
  body
    helper xs
`);
  await fs.writeFile(path.join(dir, "host.slop"), `module host
use store [prices]
example "affected"
  = (length (prices [1])) 1
`);
  await fs.writeFile(path.join(dir, "other.slop"), `module other
defn fee [x: Int] -> Int ! pure
  body
    x
example "unrelated"
  = (fee 1) 1
`);
  const r = await impact(dir, "rates.base.fee");
  assert.deepEqual(r.directCallers, ["store.helper"]);
  assert.deepEqual(r.affectedFunctions, ["rates.base.fee", "store.helper", "store.prices"]);
  assert.deepEqual(r.affectedExports, ["rates.base.fee", "store.prices"]);
  assert.deepEqual(r.affectedExamples, [{ module: "host", label: "affected" }]);
  assert.equal((await compare(dir, dir, "rates.base.fee", "--generated")).ok, true);
  const limits = path.join(dir, "fee.change");
  await fs.writeFile(limits, "change rates.base.fee\n  preserve\n  limit fuel-increase 0%\n");
  const budget = await compare(dir, dir, "rates.base.fee", "--generated", limits);
  assert.ok(budget.ok);
  assert.deepEqual(budget.contract?.costs?.results.map(row => row.module), ["host"]);
  // A caller can stop using fee without changing the example's text or result.
  const next = await temporary(t);
  await fs.cp(dir, next, { recursive: true });
  const store = path.join(next, "store.slop");
  const source = await fs.readFile(store, "utf8");
  await fs.writeFile(store, source.replace("map xs fee", "xs").replace("use rates.base [fee]", ""));
  const detached = await compare(dir, next, "rates.base.fee", "--generated", limits);
  assert.equal(detached.ok, false);
  assert.equal(detached.contract?.costs?.results[0]?.status, "removed");
  await assert.rejects(compare(dir, dir, "store.helper", "--generated"), /exported/);
  await assert.rejects(impact(dir, "rates.fee"), /Unknown/);
});

test("CLI traces shipping to checkout; a qualified change request rejects a no-op and replays a witness", async t => {
  const dir = await temporary(t);
  const cli = (...args: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", ...args, "--json"], { encoding: "utf8" });
  const trace = cli("impact", commerce, "shipping.fee");
  assert.equal(trace.status, 0, trace.stdout);
  const graph = JSON.parse(trace.stdout);
  assert.deepEqual(graph.directCallers, ["checkout.quote"]);
  assert.equal(graph.affectedExamples.length, 4);
  const result = cli("compare", commerce, commerce, "checkout.quote", "--generated", "--change", request);
  assert.equal(result.status, 1, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.before.revision, graph.revision);
  assert.equal(report.contract.target, "checkout.quote");
  assert.equal(report.examples.after.length, 5);
  assert.equal(report.behaviour.counts.unchanged, 256);
  assert.deepEqual(report.references.before, ["pricing.discounted", "shipping.fee"]);
  const clause = report.contract.clauses[2];
  assert.equal(clause.status, "violated");
  const samples = path.join(dir, "replay.json");
  await fs.writeFile(samples, JSON.stringify([clause.witness]));
  const replay = await compare(commerce, commerce, "checkout.quote", samples, request);
  assert.equal(reviewJson(replay.contract?.clauses[2]?.witness), JSON.stringify(clause.witness));
});

test("package comparison observes dependency edits and checks examples outside the target module", async t => {
  const dir = await temporary(t);
  await fs.cp(commerce, dir, { recursive: true });
  const file = path.join(dir, "shipping.slop");
  const text = await fs.readFile(file, "utf8");
  await fs.writeFile(file, text.replace("if >= net 5000", "if or (>= net 5000) (and premium (>= net 3000))"));
  const check = () => compare(commerce, dir, "checkout.quote", "--generated", request);
  const r = await check();
  assert.ok(r.ok, reviewJson(r.contract));
  assert.notEqual(r.before.revision, r.after.revision);
  assert.equal(r.interfaceChanged, false);
  assert.ok(r.behaviour.counts.changedSuccess > 0);
  assert.ok(r.contract?.clauses.every(c => c.status === "passed"));
  await fs.appendFile(file, '\nexample "new failing assertion"\n  false\n');
  const bad = await check();
  assert.equal(bad.contract?.ok, true);
  assert.equal(bad.ok, false);
  assert.ok(bad.examples.after.some(e => e.label === "new failing assertion" && e.outcome === "false"));
});

test("package comparison refuses incompatible imported schemas and misdirected requests", async t => {
  const dir = await temporary(t);
  await fs.cp(commerce, dir, { recursive: true });
  await assert.rejects(compare(commerce, dir, "checkout.quote", "--generated", "changebench/premium.change"), /must target checkout.quote/);
  const file = path.join(dir, "pricing.slop");
  const text = await fs.readFile(file, "utf8");
  await fs.writeFile(file, text.replace("000000000401", "000000000499"));
  await assert.rejects(compare(commerce, dir, "checkout.quote", "--generated"), /Not compared/);
});
