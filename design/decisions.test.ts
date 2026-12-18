import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { checkModule } from "../src/checker.js";
import { generateModule } from "../src/codegen.js";
import { parseSource } from "../src/parser.js";
import { DEFAULT_PROFILE } from "../src/profile.js";
import { generateRuntimeMjs } from "../src/runtime-template.js";

function snippet(path: string, pattern: RegExp): string {
  const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const match = text.match(pattern);
  assert.ok(match?.[1], `Missing fixture in ${path}`);
  return match[1];
}

const original = snippet("design/walkthrough.md", /```slop-lang\n(module banking\n[\s\S]*?)```/);
const proposed = snippet("design/decisions.md", /```slop-lang-next\n([\s\S]*?)\n```/);
const [rules, calculation] = proposed.split("\n  accept\n");
assert.ok(rules && calculation);
const rows = rules.split("\n");

function check(source: string) {
  const parsed = parseSource("banking.slop", Buffer.from(source), DEFAULT_PROFILE);
  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(parsed.cst);
  assert.ok(parsed.lineIndex);
  return { ...checkModule(parsed.cst), lineIndex: parsed.lineIndex };
}

// Compile the documented form directly; the original tutorial is the control.
const errorCases = check(original).ir!.enums.find(e => e.name === "TransferError")!
  .cases.map(c => c.name).sort();
function nativeDecision(clauses = rows, payload = calculation!) {
  return original.replace(/  body\n[\s\S]*?\n\nexample /,
    `${clauses.join("\n")}\n  accept\n${payload}\n\nexample `);
}

type Account = { id: string; pence: bigint };
type Outcome = { tag: "Err"; error: { tag: string } } |
  { tag: "Ok"; value: { source: Account; destination: Account } };
type Transfer = (a: Account, b: Account, amount: bigint) => Promise<Outcome>;

async function load(t: TestContext, source: string, runExamples = true): Promise<Transfer> {
  const { ir, lineIndex, diagnostics } = check(source);
  assert.deepEqual(diagnostics, []);
  assert.ok(ir);
  const generated = generateModule(ir, lineIndex, DEFAULT_PROFILE, "banking.slop", { includeExamples: true });
  const dir = await mkdtemp(join(tmpdir(), "slop-decision-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "slop-runtime.mjs"), generateRuntimeMjs());
  const file = join(dir, "banking.mjs");
  await writeFile(file, generated.mjs);
  const mod = await import(pathToFileURL(file).href);
  assert.equal(mod.__slopExamples.length, 2);
  if (runExamples) {
    for (const example of mod.__slopExamples) assert.equal(example.run(), true, example.label);
  }
  return mod.slop.transfer;
}

const a = { id: "A", pence: 1000n };
test("0.5: deleting SameAccount passes both examples and permits an invalid transfer", async t => {
  const broken = original.replace(/          case = .*\n            Err TransferError.SameAccount\n/, "");
  const transfer = await load(t, broken);
  assert.equal((await transfer(a, a, 300n)).tag, "Ok");
});

test("proposal: omitted or duplicate rules fail coverage; Err cannot be a Transfer payload", () => {
  for (const clauses of [rows.filter(r => !r.includes("SameAccount")), [...rows, rows[0]!]]) {
    assert.ok(check(nativeDecision(clauses)).diagnostics.some(d => d.code === "E_MATCH"));
  }
  const invalid = check(nativeDecision(rows, "    Err TransferError.InvalidAmount"));
  assert.ok(invalid.diagnostics.some(d => d.code === "E_TYPE"));
});

test("a bad success calculation leaves rejection intact but still fails its postcondition", async t => {
  const broken = calculation!.replace("(+ (field destination", "(- (field destination");
  const transfer = await load(t, nativeDecision(rows, broken), false);
  assert.deepEqual(await transfer(a, a, 300n), { tag: "Err", error: { tag: "SameAccount" } });
  await assert.rejects(transfer(a, { id: "B", pence: 250n }, 300n), { code: "C_ENSURES" });
});

test("60 inputs: native decision preserves values; switching precedence changes four errors", async t => {
  const baseline = await load(t, original);
  assert.equal(readFileSync("examples/banking.slop", "utf8").replaceAll("\r\n", "\n"), nativeDecision());
  const decision = await load(t, nativeDecision());
  const reordered = await load(t, nativeDecision([...rows.slice(0, 2), rows[3]!, rows[2]!]));
  const balances = [-1n, 0n, 2n];
  const changed = [];
  const winners = new Set<string>();
  let count = 0;
  for (const pence of balances) {
    const source = { id: "A", pence };
    for (const destination of [source, ...balances.map(pence => ({ id: "B", pence }))]) {
      for (const amount of [-1n, 0n, 1n, 2n, 3n]) {
        const before = await decision(source, destination, amount);
        assert.deepEqual(before, await baseline(source, destination, amount));
        winners.add(before.tag === "Ok" ? "Ok" : before.error.tag);
        const after = await reordered(source, destination, amount);
        if (before.tag === "Err" && after.tag === "Err" && before.error.tag !== after.error.tag) {
          assert.equal(before.error.tag, "SameAccount");
          assert.equal(after.error.tag, "InsufficientFunds");
          assert.equal(destination.id, source.id);
          changed.push([pence, amount]);
        } else {
          assert.deepEqual(after, before);
        }
        count++;
      }
    }
  }
  assert.equal(count, 60);
  assert.deepEqual(winners, new Set(["Ok", ...errorCases]));
  assert.deepEqual(changed, [[0n, 1n], [0n, 2n], [0n, 3n], [2n, 3n]]);
});
