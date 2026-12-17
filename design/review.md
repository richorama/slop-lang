# Review a constrained change

The editing commands work on **one exported function in a standalone file**.
The compiler supplies the editable expression. A decision exposes `accept`, not
its `reject` rules. An ordinary `body` exposes the entire implementation, so it
has no comparable guarantee about which errors can be returned.

For edits that intentionally change results, see the [change contract walkthrough](changes.md).

## Try the banking refactor

Run from the repository root in Bash with dependencies installed. Work on a
copy; no global CLI installation or `jq` required.

```bash
npm run build
slop() { node dist/src/cli.js "$@"; }
work=$(mktemp -d)
file="$work/banking.slop"
cp examples/banking.slop "$file"
slop test "$file"
slop inspect "$file" transfer > "$work/task.json"
cat "$work/task.json"
handle=$(node -p 'require(process.argv[1]).handle' "$work/task.json")
edit=("$file" transfer "$handle" examples/transfer.expr examples/transfers.json)
slop review "${edit[@]}" > "$work/review.json"
cat "$work/review.json"
```

In `task.json`, the return type is `Result<Transfer, TransferError>` but the
**expected expression type** is `Transfer`. The ordered `rejects` are false on
entry to the calculation. Only the compiler wraps the value in `Ok`. Give an
agent this context and ask it to return one source expression starting at
indentation zero, like [transfer.expr](../examples/transfer.expr). It doesn't
need to regenerate the module, examples, UUIDs or contracts.

Read the exact before/after text in `diff`, including any internal comments.
`policyChange` should be `unchanged`, both example lists should pass, and all
seven samples should return equal values. Two exercise the calculation and the
other five exercise every rejection, including an overlap. Nothing has been
written to the source. **Only if you want that change**, publish it:

```bash
approval=$(node -p 'require(process.argv[1]).approval' "$work/review.json")
slop apply "${edit[@]}" "$approval"
diff -u examples/banking.slop "$file"   # expected to show just the calculation
```

`approval` is a digest of the proposed change and evidence, not a signature or
permission system. Keep control of `apply` outside the agent if independent
approval matters. `apply` takes a sibling `.slop-lock`, repeats the review,
checks the digest and current source, and renames a staged file over the
original. This coordinates cooperating writers only. A fresh inspection is
needed after any source edit, including a comment. An abandoned lock after a
crash requires manual removal once no editor is active.

## Compare a policy change without publishing it

Swap two rules on a second copy. This is intentionally **not** an `accept`
edit. The read-only `compare` command never returns an approval.

```bash
node --input-type=module - "$work/reordered.slop" <<'JS'
import fs from 'node:fs';
const lines = fs.readFileSync('examples/banking.slop', 'utf8').split('\n');
const a = lines.findIndex(line => line.includes('reject TransferError.SameAccount'));
const b = lines.findIndex(line => line.includes('reject TransferError.InsufficientFunds'));
[lines[a], lines[b]] = [lines[b], lines[a]];
fs.writeFileSync(process.argv[2], lines.join('\n'));
JS
slop compare examples/banking.slop "$work/reordered.slop" transfer examples/transfers.json
```

Both examples still pass. Look for `policyChange: "precedence-only"` and one
`changedRejection` witness, `overlap`. In the larger 60-input test, the same
reordering changes **four** rejections. The counts are specific to the inputs.
`precedence-only` describes the inspected interface, not every difference
between the files. `referencedBy` identifies direct local references, including
uses as function values, not all potential callers.

## Reading the evidence

- Review commands emit JSON. Use a nonempty array of `{ "label": ..., "args":
  [...] }` with unique labels, e.g. [transfers.json](../examples/transfers.json).
  Use the Node facade shapes. JSON safe integers become `Int`; for larger
  values use `{ "$int": "9007199254740993" }`. Reported integers always use
  that tagged form. Use synthetic inputs: witnesses include arguments and values.
- `ok` means checks passed, **not** that behaviour is unchanged. Inspect the
  counts for changed success values, changed rejections and transitions in
  both directions, and the full witnesses. A changed success value can be a
  legitimate edit and receive an approval. Terminal failures on either side
  are never counted as equivalent. An unobserved rejection is not necessarily
  unreachable. `examples.after: []` means there were no examples, not proof.
