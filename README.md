# slop-lang

**Your AI agent writes code faster than you can review it.**

You ask for one change. Now you’re reading a patch, tracing its callers and
writing extra tests to answer one question: *did it change anything else?*

Slop is a programming language built for AI agents to make tightly scoped
changes to existing software. It turns **“don’t change anything else”**
from a line in your prompt into an executable contract.

- **Give the agent less to read.** Slop pulls together the target function,
  its types, its callers and the tests the edit could affect.
- **Give it less to rewrite.** Ask for one expression. Slop’s structural
  editor can replace a calculation while keeping validation rules intact.
- **Get evidence back with the patch.** Slop runs both versions on the same
  inputs. If a result breaks your contract, you get the exact input, both
  answers and the rule that failed.

**Five versions passed the tests. Only one did the job.** In our first
[ChangeBench task](changebench/README.md#commerce-001--premium-delivery),
Slop’s contract review rejected all four incorrect versions and accepted the
correct one. [See what it missed on the next task.](#what-does-the-evidence-show)

[See a real before and after](#before-and-after-one-refactor-two-diffs) · [Give your agent a task](#give-a-coding-agent-its-first-task) · [Get the CLI](#try-the-developer-preview) · [Learn in Y Minutes](learn.md)

## Hello, world!

Slop is a statically typed functional language. You can start with one
function and call it from JavaScript or TypeScript in a browser or on Node.js.

Save this as `hello.slop`:

```slop
module hello

defn greet [name: String] -> String ! pure
  body
    string-join ["Hello, ", name, "!"] ""

example "Hello, world!"
  = (greet "world") "Hello, world!"
```

Read calls from the left: `(greet "world")` calls `greet` with one argument.
`! pure` means the function returns a value without doing I/O. The named
`example` checks that value with `=`. With `slop` on your PATH, run:

```console
$ slop test hello.slop
pass: Hello, world!
1 passed, 0 failed
```

## Before and after: one refactor, two diffs

You ask a coding agent to **“make this faster without changing the result.”**
In Slop, you can give it a definition of done before it writes a line of code.

**Your contract.** [`collect`](examples/pages.slop) joins pages of results
into one list. In [`pages.change`](examples/pages.change), `preserve` requires
exactly the same values in the same order. The second check sets a budget:
when the input doubles, the work should at most double.

```change
change collect
  preserve
  expect scaling linear by pages
```

**The agent’s entire job:** return one replacement expression. The original
copies everything collected so far each time it appends a page. The
[replacement](examples/pages.expr) flattens all the pages in one go.

```diff
-    fold append [] pages
+    vec-flatten pages
```

**The behaviour diff.** `slop review` checks both versions on the
[same four inputs](examples/pages.json) without modifying the source.
Here are the results alongside the execution costs from `slop profile`:

| Input | Output comparison | Work before | Work after |
| ---: | :--- | ---: | ---: |
| 4 pages | Identical | 45 | 15 |
| 8 pages | Identical | 117 | 27 |
| 16 pages | Identical | 357 | 51 |
| 32 pages | Identical | 1,221 | 99 |

**One expression changed. All four results matched.** At 32 pages the new
version used 99 execution ticks instead of 1,221. It passed every doubling
check. That’s evidence for these inputs, not a proof for every list. Slop
calls these ticks **fuel**; they measure work, not elapsed time.

You can [review and apply](design/review.md) the expression separately.
If the source changes in the meantime, Slop refuses to apply the stale edit.

[Run this comparison](design/changes.md#check-how-work-grows) · [See a change that fails review](#when-the-output-should-change)

## Language and tools

Slop compiles to JavaScript modules with TypeScript declarations and source
maps. Try it in the [local playground](#try-it-in-your-browser) or
[embed a compiled function in your application](#embed-it-in-your-own-application).

### Why build this into a language?

You can write a test harness that compares two versions of a function in
any language. Slop gives you three things you’d otherwise have to arrange yourself:

- **Repeatable calls.** Functions are pure. Time, randomness and external
  data come in as arguments, so replaying a call needs no database or mock clock.
- **Comparable results.** The tools use static types to construct inputs and
  structural equality to compare entire results, including nested records and errors.
- **Rules for one version or two.** A `requires` or `ensures` clause belongs to
  a function and runs on each call. A `.change` file describes the relationship
  between two revisions. It stays out of the shipped app.

### The language at a glance

| Language feature | What you can do with it |
| --- | --- |
| Immutable records, `with` and structural equality | [Transfer money](examples/banking.slop) and compare both accounts without mutating the originals. |
| Enums, `Option`, `Result` and exhaustive `match` | Distinguish [a free ride from an invalid fare](examples/fares.slop) and handle every case. |
| Named examples and function contracts | Keep tests beside the implementation and check invariants such as [accounting for every penny](examples/split.slop). |
| `reject` and `accept` | [Separate validation from calculation](design/decisions.md). Let an agent replace the calculation through the structural editor without touching the rejection rules. |
| Exact integers and [fixed-point helpers](examples/fixed.slop) | Calculate tax with explicit rounding. There are no floating-point numbers. |
| Closures, immutable vectors, `map`, `filter`, `fold` and `vec-scan` | Transform batches of data and compute running totals. [Replay a stream of events](examples/alerts.slop) with `init`, `update` and `view`. |

### What ships with the developer preview

| Task | Tools |
| --- | --- |
| Write and check | [VS Code extension](editors/vscode/README.md), LSP diagnostics, `slop fmt`, incremental `slop watch DIR --test` and a [local browser playground](#try-it-in-your-browser). |
| Plan an edit | [`slop context` and `slop impact`](#understand-a-change-before-editing) show source, types, callers and affected examples. `slop guide` bundles the [coding-agent specification](AGENTS.md). |
| Review a change | [Compare packages](design/package-review.md) with `slop compare`, or [inspect, review and apply](design/review.md) a single expression against a specific source revision. |
| Catch performance regressions | `slop profile` measures execution work. Set [budgets for work, vector copies and growth as inputs double](design/changes.md#put-a-budget-on-an-edit). |
| Ship a rule | [Import a typed module](#embed-it-in-your-own-application) or generate a [browser UI and Node HTTP endpoint](#one-build-browser-or-server) from the same function. |

**How far can you take it?** The [compiler written in Slop](bootstrap/README.md)
rebuilds itself byte-for-byte across three generations on the bootstrap
corpus. It implements a subset. The CLI still uses the TypeScript compiler.

[Sample apps](examples/README.md) · [Compiler reference](design/reference.md) · [Language draft](spec.md) · [Benchmarks](changebench/README.md)

## When the output should change

For a refactor, you want the same answers. For a feature, you need to
distinguish the change you asked for from a regression.

Suppose you ask a coding agent to give premium customers free delivery on
orders of £30 or more **after discounts**. It gets the shipping function
right, but checkout passes the price **before** discounts. Both prices are
integers. All five existing examples pass.

Compare the delivery fees on [two premium orders](changebench/checkout.json)
from `slop demo`. Both customers use a 1p voucher:

| Basket | After voucher | Original fee | Agent’s edit | Corrected fee |
| ---: | ---: | ---: | ---: | ---: |
| £30.01 | £30.00 | £2.99 | Free | Free |
| £30.00 | £29.99 | £2.99 | **Free** | £2.99 |

**How did Slop know only the second row was wrong?** You wrote the offer as a
[change contract](changebench/checkout.change) on the public checkout
function. Here are the key lines, in pence:

```change
change checkout.quote
  define net
    - order.subtotal order.discount
  define eligible
    and order.premium (>= net 3000)

  preserve when < net 3000
  ensure when and eligible (not order.remote)
    = after.delivery 0
```

`preserve` checks the **whole quote** below £30. You don't have to copy the
old pricing algorithm into a test or even know that delivery used to cost
£2.99. The old code supplies the expected answer. `ensure` requires free
delivery on eligible orders outside remote areas.

[`slop compare`](design/package-review.md) can replay orders you supply or
generate inputs around boundaries in the code and the request. A failure gives
you the input, both results and the violated clause. A pass covers the inputs
checked, not every possible order. [See a case the generator missed.](#what-does-the-evidence-show)

**Run it from the repository root** with Node.js 24: `npm ci && npm run demo`.
The demo introduces the bug and fixes it on a temporary copy:

```text
PASS shipping.fee: local request and 5 application examples pass.
FAIL checkout.quote: caller used subtotal instead of net (checkout.change:8).
     3000p - 1p discount = 2999p: delivery changed from 299p to 0p.
PASS Corrected caller: 7 clauses on 4 named and 256 generated orders.
```

## Try it in your browser

Try a smaller version of the delivery problem: free delivery from £30 for
**premium customers only**. From the source checkout with Node 24 and Python 3:

```sh
npm ci
npm run playground
```

Open [localhost:4173](http://127.0.0.1:4173/). Change `5000` to `3000` and
press **Run**. Both examples pass, but a standard customer gets free delivery.
Choose **Load solution** to see the fix. It changes 3 fees on 32 generated inputs.
[Read the full change request](design/changes.md).

[![slop-lang playground showing two passing examples and a premium £30 basket that still costs 499p to deliver](web/playground.png)](web/README.md)

| Choose | What you can do |
| --- | --- |
| [Challenge](design/changes.md) | Edit a delivery rule, compare revisions and inspect the generated JavaScript and types. |
| [Lessons](learn.md) | Run six short programs, from prefix calls to records, pattern matching and contracts. |
| [Apps](examples/README.md) | Split a bill, calculate a capped bus fare or transfer money between immutable accounts. |

The compiler runs in a browser worker. No code upload or backend. See the
[playground guide](web/README.md) for static hosting and GitHub Pages.

## Give a coding agent its first task

With the [CLI](#try-the-developer-preview) on your PATH, open an empty
working directory and give your agent this task. The CLI includes the
[language guide](AGENTS.md), source, contract and sample inputs.

> Run `slop guide --json`. Read `guide` and find the files in `examplesDir`.
> Make `collect` in `pages.slop` meet `pages.change`. Use `slop inspect` and
> propose just one replacement expression in a new `candidate.expr` here.
> Run `slop review FILE collect HANDLE candidate.expr SAMPLES --change REQUEST`
> using the source file, the inspection handle, `pages.json` and `pages.change`.
> Show me the diff, how many outputs changed and whether the scaling check
> passed. Don’t edit the source or run `apply`.

Compare the report with the [worked refactor](#before-and-after-one-refactor-two-diffs).
The structural editor limits what its own `apply` command can change. If you
need independent approval, keep write access to the original outside the agent.

For agents that read project instructions, `slop guide > AGENTS.md` in a **new**
project saves a copy. Don't overwrite existing instructions. `slop guide --json`
provides `version`, `guide` and `examplesDir` without needing this checkout.

## Try the developer preview

Download the [0.6.0 CLI archive](https://github.com/richorama/slop-lang/releases/download/v0.6.0/slop-lang-0.6.0.tgz)
from the [GitHub preview](https://github.com/richorama/slop-lang/releases/tag/v0.6.0), which also includes the source kit and `SHA256SUMS`.
With Node.js 24 (tested on Linux), run in an empty directory alongside the downloaded `.tgz`:

```sh
npm init -y
npm install --offline --ignore-scripts --no-audit ./slop-lang-0.6.0.tgz
./node_modules/.bin/slop demo
```

No registry release or global install is required. `slop` and `slop-lang`
are the same CLI. The demo deliberately introduces a bug and then fixes it
on a temporary copy. Expect `FAIL checkout.quote` followed by `PASS Corrected
caller`. For the Hello World example, use `./node_modules/.bin/slop`
instead of `slop` if the CLI isn't on your PATH.

Run `slop guide` for the bundled [coding agent specification](AGENTS.md),
`slop demo --json` for the failing input and both quotes, or `slop --help`
for the command list. The installed package contains `examples/commerce` and the full
[checkout request](changebench/checkout.change). Use only synthetic inputs:
reports include actual values. **Passing is sampled evidence, not proof.**
This is an experimental compiler for trusted local projects, not a sandbox.
See [preview notes](CHANGELOG.md) for limits and compatibility.

## From source

From the repository root or extracted source archive:

```sh
npm ci
npm run demo
node dist/src/cli.js impact examples/commerce shipping.fee
node dist/src/cli.js test examples/commerce
```

### Check edits as you save

```sh
node dist/src/cli.js watch examples/commerce --test
```

Edit `pricing.slop` and save. Slop checks pricing and its caller checkout,
reuses shipping, and runs all five examples if checking succeeds. Leave off
`--test` for checks only. Add `--json` for one report per observed revision.
Stop with Ctrl+C. For feedback **before** saving, start `slop lsp` from an LSP
client or use the [local VS Code extension](editors/vscode/README.md).

The 0.6.0 toolchain still uses `"language": "0.5"` in `slop.json`. See the
[release notes](CHANGELOG.md) for newly reserved names and the
[self-hosting notes](bootstrap/FINDINGS.md) for measurements.

### Understand a change before editing

Which examples could a change to `shipping.fee` affect? What does its caller
pass in? Start with the target and expand only the implementations you need:

```sh
node dist/src/cli.js context examples/commerce shipping.fee --example "blocked destination"
node dist/src/cli.js context examples/commerce checkout.quote --depth 1
node dist/src/cli.js metrics examples/commerce --summary
```

The [analysis guide](design/analysis.md) explains what fits in the default
16 KiB response and how to interpret the scores. Neither command runs code.

### Replay an application without writing a host

[Latency alerts](examples/alerts.slop) takes batches of response times and
changes to the alert threshold. `init` creates the monitor, `update` processes
one event, and `view` lists slow responses. The [input](examples/alerts.json)
produces `OK` → `201ms, 410ms, 201ms` → `410ms` → `OK`.

```sh
node dist/src/cli.js simulate examples/alerts.slop examples/alerts.json
node dist/src/cli.js test examples/alerts.slop --fuel
npm run bench:builders
```

The runner streams JSON lines. Check the **last** line for `ok: true`.
`--fuel` reports which source expressions cost the most in each example.
The [builder benchmark](bench/README.md#builder-fuel) compares complete
assertions, not elapsed time. See the [reference](design/reference.md#headless-replay)
for the protocol.

### One build, browser or server

Turn an exported function into a runnable app without writing any JavaScript.
From the source checkout after `npm run build`:

```sh
node dist/src/cli.js build examples/fares.slop --app fare --out-dir fare-app
```

- **Browser:** `python3 -m http.server 4174 --bind 127.0.0.1 --directory fare-app/public`.
  Open [localhost:4174](http://127.0.0.1:4174/), enter `[15,0]` and click **Run locally**.
  Only static files are served. No API calls or compiler in the browser.
- **Server:** `node fare-app/server.mjs`. In another terminal:

```sh
curl -H 'Content-Type: application/json' -d '[15,0]' http://127.0.0.1:3000/invoke
# {"ok":true,"value":{"tag":"Ok","value":{"$int":"125"}}}
```

Both use the same compiled rule. Try `[32,601]` for a rejected fare, or
`[false,0]` for an invalid argument. Browser code is public; use the server
for private rules and authoritative decisions. For packages, select a qualified
name like `--app checkout.quote`. See [deployment details](design/reference.md#app-builds)
for the wire format and hosting limits.

### Embed it in your own application

Keep HTTP, storage and orchestration in TypeScript. Write the pure decision
in slop-lang. `build` needs a **new** output directory. No compiler or
third-party runtime package is needed by the emitted modules.

```sh
out=$(mktemp -d)/commerce
node dist/src/cli.js build examples/commerce --out-dir "$out"
node --input-type=module - "$out" <<'JS'
import { pathToFileURL } from 'node:url';
const { slop } = await import(pathToFileURL(`${process.argv[2]}/checkout.mjs`));
console.log(await slop.quote({ subtotal: 3500n, discount: 500n, tax: 600n,
  premium: true, remote: true, blocked: false }));
// Before the offer: { tag: 'Ok', value: { net: 3000n, delivery: 549n, total: 4149n } }
JS
```

## What does the evidence show?

`npm run changebench` runs two consecutive maintenance tasks with the same
hand-written edits in strict TypeScript and slop-lang. The independent scorer
gets **identical answers from each pair**, including the mistakes.

| Task | Scoring orders per edit | Faulty edits caught by generated checkout review | Correct controls passed |
| --- | ---: | ---: | ---: |
| Premium delivery | 1,248 | 4/4 | 1/1 |
| Best promotional discount | 4,416 | 5/6 | 1/1 |

The generated review missed the £20 cap. Eight deliberately chosen orders
caught all six faulty edits in task two. This measures the behaviour of the
review workflow on known cases, **not** language superiority, agent productivity
or a general detection rate. Read [ChangeBench](changebench/README.md) for the
controls and [the other benchmarks](bench/README.md) for strict TypeScript
baselines, mutation tests and generator comparisons.

## Development

[![Verify slop-lang](https://github.com/richorama/slop-lang/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/richorama/slop-lang/actions/workflows/ci.yml)

Run `npm test` for the compiler suite. [Build and verify the local archives](RELEASE.md)
with `npm run preview`. Successful [CI runs on main](https://github.com/richorama/slop-lang/actions/workflows/ci.yml)
keep the `slop-lang-preview` artifact for 14 days. The repository is public;
the npm package remains private to prevent accidental publication.

## Licence

slop-lang is distributed under the [MIT License](LICENSE). This covers the
compiler, examples, playground, generated runtime and app hosts. You choose
the licence for your own programs. Keep the MIT notice when redistributing
slop-lang code; the generated `slop-runtime.mjs` includes it.
