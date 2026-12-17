import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { context } from "../src/context.js";
import { metrics } from "../src/metrics.js";
import { impact } from "../src/impact.js";

const commerce = "examples/commerce";
const cli = (...args: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", ...args], { encoding: "utf8" });

async function fixture(t: TestContext, text: string) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-analysis-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "scratch.slop");
  await fs.writeFile(file, text);
  return file;
}

test("metrics counts lowered rules once, scores separate closures and uses nearest-rank percentiles", async () => {
  const all = await metrics(commerce);
  assert.deepEqual(all.obligations, { rejects: 2, examples: 5, requires: 0, ensures: 0 });
  assert.deepEqual(all.complexity, { functions: 3, closures: 0, decisions: 8, withShortCircuits: 10,
    withTraversals: 8, total: 11, mean: 11 / 3, median: 3, p95: 6, max: 6, tenOrMoreDecisions: 0 });
  assert.equal(all.scores[0]?.name, "shipping.fee");
  assert.equal(all.scores[0]?.decisions, 5);
  const alerts = await metrics("examples/alerts.slop");
  assert.equal(alerts.complexity.functions, 4);
  assert.equal(alerts.complexity.closures, 1);
  assert.equal(alerts.complexity.withTraversals, 4);
  assert.deepEqual(alerts.scores.filter(s => s.name === "alerts.view").map(s => [s.closure, s.decisions]), [[false, 1], [true, 1]]);
});

test("metrics separates example and helper bytes, normalizes LF, and never executes assertions", async t => {
  const production = ["module scratch", "defn yes [] -> Bool ! pure", "  requires true", "  ensures result", "  body", "    true ; café"];
  const helper = ["defn sample [] -> Int ! pure", "  body", "    0"];
  const failure = ['example "⚡"', '  false'];
  const size = (lines: string[]) => ({ lines: lines.length, bytes: lines.reduce((n, line) => n + Buffer.byteLength(line) + 1, 0) });
  const file = await fixture(t, [...production, "", "; ignored", ...helper, ...failure].join("\r\n"));
  const r = await metrics(file, { exclude: ["scratch.sample"] });
  assert.deepEqual(r.source, { production: size(production), examples: size(failure), excluded: size(helper),
    bodyMarkers: size(["  body"]), ids: size([]) });
  assert.deepEqual(r.obligations, { requires: 1, ensures: 1, rejects: 0, examples: 1 });
  assert.equal(r.complexity.functions, 1);
  assert.equal((await metrics(file, { exclude: ["scratch.yes", "scratch.sample"] })).complexity.mean, null);
});

test("module selection retains whole-project revision and cross-module caller counts", async () => {
  const r = await metrics(commerce, { modules: ["shipping"] });
  assert.deepEqual(r.functions, [{ name: "shipping.fee", callers: 1, references: 0 }]);
  assert.equal(r.revision, (await impact(commerce, "shipping.fee")).revision);
  await assert.rejects(metrics(commerce, { modules: ["missing"] }), /Unknown module/);
  await assert.rejects(metrics(commerce, { modules: ["pricing"], exclude: ["shipping.fee"] }), /Unknown function/);
  const summary = cli("metrics", commerce, "--modules", "shipping,checkout", "--exclude", "shipping.fee", "--summary", "--json");
  assert.equal(summary.status, 0, summary.stdout);
  const report = JSON.parse(summary.stdout);
  assert.equal(report.complexity.decisions, 2);
  assert.equal(report.scores, undefined);
  assert.equal(report.functions, undefined);
});

