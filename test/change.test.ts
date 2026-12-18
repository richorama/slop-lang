import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { reviewJson } from "../src/behaviour.js";
import { apply, compare, EditError, inspect, review } from "../src/edit.js";

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop-change-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "delivery.slop"), other = path.join(dir, "updated.slop");
  const expr = path.join(dir, "fee.expr"), change = path.join(dir, "fee.change");
  const samples = path.join(dir, "cases.json");
  await fs.copyFile("examples/delivery.slop", file);
  await fs.copyFile("examples/premium.change", change);
  await fs.copyFile("examples/premium.expr", expr);
  const { handle } = await inspect(file, "fee");
  return { file, other, expr, change, handle, samples,
    run: () => review(file, "fee", handle, expr, "--generated", change) };
}

test("request-only threshold challenges even an unchanged program; witness replays", async t => {
  const { file, change, samples } = await fixture(t);
  const r = await compare(file, file, "fee", "--generated", change);
  assert.equal(r.behaviour.witnesses.length, 0);
  assert.equal(r.ok, false);
  assert.equal(r.contract?.policy, "preserved");
  const c = r.contract!.clauses[2]!;
  assert.equal(c.status, "violated");
  assert.deepEqual(c.witness?.args, [true, 3000n]);
  assert.equal(c.witness?.before, 499n);
  assert.equal(c.witness?.after, 499n);
  await fs.writeFile(samples, reviewJson([c.witness]));
  const replay = await compare(file, file, "fee", samples, change);
  assert.equal(replay.contract?.clauses[2]?.violations, 1);
});

test("a missed equality and an unintended discount both pass examples but block approval", async t => {
  const { file, expr, handle, run } = await fixture(t);
  const good = await fs.readFile(expr, "utf8");
  for (const [line, replacement] of [[5, good.replace(">= subtotal 3000", "> subtotal 3000")],
    [3, "if >= subtotal 3000\n  0\n  499"]] as const) {
    await fs.writeFile(expr, replacement);
    assert.equal((await review(file, "fee", handle, expr, "--generated")).ok, true);
    const r = await run();
    assert.equal(r.ok, false);
    assert.equal(r.approval, undefined);
    assert.equal(r.contract?.clauses.find(c => c.line === line)?.status, "violated");
  }
});

test("apply rechecks the exact request; changing or omitting it invalidates approval", async t => {
  const { file, expr, handle, change, run } = await fixture(t);
  const initial = await fs.readFile(file, "utf8");
  const request = await fs.readFile(change);
  const r = await run();
  assert.ok(r.ok && r.approval && r.contract?.ok);
  assert.ok(r.behaviour.counts.changedSuccess > 0);
  assert.ok(r.contract.clauses.every(c => c.checked > 0));
  const args = [file, "fee", handle, expr, "--generated", r.approval] as const;
  await assert.rejects(apply(...args), /approval/);
  await fs.appendFile(change, "\n");
  await assert.rejects(apply(...args, change), /approval/);
  assert.equal(await fs.readFile(file, "utf8"), initial);
  await fs.writeFile(change, request);
  assert.equal((await apply(...args, change)).published, true);
  assert.match(await fs.readFile(file, "utf8"), /subtotal 3000/);
});

test("an unexercised guard is not evidence, even if a successful change is observed", async t => {
  const { file, samples, change, expr, handle } = await fixture(t);
  await fs.writeFile(samples, JSON.stringify([{ label: "eligible", args: [true, 3400] }]));
  const r = await review(file, "fee", handle, expr, samples, change);
  assert.equal(r.behaviour.counts.changedSuccess, 1);
  assert.equal(r.contract?.clauses[0]?.status, "unexercised");
  assert.equal(r.approval, undefined);
});

