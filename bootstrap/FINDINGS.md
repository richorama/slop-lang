# Self-hosting field notes

Keep a record of what writing the compiler in Slop teaches us about **Slop**.
For each change, record the workload and revision, the failure or friction,
what we tried (including failed attempts), the result and the next question.
Prefer a library or algorithm change before adding a primitive. Keep small
regressions executable and compare unchanged inputs, not just the changing
compiler's self-build.

## 2026-12-17 · First fixed point (`d45b416`)

The [seed](seed.slop) compiles its own text. `string-split s ""` let us
inspect Unicode scalars without a host lexer. Non-recursive `Part {code, next}`
records were enough for recursive descent *and immediate emission*, not
necessarily for typechecking a persistent syntax tree. We don't yet have
evidence that recursive data types are essential. Three identical generations
and a mutation of the emitter are tested by `npm run bootstrap`.

### Finding 1: character count became stack depth

`node bootstrap/measure.mjs` appends three temporary examples and uses the
same tracing path as `slop test --fuel`. The input is a **literal** in each
example, not a facade argument. Each probe gets a fresh default budget. These
are work units for entire assertions, not timings or exact phase accounting.

On the original 11,376-byte seed, the compile probe used 965,477/1,000,000
ticks. Mapping the tokenizer over the same lines used 650,597 ticks, about
67% of that total. Scanning a quoted run of 300 `a`s failed with `R_DEPTH`
after only 42,931 ticks. The 256-frame limit was meant to bound recursion;
`scan` used a call for every character in a flat line. The largest individual
site on that probe was appending the quoted prefix (32,637 ticks).

**Experiment:** remove character recursion without raising any limits. Keep
all three probes, including the failure. Pin the input for comparisons:

```sh
npm run build
git show d45b416:bootstrap/seed.slop > dist/original-seed.slop
node bootstrap/measure.mjs dist/original-seed.slop
node bootstrap/measure.mjs  # current self-build
```

For the original numbers, run the measurement script with the seed source
from `d45b416` as both compiler and input. Historical revisions require Git;
the current self-build probe also works in the extracted source archive.
