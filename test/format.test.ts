import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runExamples } from "../src/build.js";
import { formatSource } from "../src/format.js";

const format = (text: string) => formatSource("draft.slop", Buffer.from(text));
const cli = (...args: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", "fmt", ...args], { encoding: "utf8" });

test("fmt respects type punctuation, strings, comparisons, comments and continuation depth", async () => {
  const messy = ["", '; preface; " hello', 'module   draft  ; header ; ;', 'use  stuff[ one  two ]', '', '  ', '',
    'defn  both[ f: Fn < [ Int,String ] ,Vec < Int > > ,x: Int ]-> Bool !pure', '  body',
    '    and  ( <  x  8 )  (>  x  -0 )  ', '', String.raw`example   "a;\"    🌍\u000a"; test`,
    '  =   [ 1,  2,', '; things; "[]"', '3,', '           ( +   4', '    5 )', '      ] [1,2,3,9]', ';tail'].join('\r\n');
  const source = String.raw`; preface; " hello
module draft ; header ; ;
use stuff [one two]

defn both [f: Fn<[Int, String], Vec<Int>>, x: Int] -> Bool ! pure
  body
    and (< x 8) (> x -0)

example "a;\"    🌍\u000a" ; test
  = [1, 2,
    ; things; "[]"
    3,
    (+ 4
      5)
  ] [1, 2, 3, 9]
;tail
`;
  assert.deepEqual(await format(messy), { ok: true, changed: true, source, diagnostics: [] });
  assert.deepEqual(await format(source), { ok: true, changed: false, source, diagnostics: [] });
});

test("fmt keeps large spellings outside Slop string limits and preserves trailing trivia", async () => {
  const literal = "a;🌱".repeat(24000);
  const source = `module draft\nexample "${literal}"\n  false ; keep  \n; eof\n`;
  assert.deepEqual(await format(source.trimEnd()), { ok: true, changed: true, source, diagnostics: [] });
});

test("fmt CLI is read-only, distinguishes drift from diagnostics and never runs examples", async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "slop fmt "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "draft.slop");
  const input = 'module   draft\nexample "fails"\n  false';
  const expected = 'module draft\nexample "fails"\n  false\n';
  await fs.writeFile(file, input);
  assert.equal(cli(file).stdout, expected);
  const drift = cli(file, "--check", "--json");
  assert.equal(drift.status, 1);
  assert.deepEqual(JSON.parse(drift.stdout), { ok: false, changed: true, diagnostics: [] });
  assert.equal(await fs.readFile(file, "utf8"), input);
  await fs.writeFile(file, expected);
  assert.equal(cli(file, "--check").status, 0);
  assert.equal(JSON.parse(cli(file, "--json").stdout).source, expected);
  await fs.writeFile(file, 'module draft\nexample "broken"\n   false\n');
  const bad = cli(file);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /E_LAYOUT/);
  assert.equal(cli(file, "--bogus").status, 2);
  assert.equal(cli(file + ".absent").status, 2);
});

test("Slop formatter examples pass and the compiler, formatter and samples stay formatted", async () => {
  const examples = await runExamples("tools/formatter.slop");
  assert.ok(examples.ok && examples.passed >= 3);
  for await (const file of fs.glob(["bootstrap/*.slop", "tools/*.slop", "examples/**/*.slop"])) {
    const result = await formatSource(file, await fs.readFile(file));
    assert.ok(result.ok && !result.changed, file);
  }
});

test("fmt continues across fuel batches without inserting a line break or dropping a gap", async () => {
  const vector = Array(8192).fill("0");
  const messy = `module wide\nexample "wide"\n  = [${vector.join(",")}] []\n`;
  const source = `module wide\nexample "wide"\n  = [${vector.join(", ")}] []\n`;
  assert.deepEqual(await format(messy), { ok: true, changed: true, source, diagnostics: [] });
  assert.deepEqual(await format(source), { ok: true, changed: false, source, diagnostics: [] });
});