test("policy preservation is structural; outcome preservation also checks observed rejections", async t => {
  const { file, other, change } = await fixture(t);
  const text = await fs.readFile(file, "utf8");
  await fs.writeFile(change, "change fee\n  preserve rejection-policy\n  preserve\n");
  await fs.writeFile(other, text.replace("< subtotal 0", "<= subtotal (- 0 1)"));
  const unchanged = await compare(file, other, "fee", "--generated", change);
  assert.equal(unchanged.behaviour.witnesses.length, 0);
  assert.equal(unchanged.contract?.policy, "changed");
  assert.equal(unchanged.ok, false);
  await fs.writeFile(change, "change fee\n  preserve\n");
  await fs.writeFile(other, text.replace("< subtotal 0", "<= subtotal 0"));
  const changed = await compare(file, other, "fee", "--generated", change);
  assert.equal(changed.contract?.outcomesPreserved, false);
  assert.ok(changed.behaviour.counts.nowRejected);
  assert.equal(changed.ok, false);
});

test("guards cannot depend on results; predicates are checked in restricted contract scope", async t => {
  const { change, run } = await fixture(t);
  for (const body of ["ensure after", "ensure = after true", "preserve when = before 0",
    "ensure = (fee true 0) (Ok 499)", "ensure = result 0", "preserve when", "ensure when premium",
    "preserve rejection-policy", "unknown", "ensure true\nchange fee\n  preserve"]) {
    await fs.writeFile(change, `change fee\n  ${body}\n`);
    await assert.rejects(run(), (e: unknown) => e instanceof EditError && e.diagnostics.some(d => d.span?.file === change), body);
  }
  await fs.writeFile(change, "change other\n  preserve\n");
  await assert.rejects(run(), /target fee/);
});

test("plain returns and nested record payloads use their actual types", async t => {
  const { file, change } = await fixture(t);
  await fs.writeFile(file, `module rates
export rate

defn rate [n: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000107"
  body
    + n 1
`);
  await fs.writeFile(change, "change rate\n  ensure = after (+ n 1)\n  ensure = before after\n");
  assert.equal((await compare(file, file, "rate", "--generated", change)).ok, true);
  await fs.writeFile(change, `change transfer
  preserve
  ensure
    = (field (field before :source) :pence) (field (field after :source) :pence)
`);
  const bank = "examples/banking.slop";
  assert.equal((await compare(bank, bank, "transfer", "examples/transfers.json", change)).ok, true);
});

test("CLI reports a violation as JSON and refuses to issue an approval", async t => {
  const { file, change, expr, handle } = await fixture(t);
  await fs.writeFile(expr, "if >= subtotal 5000\n  0\n  499");
  const proc = spawnSync(process.execPath, ["dist/src/cli.js", "review", file, "fee", handle, expr,
    "--generated", "--change", change], { encoding: "utf8" });
  assert.equal(proc.status, 1, proc.stderr);
  const result = JSON.parse(proc.stdout);
  assert.equal(result.contract.clauses[2].witness.args[1].$int, "3000");
  assert.equal(result.approval, undefined);
});

test("a resource failure in the change predicate blocks an otherwise valid edit", async t => {
  const { file, samples, change, expr, handle } = await fixture(t);
  await fs.writeFile(samples, reviewJson([{ label: "huge", args: [true, 1n << 3000n] }]));
  await fs.writeFile(change, "change fee\n  ensure >= (* subtotal subtotal) after\n");
  const r = await review(file, "fee", handle, expr, samples, change);
  assert.equal(r.behaviour.counts.failure, 0);
  assert.equal(r.contract?.clauses[0]?.status, "error");
  assert.equal(r.contract?.clauses[0]?.witness?.failureCode, "R_SIZE");
  assert.equal(r.approval, undefined);
});

