import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { checkSource } from "../src/build.js";
import { parseSamples, reviewJson } from "../src/behaviour.js";
import { challenge } from "../src/challenge.js";
import { apply, compare, inspect, review } from "../src/edit.js";
import { generateSamples } from "../src/generate-samples.js";

const bank = "examples/banking.slop";
const id = '  id "018f0000-0000-7000-8000-000000000001"';

async function fixture(t: TestContext, source: string) {
  const dir = await mkdtemp(join(tmpdir(), "slop-challenge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test.slop");
  await writeFile(file, source);
  return file;
}

function cli(...args: string[]) {
  const { status, stdout } = spawnSync(process.execPath, ["dist/src/cli.js", "challenge", ...args], { encoding: "utf8" });
  return { status, report: JSON.parse(stdout) };
}

test("bounded exploration is repeatable, covers all banking decisions and finds an ordered overlap", async () => {
  const report = await challenge(bank, "transfer");
  assert.deepEqual(report, await challenge(bank, "transfer"));
  assert.ok(report.ok && report.counts.success > 0 && report.rejections.length === 4);
  assert.ok(report.rejections.every(r => r.count && r.witness));
  assert.equal(report.counts.rejection + report.counts.success, report.generated);
  assert.equal(report.incompleteProbes, 0);
  const overlap = report.overlaps.find(o => o.winner === "TransferError.SameAccount" &&
    o.shadowed === "TransferError.InsufficientFunds");
  assert.ok(overlap);
  const [a, b, n] = overlap.witness.args as [{id: string; pence: bigint}, {id: string}, bigint];
  assert.equal(a.id, b.id);
  assert.ok(a.pence < n);
  const limited = cli(bank, "transfer", "--limit", "7");
  assert.equal(limited.status, 0);
  assert.equal(limited.report.generated, 7);
  assert.notEqual(cli(bank, "transfer", "--limit", "0").status, 0);
  assert.notEqual(cli(bank, "transfer", "--limit", "4097").status, 0);
  assert.equal(cli(bank, "transfer", "--limit", "1.5").status, 2);
});

test("CLI detects the skipped credit at three and returns a replayable contract witness", async t => {
  const text = await readFile(bank, "utf8");
  const file = await fixture(t, text.replace(":destination (with destination", `:destination
        if = amount 3
          destination
          (with destination`));
  const { status, report } = cli(file, "transfer", "--limit", "64");
  assert.equal(status, 1);
  assert.equal(report.ok, false);
  assert.ok(report.counts.failure > 0);
  assert.equal(report.failures[0].code, "C_ENSURES");
  const rows = JSON.stringify([report.failures[0].witness]);
  assert.equal(parseSamples(rows)[0]!.args[2], 3n);
  await writeFile(file + ".json", rows);
  assert.equal((await compare(bank, file, "transfer", file + ".json")).behaviour.counts.failure, 1);
});

test("entry preconditions filter invalid inputs, not recursive precondition failures", async t => {
  const arithmetic = await challenge("examples/arithmetic.slop", "double");
  assert.ok(arithmetic.ok && arithmetic.counts.outsideDomain && arithmetic.counts.success);
  const file = await fixture(t, `module demo
export f
defn f [x: Int] -> Int ! pure
${id}
  requires (> x 0)
  body
    f 0
`);
  const report = await challenge(file, "f");
  assert.ok(!report.ok && report.counts.failure > 0 && report.counts.outsideDomain > 0);
  assert.equal(report.failures[0]!.code, "C_REQUIRES");
  const empty = await challenge(file, "f", 1);
  assert.ok(!empty.ok && empty.counts.outsideDomain === 1 && !empty.counts.failure);
  await assert.rejects(compare(file, file, "f", "--generated"), /in-domain/);
});

test("samples preserve integer precision, exclude examples and cover finite products without duplicates", () => {
  const source = `module demo
export large finite Region
enum Region
  id "018f0000-0000-7000-8000-000000000002"
  East
  West
defn large [x: Int] -> Bool ! pure
${id}
  body
    >= x 9007199254740993
defn finite [flag: Bool, region: Region] -> Bool ! pure
  id "018f0000-0000-7000-8000-000000000003"
  body
    flag
example "excluded"
  large 9999999999999999
`;
  const { ir, diagnostics } = checkSource("demo.slop", Buffer.from(source));
  assert.ok(ir, JSON.stringify(diagnostics));
  const rows = generateSamples(ir, ir.functions[0]!);
  assert.deepEqual(parseSamples(reviewJson(rows)), rows);
  const values = rows.map(s => s.args[0]);
  for (const n of [9007199254740992n, 9007199254740993n, 9007199254740994n]) assert.ok(values.includes(n));
  assert.ok(!values.includes(9999999999999999n));
  const finite = generateSamples(ir, ir.functions[1]!);
  assert.equal(finite.length, 4);
  assert.equal(new Set(finite.map(s => reviewJson(s.args))).size, 4);
});

test("generated review compares both thresholds and binds approval to the generated samples", async t => {
  const file = await fixture(t, `module shipping
export price
defn price [subtotal: Int] -> Int ! pure
${id}
  body
    if >= subtotal 5000
      0
      499
`);
  const expression = file + ".expr";
  await writeFile(expression, "if >= subtotal 6000\n  0\n  499\n");
  const { handle } = await inspect(file, "price");
  const report = await review(file, "price", handle, expression, "--generated");
  assert.ok(report.ok && report.approval);
  assert.equal(report.sampleSource, "generated");
  const changed = report.behaviour.witnesses.map(w => w.args[0]);
  assert.ok(changed.includes(5000n) && changed.includes(5999n));
  await writeFile(file + ".json", '[{"label":"small","args":[1]}]');
  await assert.rejects(apply(file, "price", handle, expression, file + ".json", report.approval), /approval/);
  assert.ok((await apply(file, "price", handle, expression, "--generated", report.approval)).published);
});

test("unsupported schemas and invalid targets fail explicitly rather than giving empty coverage", async t => {
  const file = await fixture(t, `module demo
export f
defn f [xs: Vec<Int>] -> Int ! pure
${id}
  body
    length xs
`);
  await assert.rejects(challenge(file, "f"), /Unsupported challenge input: Vec<Int>/);
  await assert.rejects(challenge(bank, "missing"), /exported function/);
});

test("relation mode finds both missed banking defects under the same budget and returns a real witness", async t => {
  const text = await readFile(bank, "utf8");
  for (const guard of ["= (- (field source :pence) amount) 1", "= (field source :pence) (* 2 amount)"]) {
    const file = await fixture(t, text.replace(":destination (with destination", `:destination
        if ${guard}
          destination
          (with destination`));
    const guided = cli(file, "transfer", "--limit", "64", "--strategy", "guided");
    assert.equal(guided.status, 0);
    assert.equal(guided.report.generated, 64);
    const { status, report } = cli(file, "transfer", "--strategy", "relations", "--limit", "64");
    assert.equal(status, 1);
    assert.equal(report.generated, 64);
    assert.equal(report.strategy, "relations");
    assert.equal(report.failures[0].code, "C_ENSURES");
    const [source, , amount] = parseSamples(JSON.stringify([report.failures[0].witness]))[0]!.args as
      [{ pence: bigint }, unknown, bigint];
    assert.equal(source.pence, guard.includes("(*") ? amount * 2n : amount + 1n);
  }
  assert.equal(cli(bank, "transfer", "--strategy", "unknown").status, 2);
  assert.equal(cli(bank, "transfer", "--strategy", "generic", "--strategy", "guided").status, 2);
});

function sampleSource(expression: string, params = "x: Int, y: Int", helper = "") {
  const { ir, diagnostics } = checkSource("demo.slop", Buffer.from(`module demo
export f
${helper}defn f [${params}] -> Bool ! pure
${id}
  body
    ${expression}
`));
  assert.ok(ir, JSON.stringify(diagnostics));
  return { ir, fn: ir.functions.find(f => f.name === "f")! };
}

test("derived samples straddle fractional negative boundaries, respect integer precision and remain distinct", () => {
  const { ir, fn } = sampleSource("<= (* 2 x) -90071992547409931", "x: Int");
  const rows = generateSamples(ir, fn);
  const xs = rows.map(r => r.args[0]);
  assert.equal(new Set(xs).size, rows.length);
  assert.ok(xs.includes(-45035996273704965n) && xs.includes(-45035996273704966n));
  assert.deepEqual(generateSamples(ir, fn, 7), rows.slice(0, 7));
});

test("linear let bindings use the correct parameter positions across revisions", () => {
  const before = sampleSource("= x y");
  const after = sampleSource("let gap = - x y\n      = gap 203", undefined,
    "defn helper [z: Int] -> Int ! pure\n  body\n    z\n");
  assert.notEqual(before.fn.params[0]!.varId, after.fn.params[0]!.varId);
  const rows = generateSamples(before.ir, before.fn, 64, [before.fn, after.fn]);
  assert.ok(rows.some(({args: [x, y]}) => (x as bigint) - (y as bigint) === 203n));
  assert.equal(rows.length, new Set(rows.map(row => reviewJson(row.args))).size);
});

test("nonlinear products and cancelled coefficients fall back to ordinary literal-guided exploration", () => {
  for (const predicate of ["= (* x y) 77", "= (- x x) 7", "= (* 0 x) 8"]) {
    const { ir, fn } = sampleSource(predicate);
    assert.deepEqual(generateSamples(ir, fn, 64), generateSamples(ir, fn, 64, [fn], "guided"));
  }
});

test("nonlinear hints cross literals with independent flags rather than tying every flag together", () => {
  const { ir, fn } = sampleSource("and first (not second) (= (div (* x 17) 100) (Some 2))",
    "x: Int, first: Bool, second: Bool");
  const rows = generateSamples(ir, fn, 32);
  assert.ok(rows.some(({ args: [x, first, second] }) => x === 17n && first && !second));
  assert.ok(rows.some(({ args: [x, first, second] }) => x === 17n && !first && second));
  assert.deepEqual(generateSamples(ir, fn, 32), rows);
  assert.equal(new Set(rows.map(row => reviewJson(row.args))).size, 32);
});
