import test from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { serializeExprView } from "../src/sexp-view.js";
import { DEFAULT_PROFILE } from "../src/profile.js";

test("serializes canonical sexp-view schema v1 for scalar expressions", () => {
  const src =
    "module m\n" +
    "defn double [value: Int] -> Int ! pure\n" +
    "  body\n" +
    "    * value 2\n" +
    "defn choose [x: Int] -> String ! pure\n" +
    "  body\n" +
    "    let amount = -0\n" +
    "      if > x amount\n" +
    '        "yes\\n"\n' +
    '        "no"\n';
  const parsed = parseSource("m.graft", Buffer.from(src, "utf8"), DEFAULT_PROFILE);
  assert.equal(parsed.diagnostics.length, 0);
  const checked = checkModule(parsed.cst!);
  assert.equal(checked.diagnostics.length, 0);
  assert.equal(
    serializeExprView(checked.ir!.functions[0]!.body),
    "(call (primitive *) (ref value) (int 2))",
  );
  assert.equal(
    serializeExprView(checked.ir!.functions[1]!.body),
    '(let amount (no-type) (int 0) (if (call (primitive >) (ref x) (ref amount)) (string "yes\\n") (string "no")))',
  );
});