test("change definitions infer types, share earlier inputs and supply generation hints", async t => {
  const { change, run, file, expr, handle } = await fixture(t);
  const request = `change fee
  define threshold
    3000
  define eligible
    and premium (>= subtotal threshold)
  preserve when not eligible
  ensure when eligible
    = after 0
  ensure or eligible (= before after)
`;
  await fs.writeFile(change, request);
  const noOp = await compare(file, file, "fee", "--generated", change);
  assert.deepEqual(noOp.contract?.clauses[1]?.witness?.args, [true, 3000n]);
  const valid = await run();
  assert.ok(valid.approval && valid.contract?.ok);
  await fs.writeFile(change, request.replace("3000", "2999"));
  await assert.rejects(apply(file, "fee", handle, expr, "--generated", valid.approval, change), /approval/);
});

test("change definitions are ordered, input-only, checked even if unused and cannot shadow", async t => {
  const { change, run } = await fixture(t);
  for (const body of ["define n", "define n 1", "define n\n    1\n    2", "define n\n    n",
    "define n\n    later\n  define later\n    1", "define n\n    after", "define n\n    before",
    "define n\n    result", "define n\n    true", "define n\n    None", "define n\n    fee true 0",
    "define n\n    1\n  define n\n    2", "define subtotal\n    1", "define before\n    1",
    "define after\n    1", "define fee\n    1", "define n\n    1\n  ensure n",
    "preserve\n  define n\n    1", "preserve rejection-policy\n  define n\n    1",
    Array.from({ length: 33 }, (_, i) => `define d${i}\n    1`).join("\n  ")]) {
    await fs.writeFile(change, `change fee\n  ${body}\n  ensure = n 1\n`);
    await assert.rejects(run(), (e: unknown) => e instanceof EditError && e.diagnostics.some(d => d.span?.file === change), body);
  }
  await fs.writeFile(change, "change fee\n  define unused\n    1\n  preserve\n");
  await assert.rejects(run(), (e: unknown) => e instanceof EditError && e.diagnostics.some(d => d.code === "E_UNUSED_BINDING"));
});

test("a guarded definition cannot fail a different probe", async t => {
  const { file, change, samples, expr, handle } = await fixture(t);
  await fs.writeFile(samples, reviewJson([{ label: "ordinary", args: [false, 1n << 3000n] },
    { label: "premium", args: [true, 3000n] }]));
  await fs.writeFile(change, `change fee
  define squared
    * subtotal subtotal
  preserve when not premium
  ensure when premium
    >= squared after
`);
  const r = await review(file, "fee", handle, expr, samples, change);
  assert.ok(r.contract?.ok);
  assert.deepEqual(r.contract.clauses.map(c => c.checked), [1, 1]);
});

test("dotted paths use checked fields, including nested payloads, definitions and result", async t => {
  const { file, change } = await fixture(t);
  const bank = "examples/banking.slop";
  await fs.writeFile(change, `change transfer
  define account
    source
  ensure = after.source.pence (- account.pence amount)
  ensure = before.destination.id after.destination.id
`);
  assert.ok((await compare(bank, bank, "transfer", "examples/transfers.json", change)).ok);
  const src = `module accounts
export Account copy
record Account
  id "018f0000-0000-7000-8000-000000000701"
  pence: Int
defn copy [account: Account] -> Account ! pure
  id "018f0000-0000-7000-8000-000000000702"
  ensures = account.pence result.pence
  body
    Account :pence account.pence
`;
  await fs.writeFile(file, src);
  assert.ok((await compare(file, file, "copy", "--generated")).ok);
  for (const field of ["after.unknown", "after.pence.more", "result.pence"]) {
    await fs.writeFile(change, `change copy\n  ensure = account.pence ${field}\n`);
    await assert.rejects(compare(file, file, "copy", "--generated", change), /static checking/);
  }
});