test("context includes signature types, rejection predicates and explicitly pinned affected examples", async () => {
  const quote = await context(commerce, "checkout.quote");
  assert.deepEqual(quote.types.map(t => t.name), ["pricing.Order", "checkout.Quote", "shipping.DeliveryError"]);
  assert.deepEqual(quote.dependencies.map(d => d.name), ["pricing.discounted", "shipping.fee"]);
  const fee = quote.dependencies[1]!;
  assert.equal(fee.form, "interface");
  assert.match(fee.source, /reject DeliveryError.Blocked when blocked$/);
  assert.doesNotMatch(fee.source, /accept|5000/);
  const deep = await context(commerce, "checkout.quote", { depth: 1 });
  assert.equal(deep.dependencies[1]!.form, "definition");
  assert.match(deep.dependencies[1]!.source, /accept[\s\S]*5000/);
  const capped = await context(commerce, "checkout.quote", { depth: 1, maxBytes: Buffer.byteLength(JSON.stringify(quote)) + 1 });
  assert.equal(capped.truncated, true);
  assert.deepEqual(capped.dependencies, quote.dependencies);
  assert.deepEqual(capped.examples, quote.examples);
  const caller = await context(commerce, "shipping.fee", { example: "blocked destination" });
  assert.deepEqual(caller.callers, ["checkout.quote"]);
  assert.equal(caller.revision, quote.revision);
  assert.equal(caller.examples.length, 4);
  assert.equal(caller.example?.file, "checkout.slop");
  assert.match(caller.example!.source, /^example "blocked destination"/);
  await assert.rejects(context(commerce, "shipping.fee", { example: "discounts cannot exceed subtotal" }), /No affected/);
});

test("context expands private recursive helpers once, preserving CRLF and escaped UTF-8 inside the byte cap", async t => {
  const file = await fixture(t, `module scratch
; 🐌
defn leaf [x: Int] -> Int ! pure
  body
    x
defn helper [x: Int] -> Int ! pure
  requires >= x 0
  body
    if false
      helper x
      leaf x
defn entry [xs: Vec<Int>] -> Vec<Int> ! pure
  body
    map xs helper
example "pi π"
  = (entry [2]) [2]
`.replaceAll("\n", "\r\n"));
  const args = ["context", file, "entry", "--example", "pi π", "--depth", "1"];
  const full = cli(...args);
  assert.equal(full.status, 0, full.stdout);
  const report = JSON.parse(full.stdout);
  assert.equal(report.reachableFunctions, 3);
  assert.equal(report.truncated, false);
  assert.equal(report.target.source, "defn entry [xs: Vec<Int>] -> Vec<Int> ! pure\r\n  body\r\n    map xs helper");
  assert.equal(report.dependencies[0].form, "definition");
  assert.equal(report.dependencies[1].form, "interface");
  assert.equal(report.dependencies[1].depth, 2);
  const bytes = Buffer.byteLength(full.stdout);
  assert.equal(cli(...args, "--max-bytes", String(bytes), "--json").stdout, full.stdout);
  const capped = cli(...args, "--max-bytes", String(bytes - 1));
  assert.equal(capped.status, 0);
  assert.ok(Buffer.byteLength(capped.stdout) <= bytes - 1);
  const partial = JSON.parse(capped.stdout);
  assert.equal(partial.truncated, true);
  assert.deepEqual(partial.target, report.target);
  assert.deepEqual(partial.example, report.example);
  const tiny = cli(...args, "--max-bytes", "10");
  assert.equal(tiny.status, 1);
  assert.match(JSON.parse(tiny.stdout).message, /at least \d+ bytes/);
});

test("analysis commands reject malformed flags, unknown targets and unchecked sources", async t => {
  const file = await fixture(t, "module scratch\ndefn broken");
  const invalid = cli("context", file, "broken");
  assert.equal(invalid.status, 1);
  assert.ok(JSON.parse(invalid.stdout).diagnostics.length);
  await assert.rejects(metrics(file), /check failed/);
  await assert.rejects(context(commerce, "quote"), /Unknown function/);
  for (const flags of [["--depth", "-1"], ["--max-bytes", "0"], ["--depth", "1", "--depth", "2"], ["--example"]]) {
    assert.equal(cli("context", commerce, "checkout.quote", ...flags).status, 2);
  }
  assert.equal(cli("metrics", commerce, "--modules", "pricing,").status, 2);
});