- Static errors, failing candidate examples, any sample failure, or no sample
  reaching a decision's `accept` block publication. Review rechecks the whole
  candidate and verifies the exact replacement span and interface fingerprint.
  `compare` refuses mismatched identities, signatures or nominal schemas.
- This is an experimental single-file protocol. The handle binds the file
  revision, owner/interface, subtree bytes, compiler version and profile. Its
  `single-file-v1` fingerprint uses fixed-order JSON, checked expression views
  and **all** local nominal schemas, not the planned package-wide canonical
  format. No nested edits, multi-file publication, effects or automatic proof
  of equivalence. In particular an unchanged policy cannot promise termination,
  contract satisfaction or a correct price.

## Generated inputs

After `npm run build`, try these standalone commands:

```bash
node dist/src/cli.js challenge examples/banking.slop transfer
node dist/src/cli.js challenge examples/arithmetic.slop double --limit 64
```

`challenge` executes an exported function on synthetic data, **not** the
module's examples. `--limit` caps the distinct inputs (default 256, range
1–4096); a small domain can finish early. The [generator](../src/generate-samples.ts)
varies scalar fields individually and together, then mixes them with a fixed
seed. Select one strategy with `--strategy`:

- `generic`: types and common constants only.
- `guided`: also collect bounded string and integer literals from the checked
  function and contracts, plus the integers adjacent to each numeric literal.
- `relations` (default, also used for `--generated` edits): additionally look
  for integer comparisons involving parameters, nested fields and linear `let`
  bindings. For example, `= (- balance amount) 1` can produce `balance = 2`,
  `amount = 1` without independently guessing both values.

[The arithmetic pass](../src/relations.ts) handles addition, subtraction,
negation and multiplication by constants. For each comparison, it fixes all
but one input to small seeds, then tries the boundary quotient and its two
neighbours. It considers at most 32 relationships per version and 1,024
pivot attempts per generation. The first seven rows keep the old ordering;
then roughly one in four slots can use a relation instead of a literal-based
row. For small domains extra derived boundaries can fill remaining slots.
The overall input cap is unchanged. This is not a constraint solver: conditions
are considered independently, branch reachability isn't established, and
variable products fall back to literal-based exploration. With no linear
relationship and multiple Boolean inputs, the generator also pairs numeric
literals with one flag at a time (up to three flags), keeping other integers
at zero or one. This can exercise a benefit without also setting an unrelated
blocking flag. All reported results
come from executing real calls, not from the arithmetic approximation.

The generator doesn't read helper bodies, examples or scoring fixtures.
Supported inputs are `Int`, `Bool`, `String`, `Unit`, `ForeignError`, payload-free
enums and records of these types, up to 128 schema nodes. Other types fail
explicitly. `challenge` handles up to 32 rejection rules.

- `counts` partitions actual calls into successes, returned `Err` values,
  inputs outside the entry `requires` domain and runtime failures (including
  failures of nested calls). `ok` requires at least one returned result and
  no runtime failures. A zero count means unobserved, not impossible.
- `rejections` counts the actual winners. `overlaps` shows a winning rule and
  a later rule that also tested true on the witness. These later probes run
  independently with fresh budgets; the real call still short-circuits.
  `incompleteProbes` counts failed auxiliary evaluations, not failed calls.
- `failures` gives the first witness for each observed failure code. A witness
  is a sample: put it in a one-element JSON array to replay with `compare`.
  Witnesses are not guaranteed minimal or representative of business data.
  No failure in a bounded search is not a proof of correctness.

To compare two versions, use `--generated` **in place of** the sample filename.
For example, after making the reordered copy above:

```bash
slop compare examples/banking.slop "$work/reordered.slop" transfer --generated
```

`review` and `apply` accept the same substitution. The generator takes hints
from **both** versions, runs identical inputs on each side and binds the
sample digest and source mode to the approval. This does not replace checking
hand-picked cases: run both comparisons when those inputs matter. For a target
with `requires`, comparisons still require an explicit in-domain sample file;
the editor never silently drops inputs that would fail on one side.