test("cost limits block a behaviourally correct edit, and apply rechecks the approved request", async t => {
  const { file, expr, change, handle, run } = await fixture(t);
  const plain = await run();
  assert.ok(plain.approval);
  assert.ok(!("costs" in plain.contract!));
  const budget = await fs.readFile("examples/premium-budget.change", "utf8");
  await fs.writeFile(change, budget);
  await fs.copyFile("examples/premium-slow.expr", expr);
  const slow = await run();
  assert.ok(slow.contract?.clauses.every(c => c.status === "passed"));
  assert.deepEqual(slow.examples, plain.examples);
  assert.equal(slow.contract?.costs?.compared, 2);
  assert.deepEqual(slow.contract?.costs?.results.map(r => r.status === "compared" && r.exceeded), [["fuel"], []]);
  assert.equal(slow.contract?.ok, false);
  assert.equal(slow.approval, undefined);
  await fs.copyFile("examples/premium.expr", expr);
  const fast = await run();
  assert.ok(fast.approval && fast.contract?.costs?.ok);
  assert.equal(fast.sampleDigest, plain.sampleDigest);
  assert.deepEqual(fast.examples, plain.examples);
  assert.notEqual(fast.approval, plain.approval);
  await fs.writeFile(change, budget.replace("15%", "14%"));
  assert.equal((await run()).approval, undefined); // 3 / 21, not rounded to 14%
  await assert.rejects(apply(file, "fee", handle, expr, "--generated", fast.approval, change), /approval/);
  await fs.writeFile(change, budget);
  const applied = await apply(file, "fee", handle, expr, "--generated", fast.approval, change);
  assert.equal(applied.published, true);
  assert.deepEqual(applied.contract?.costs, fast.contract.costs);
});

test("only stable affected examples count; a new copy from zero fails even with a high allowance", async t => {
  const { file, other, change } = await fixture(t);
  const base = `module pages
export ids
defn ids [x: Int] -> Vec<Int> ! pure
  id "018f0000-0000-7000-8000-000000000701"
  body
    [x, 2]
example "unrelated"
  true
`;
  const example = `example "pages 🪴"
  = (ids 1) [1, 2]
`;
  await fs.writeFile(change, "change ids\n  preserve\n  limit copy-increase 100%\n");
  const check = async (left: string, right: string) => {
    await fs.writeFile(file, left);
    await fs.writeFile(other, right);
    const r = await compare(file, other, "ids", "--generated", change);
    assert.equal(r.ok, false);
    assert.equal(r.contract?.clauses[0]?.status, "passed");
    return r.contract!.costs!;
  };
  assert.equal((await check(base, base)).compared, 0);
  assert.equal((await check(base, base + example)).results[0]?.status, "added");
  assert.equal((await check(base + example, base)).results[0]?.status, "removed");
  assert.equal((await check(base + example, base + example.replace("ids 1", "ids  1"))).results[0]?.status, "changed");
  const failing = base + example.replace("[1, 2]", "[1, 3]");
  assert.equal((await check(failing, failing)).results[0]?.status, "failed");
  const rows = (await check(base + example, base.replace("[x, 2]", "vec-push [x] 2") + example)).results;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, "compared");
  assert.deepEqual(rows[0]?.exceeded, ["vectorCopies"]);
  assert.deepEqual(rows[0]?.vectorCopies, { delta: 1, percent: null });
});

test("limits require a whole percentage, one per metric, and cannot replace value clauses", async t => {
  const { file, change, run } = await fixture(t);
  for (const body of ["limit fuel-increase 0%", "limit fuel-increase 0%\n  define n\n    1\n  ensure = n 1",
    "preserve\n  limit copy-increase 0%\n  limit copy-increase 1%", "ensure = after 1%",
    ...["fuel 1%", "copy-increase -1%", "fuel-increase 10", "fuel-increase 1.5%", "fuel-increase 01%",
      "fuel-increase 1% extra", "fuel-increase 1%\n    true", "fuel-increase 9007199254740992%"]
      .map(spec => `preserve\n  limit ${spec}`)]) {
    await fs.writeFile(change, `change fee\n  ${body}\n`);
    await assert.rejects(run(), (e: unknown) => e instanceof EditError && e.diagnostics.some(d => d.span?.file === change), body);
  }
  await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace("5000", "10%"));
  await assert.rejects(inspect(file, "fee"), /Static check failed/);
});
