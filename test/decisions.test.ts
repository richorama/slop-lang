import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { checkSource } from "../src/build.js";
import { parseSamples, reviewJson } from "../src/behaviour.js";
import { apply, compare, inspect, review } from "../src/edit.js";
import { serializeModuleView } from "../src/sexp-view.js";

const shipping = `module shipping
export price Problem

enum Problem
  id "018f0000-0000-7000-8000-000000000101"
  Unserved
  Empty

defn price [served: Bool, count: Int, subtotal: Int] -> Result<Int, Problem> ! pure
  id "018f0000-0000-7000-8000-000000000102"
  reject Problem.Unserved when not served
  reject Problem.Empty when
    <= count 0
  accept
    if >= subtotal 5000
      0
      499
`;

const samples = [
  { label: "unserved", args: [false, 1, 3000] },
  { label: "empty", args: [true, 0, 3000] },
  { label: "threshold", args: [true, 1, 5000] },
  { label: "small", args: [true, 1, 3500] },
];

async function fixture(t: TestContext, text = shipping) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-review-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "module.slop");
  const expr = path.join(dir, "replacement.expr");
  const rows = path.join(dir, "samples.json");
  const other = path.join(dir, "other.slop");
  await fs.writeFile(file, text);
  await fs.writeFile(expr, "if >= subtotal 6000\n  0\n  499\n");
  await fs.writeFile(rows, JSON.stringify(samples));
  return { file, expr, rows, other };
}

test("native decisions retain ordered surface rules and lower to checked Cond", () => {
  const check = (text: string) => checkSource("shipping.slop", Buffer.from(text));
  const { ir, diagnostics } = check(shipping);
  assert.deepEqual(diagnostics, []);
  assert.equal(ir!.functions[0]!.body.kind, "Cond");
  assert.match(serializeModuleView(ir!), /\(reject Problem.Unserved .*\(reject Problem.Empty .*\(accept /);
  const invalid = [
    [shipping.replace(/  reject Problem.Unserved.*\n/, ""), "E_MATCH"],
    [shipping.replace("Problem.Empty", "Problem.Unserved"), "E_MATCH"],
    [shipping.replace("Problem.Empty", "Other.Empty"), "E_MATCH"],
    [shipping.replace("  Empty\n", "  Empty Int\n"), "E_TYPE"],
    [shipping.replace("Result<Int, Problem>", "Int"), "E_TYPE"],
    [shipping.replace("not served", "42"), "E_TYPE"],
    [shipping.replace("not served", "eligible served") + "defn eligible [x: Bool] -> Bool ! pure\n  body\n    x\n", "E_CONTRACT_FORM"],
    [shipping.replace("  accept", "  body"), "E_SYNTAX"],
    [shipping.replace(/  reject[\s\S]*?  accept/, "  accept"), "E_SYNTAX"],
    [shipping.replace("  accept", "  requires true\n  accept"), "E_SYNTAX"],
    [shipping.replace(/    if[\s\S]*/, "    Err Problem.Empty\n"), "E_TYPE"],
  ] as const;
  for (const [source, code] of invalid) {
    const result = check(source);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some(d => d.code === code), JSON.stringify(result.diagnostics));
  }
});

test("native precedence review shows four changed rejections despite passing examples", async t => {
  const banking = await fs.readFile("examples/banking.slop", "utf8");
  const { file, other, rows } = await fixture(t, banking);
  await fs.writeFile(other, banking.replace(/(  reject TransferError.SameAccount.*\n)(  reject TransferError.InsufficientFunds.*\n)/, "$2$1"));
  const inputs = [];
  const balances = [-1, 0, 2];
  for (const pence of balances) {
    const src = { id: "A", pence };
    for (const dst of [src, ...balances.map(pence => ({ id: "B", pence }))]) {
      for (const amount of [-1, 0, 1, 2, 3]) {
        inputs.push({ label: `input ${inputs.length}`, args: [src, dst, amount] });
      }
    }
  }
  await fs.writeFile(rows, JSON.stringify(inputs));
  const report = await compare(file, other, "transfer", rows);
  assert.ok(report.ok && report.interfaceChanged);
  assert.equal(report.policyChange, "precedence-only");
  assert.equal(report.examples.after.length, 2);
  assert.equal(report.behaviour.sampled, 60);
  assert.equal(report.behaviour.counts.changedRejection, 4);
  assert.equal(report.behaviour.counts.unchanged, 56);
  assert.deepEqual(report.behaviour.coverage.after.unobservedRejections, []);
  for (const witness of report.behaviour.witnesses) {
    assert.match(reviewJson(witness.before), /SameAccount/);
    assert.match(reviewJson(witness.after), /InsufficientFunds/);
  }
});

test("CLI inspect → review → apply preserves UTF-8, CRLF, comments and policy while reporting a price change", async t => {
  const text = shipping.replace("export price", "; 🦥\nexport price").replace("499", "499 ; unchanged π").replaceAll("\n", "\r\n");
  const { file, expr, rows } = await fixture(t, text);
  const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ["dist/src/cli.js", ...args], { encoding: "utf8" }));
  const target = cli("inspect", file, "price");
  assert.equal(target.expectedType, "Int");
  assert.equal(target.target, "accept");
  assert.equal(target.rejects.length, 2);
  const args = [file, "price", target.handle, expr, rows];
  const report = cli("review", ...args);
  assert.ok(report.ok && !report.published && !report.interfaceChanged);
  assert.equal(report.policyChange, "unchanged");
  assert.equal(report.behaviour.counts.changedSuccess, 1);
  const witness = report.behaviour.witnesses[0];
  assert.equal(witness.label, "threshold");
  assert.deepEqual(witness.after.value, { tag: "Ok", value: { $int: "499" } });
  assert.equal(await fs.readFile(file, "utf8"), text);
  assert.equal(cli("apply", ...args, report.approval).published, true);
  assert.equal(await fs.readFile(file, "utf8"), text.replace("5000", "6000"));
  const after = await inspect(file, "price");
  assert.equal(after.fingerprint, target.fingerprint);
  assert.notEqual(after.handle, target.handle);
});

