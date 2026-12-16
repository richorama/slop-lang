import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { generateModule } from "../src/codegen.js";
import { generateRuntimeMjs, generateRuntimeDts } from "../src/runtime-template.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

const execFileAsync = promisify(execFile);

test("HANDOVER Check #3: source maps trace back to .graft with non-ASCII UTF-16 columns and .d.mts type-checks host .mts", async () => {
  // Include 4-byte emoji BEFORE a failing call on the same line to catch byte/scalar/UTF-16 confusion!
  const src =
    "module greetings\n" +
    "export make-double\n\n" +
    "; prefix comment with emoji 😀\n" +
    "defn fail-helper [v: Int] -> Bool ! pure\n" +
    "  requires (> v 0)\n" +
    "  body\n" +
    "    true\n\n" +
    "defn make-double [value: Int] -> Int ! pure\n" +
    '  id "018f0000-0000-7000-8000-000000000030"\n' +
    "  body\n" +
    '    if and (= "😀" "😀") (fail-helper value)\n' +
    "      * value 2\n" +
    "      0\n";

  const parsed = parseSource("greetings.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(parsed.diagnostics.length, 0);
  const checked = checkModule(parsed.cst!);
  assert.equal(checked.diagnostics.length, 0);

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "graft-sm-ts-"));
  try {
    const mod = generateModule(checked.ir!, parsed.lineIndex!, DEFAULT_PROFILE, "greetings.graft");
    await fs.writeFile(path.join(outDir, "greetings.graft"), src, "utf8");
    await fs.writeFile(path.join(outDir, "graft-runtime.mjs"), generateRuntimeMjs(), "utf8");
    await fs.writeFile(path.join(outDir, "graft-runtime.d.mts"), generateRuntimeDts(), "utf8");
    await fs.writeFile(path.join(outDir, "greetings.mjs"), mod.mjs, "utf8");
    await fs.writeFile(path.join(outDir, "greetings.mjs.map"), mod.map, "utf8");
    await fs.writeFile(path.join(outDir, "greetings.d.mts"), mod.dts, "utf8");

    // Verify source map through Node --enable-source-maps
    const runner = path.join(outDir, "run.mjs");
    await fs.writeFile(
      runner,
      `import { graft } from "./greetings.mjs";\n` +
        `try {\n` +
        `  await graft["make-double"](0n);\n` +
        `} catch (e) {\n` +
        `  console.log(e.stack);\n` +
        `}\n`,
      "utf8",
    );
    const { stdout } = await execFileAsync(process.execPath, ["--enable-source-maps", runner], {
      cwd: outDir,
    });
    // Line 6 is `requires (> v 0)` inside fail-helper, and line 13 is `if and (= "😀" "😀") (fail-helper value)`!
    // In line 13: `    if and (= "😀" "😀") (fail-helper value)`
    // UTF-16 0-based index of `(fail-helper value)` is 25, so 1-based UTF-16 column is 26
    // (whereas scalar column is 24 and UTF-8 byte column is 30!).
    const line13 = '    if and (= "😀" "😀") (fail-helper value)';
    const expectedUtf16Col1 = line13.indexOf("(fail-helper") + 1;
    assert.equal(expectedUtf16Col1, 26);
    assert.match(stdout, /greetings\.graft:6:/, `Expected fail-helper requires line 6, got:\n${stdout}`);
    assert.match(
      stdout,
      new RegExp(`greetings\\.graft:13:${expectedUtf16Col1}`),
      `Expected exact 1-based UTF-16 column ${expectedUtf16Col1} on line 13, got:\n${stdout}`,
    );

    // Verify .d.mts with tsc --noEmit on positive + negative @ts-expect-error consumer
    const consumer = path.join(outDir, "consumer.mts");
    await fs.writeFile(
      consumer,
      `import { graft } from "./greetings.mjs";\n\n` +
        `async function ok(): Promise<bigint> {\n` +
        `  return await graft["make-double"](10n);\n` +
        `}\n\n` +
        `// Negative checks (all MUST trigger TypeScript errors):\n` +
        `// @ts-expect-error number is not assignable to bigint\n` +
        `void graft["make-double"](42);\n` +
        `// @ts-expect-error result is Promise<bigint>, not synchronous bigint\n` +
        `const wrongSync: bigint = graft["make-double"](10n);\n` +
        `// @ts-expect-error wrong arity\n` +
        `void graft["make-double"](10n, 20n);\n` +
        `void ok;\n` +
        `void wrongSync;\n`,
      "utf8",
    );

    const tscPath = path.resolve("node_modules/.bin/tsc");
    await execFileAsync(
      tscPath,
      [
        "--noEmit",
        "--strict",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--target",
        "ES2024",
        consumer,
      ],
      { cwd: outDir },
    );
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
});
