# slop-lang playground

The playground is a **static site**. The browser runs the same parser, type
checker, JavaScript generator, runtime and change probes as the CLI. No API
server, account, external fonts, analytics or third-party scripts.

## Run locally

From the repository root or extracted **source** archive, with Node 24 and Python 3:

```sh
npm ci
npm run playground
```

Open [the challenge](http://127.0.0.1:4173/#delivery),
[lesson one](http://127.0.0.1:4173/#lesson-prices) or
[the bill splitter](http://127.0.0.1:4173/#split). Stop with Ctrl+C.
Alternatively `npm run site` needs only Node and npm. Serve **`dist/site/`**
with your usual static HTTP server, not `file://`. Rebuild after edits.

- Edit the `.slop` tab. **Run** or Ctrl/⌘ + Enter compiles and runs the examples.
  Click a diagnostic for its source line. The JS and `.d.ts` views are read-only.
- **Format** runs the same Slop spacing rules as `slop fmt` without executing
  the draft. Syntax errors leave the draft untouched. **Undo format** restores
  the previous text until your next edit, run or navigation.
- The **delivery challenge** always compares your current edit with the original
  module, against the fixed `premium.change` tab. Try changing `5000` to `3000`.
  Both examples pass, but ordinary orders get a discount. **Load solution**
  replaces the current draft with the shipped edit. **Reset** restores the original.
- [**Same offer, less work**](http://127.0.0.1:4173/#budget) starts with a
  correct but over-budget solution. The baseline is still the original delivery
  rule. Swap the operands of `and` and watch the fuel count for ordinary
  delivery. [How the cost limits work](../design/changes.md#put-a-budget-on-an-edit).
- [**Double the pages**](http://127.0.0.1:4173/#scaling) compares the output
  and execution fuel of `collect` on four fixed workloads. Select the line link
  below a failed doubling to see where work grew most. Try `vec-flatten pages`
  and then `[1, 2, 3]`. Both pass the named example and scaling check; only
  the first [preserves the output](../design/changes.md#check-how-work-grows).
- **Lessons** and **Apps** are independent. Choose a program from the picker.
  Use **Calculate** to run new app inputs against your current source. A rejected
  transaction (`Err`) is an ordinary result. The input form assumes the original
  app interface. Keep that interface when editing the implementation.
- Switching programs remembers source drafts in memory, not after refresh.
  **Save .slop** downloads the source. Use the CLI for packages, multiple files,
  custom `.change` requests, structural edits and distributable JS builds.

Use a recent browser with module workers, dynamic `import()` and `BigInt`.
Each run uses a fresh worker with an eight-second deadline. The runtime's
ordinary resource limits still apply. This is a learning tool for trusted
code, not a sandbox. Use synthetic inputs. There is no source upload or
source embedded in links. The host still serves the static files.

## Publish to GitHub Pages

The [Pages workflow](../.github/workflows/pages.yml) is **manual**. It does
not run on pushes, pull requests or local builds. After reviewing the release:

1. Push the reviewed source, including the workflow, to the default branch of
   your GitHub repository. In **Settings → Pages → Build and deployment**,
   choose **GitHub Actions** as the source.
2. Open **Actions → Publish playground → Run workflow**. Choose the reviewed
   branch. Approve the `github-pages` environment if prompted.
3. Open the deployment URL reported by the workflow. Check `#delivery`,
   `#budget`, `#scaling`, `#lesson-prices`, `#split`, `#fares` and `#banking`. Links and module
   imports are relative, including on `https://OWNER.github.io/slop-lang/`.
4. Add the actual URL to the [project README](../README.md) once it is live.

Only `dist/site/` is uploaded. The site includes the portable compiler modules,
example sources, tutorial text, solution and runtime. Pages may be public even
when the source repository is private. No npm publication is involved.

## Maintain it

[The builder](../scripts/site.mjs) reads [learn.md](../learn.md) and
[the examples](../examples/README.md). The six lesson sections use a heading,
intro, `slop` fence and `**Try:**` line. The last module and the `change`
fence must match the CLI fixtures. `npm test` builds the site, executes all
lessons and apps under Node, and compares both challenges with CLI results.
It doesn't simulate a DOM. For a browser smoke test, check the missing offer,
load the solution (3 changed fees on 32 inputs), make a type error, follow its
line link, reset, then try a zero-person bill split and a narrow viewport.