test("stale handles, mismatched approvals, occupied locks and multi-expression edits never publish", async t => {
  const { file, expr, rows } = await fixture(t);
  const { handle } = await inspect(file, "price");
  const args = [file, "price", handle, expr, rows] as const;
  const { approval } = await review(...args);
  assert.ok(approval);
  await fs.writeFile(`${file}.slop-lock`, "held");
  await assert.rejects(apply(...args, approval), /EEXIST/);
  assert.equal(await fs.readFile(`${file}.slop-lock`, "utf8"), "held");
  await fs.unlink(`${file}.slop-lock`);
  await fs.writeFile(rows, JSON.stringify(samples.slice(1)));
  await assert.rejects(apply(...args, approval), /approval/);
  await fs.writeFile(rows, JSON.stringify(samples));
  await fs.writeFile(expr, "1");
  await assert.rejects(apply(...args, approval), /approval/);
  for (const bad of ["Err Problem.Empty", "1\n2", "1\n  accept\n    1", "1 ; trailing comment", "1\n; second line"]) {
    await fs.writeFile(expr, bad);
    await assert.rejects(review(...args));
  }
  assert.equal(await fs.readFile(file, "utf8"), shipping);
  await fs.appendFile(file, "; concurrent change\n");
  await assert.rejects(apply(...args, approval), /Stale/);
  assert.equal(await fs.readFile(file, "utf8"), shipping + "; concurrent change\n");
});

test("no approval on example failure, terminal failure or unexercised accept", async t => {
  const { file, expr, rows } = await fixture(t, shipping + 'example "free"\n  = (price true 1 5000) (Ok 0)\n');
  const { handle } = await inspect(file, "price");
  const args = [file, "price", handle, expr, rows] as const;
  const failed = await review(...args);
  assert.equal(failed.examples.after[0]!.outcome, "false");
  assert.equal(failed.approval, undefined);
  await fs.writeFile(expr, "0");
  await fs.writeFile(rows, JSON.stringify(samples.slice(0, 2)));
  assert.match((await review(...args)).blocked!, /No sample/);
  await fs.writeFile(rows, '[{"label":"wrong type","args":[true,1,"100"]}]');
  const failure = await review(...args);
  assert.equal(failure.behaviour.counts.failure, 1);
  assert.equal(failure.behaviour.counts.unchanged, 0);
  assert.equal(failure.approval, undefined);
});

test("ordinary body edits recheck contracts and preserve exact large integers", async t => {
  const { file, expr, rows } = await fixture(t, await fs.readFile("examples/arithmetic.slop", "utf8"));
  const target = await inspect(file, "double");
  assert.equal(target.target, "body");
  await fs.writeFile(rows, '[{"label":"big","args":[{"$int":"9007199254740993"}]}]');
  await fs.writeFile(expr, "value");
  const report = await review(file, "double", target.handle, expr, rows);
  assert.match(reviewJson(report.behaviour.witnesses), /C_ENSURES/);
  assert.match(reviewJson(report.behaviour.witnesses), /18014398509481986/);
  assert.equal(report.approval, undefined);
  assert.throws(() => parseSamples('[{"label":"bad","args":[9007199254740993]}]'));
});

test("separate policy changes can flip acceptance; incompatible interfaces are not compared", async t => {
  const { file, other, rows } = await fixture(t);
  await fs.writeFile(other, shipping.replace("not served", "served"));
  const diff = await compare(file, other, "price", rows);
  assert.ok(diff.interfaceChanged);
  assert.equal(diff.behaviour.counts.nowAccepted, 1);
  assert.equal(diff.behaviour.counts.nowRejected, 2);
  await fs.writeFile(other, shipping.replace("subtotal: Int", "subtotal: String").replace(">= subtotal 5000", "true"));
  await assert.rejects(compare(file, other, "price", rows), /Not compared/);
});

test("inspection includes callable obligations and identifies named callers", async t => {
  const { file } = await fixture(t, shipping + `
defn quote [amount: Int] -> Result<Int, Problem> ! pure
  requires >= amount 0
  body
    price true 1 amount
`);
  const target = await inspect(file, "price");
  assert.deepEqual(target.referencedBy, ["quote"]);
  assert.match(target.callables[0]!.requires[0]!, /amount/);
});
