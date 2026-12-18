#!/usr/bin/env node
import { once } from "node:events";
import { simulate } from "./simulate.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildFile, checkFile, checkProject, runExamples, COMPILER_VERSION } from "./build.js";
import { makeDiagnostic, type Diagnostic } from "./diagnostics.js";
import { apply, compare, EditError, inspect, review } from "./edit.js";
import { MAX_LIMIT, SAMPLE_STRATEGIES, type SampleStrategy } from "./generate-samples.js";
import { demo, describeDemo } from "./demo.js";
import { formatSource } from "./format.js";
import { context } from "./context.js";
import { profileInvocations } from "./invocations.js";
import { compareCosts, summarizeCosts } from "./costs.js";
import { metrics } from "./metrics.js";
import { impact } from "./impact.js";
import { challenge } from "./challenge.js";
import { reviewJson } from "./behaviour.js";
import { serializeModuleView } from "./sexp-view.js";

function formatDiagnosticHuman(d: Diagnostic): string {
  const loc = d.span ? `${d.span.file}:${d.span.startLine}:${d.span.startColumn}` : "<input>";
  const idPart = d.ownerId ? ` [id:${d.ownerId}]` : "";
  return `${d.severity.toUpperCase()} ${d.code} ${loc}${idPart}: ${d.message}`;
}

function usageText(): string {
  return (
    `slop-lang ${COMPILER_VERSION}\n` +
    `Usage:\n` +
    `  slop-lang --version [--json]\n` +
    `  slop-lang guide [--json]  Language specification for coding agents\n` +
    `  slop-lang demo [--json]  Try a cross-module review on a temporary checkout\n` +
    `  slop-lang test <file|package-dir> [--fuel] [--json]\n` +
    `  slop-lang simulate <file|package-dir> <events.json> [--module NAME]  Stream JSON lines\n` +
    `  slop-lang lsp [--stdio]  Serve editor diagnostics and formatting over stdio\n` +
    `  slop-lang watch <file|package-dir> [--test] [--json]  Check saves until interrupted\n` +
    `  slop-lang check <file|package-dir> [--json]\n` +
    `  slop-lang fmt <file> [--check] [--json]  Print formatted source or check without writing\n` +
    `  slop-lang build <file|package-dir> --out-dir <new-dir> [--app FUNCTION|MODULE.FUNCTION] [--json]\n` +
    `  slop-lang sexp-view <file> [--json]\n` +
    `Static analysis (JSON output):\n` +
    `  slop-lang metrics <file|package-dir> [--modules a,b] [--exclude a.fn,b.fn] [--summary]\n` +
    `  slop-lang context <file|package-dir> <function|module.function> [--depth N] [--max-bytes N] [--example LABEL]\n` +
    `Profiling (JSON output):\n` +
    `  slop-lang profile <file|package-dir> <function|module.function> <samples.json|--generated> [--linear PARAM]\n` +
    `  slop-lang costs <before> <after> [--summary] [--max-fuel-increase PERCENT] [--max-copy-increase PERCENT]\n` +
    `Package review (JSON output):\n` +
    `  slop-lang impact <package-dir> <module.function>\n` +
    `  slop-lang compare <package-dir> <other-dir> <module.function> <samples.json|--generated> [--change <request>]\n` +
    `Structural editing (JSON output; standalone files only):\n` +
    `  slop-lang challenge <file> <function> [--limit N] [--strategy generic|guided|relations]\n` +
    `  slop-lang inspect <file> <function>\n` +
    `  slop-lang compare <file> <other-file> <function> <samples.json|--generated> [--change <request>]\n` +
    `  slop-lang review <file> <function> <handle> <expression-file> <samples.json|--generated> [--change <request>]\n` +
    `  slop-lang apply <file> <function> <handle> <expression-file> <samples.json|--generated> <approval> [--change <request>]\n`
  );
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const filtered = argv.filter((a) => a !== "--json");

  if (filtered.length === 0 || filtered[0] === "-h" || filtered[0] === "--help") {
    if (json) {
      process.stdout.write(JSON.stringify({ ok: true, usage: usageText() }, null, 2) + "\n");
    } else {
      process.stdout.write(usageText());
    }
    return filtered.length === 0 ? 2 : 0;
  }

  const cmd = filtered[0];
  if (cmd === "lsp" && (argv.length === 1 || (argv.length === 2 && argv[1] === "--stdio"))) return (await import("./lsp.js")).serve();
  if (filtered.length === 1 && (cmd === "--version" || cmd === "-v")) {
    process.stdout.write((json ? JSON.stringify({ ok: true, version: COMPILER_VERSION }) : COMPILER_VERSION) + "\n");
    return 0;
  }
  if (filtered.length === 1 && cmd === "guide") {
    const root = path.resolve(import.meta.dirname, "../..");
    const guide = await readFile(path.join(root, "AGENTS.md"), "utf8");
    const examplesDir = path.join(root, "examples");
    process.stdout.write(json ? JSON.stringify({ ok: true, version: COMPILER_VERSION, examplesDir, guide }) + "\n" : guide);
    return 0;
  }
  if (filtered.length === 1 && cmd === "demo") {
    const result = await demo();
    process.stdout.write((json ? reviewJson(result, 2) : describeDemo(result)) + "\n");
    return result.ok ? 0 : 1;
  }

  if (cmd === "profile" || cmd === "costs" || cmd === "metrics" || cmd === "context" || cmd === "impact" || cmd === "challenge" || cmd === "inspect" || cmd === "compare" || cmd === "review" || cmd === "apply") {
    const args = filtered.slice(1);
    const arity = { profile: 3, costs: 2, metrics: 1, context: 2, impact: 2, challenge: 2, inspect: 2, compare: 4, review: 5, apply: 6 };
    const analysis = new Map<string, string>();
    if (cmd === "metrics" || cmd === "context" || cmd === "costs") {
      const at = arity[cmd];
      while (args.length > at) {
        const flag = args[at]!, value = args[at + 1];
        if (analysis.has(flag)) break;
        if ((cmd === "metrics" || cmd === "costs") && flag === "--summary") {
          analysis.set(flag, "true");
          args.splice(at, 1);
          continue;
        }
        if (value === undefined) break;
        if (cmd === "metrics") {
          if (!["--modules", "--exclude"].includes(flag) || value.split(",").includes("")) break;
        } else if (cmd === "costs") {
          if (!["--max-fuel-increase", "--max-copy-increase"].includes(flag) || !/^\d+$/.test(value) || !Number.isSafeInteger(+value)) break;
        } else if (flag !== "--example") {
          if (!["--depth", "--max-bytes"].includes(flag) || !/^\d+$/.test(value) || !Number.isSafeInteger(+value)) break;
          if (flag === "--depth" ? +value > 128 : +value === 0) break;
        }
        analysis.set(flag, value);
        args.splice(at, 2);
      }
    }
    if (cmd === "profile" && args.length === 5 && args[3] === "--linear" && args[4]) {
      analysis.set("--linear", args[4]);
      args.splice(3, 2);
    }
    let change: string | undefined;
    if (cmd === "compare" || cmd === "review" || cmd === "apply") {
      if (args.length === arity[cmd] + 2 && args.at(-2) === "--change" && args.at(-1)) {
        change = args.pop();
        args.pop();
      }
    }
    let limit: number | undefined;
    let strategy: SampleStrategy | undefined;
    if (cmd === "challenge") {
      while (args.length >= 4) {
        const flag = args[2], value = args[3]!;
        if (flag === "--limit" && limit === undefined && /^\d+$/.test(value) && +value >= 1 && +value <= MAX_LIMIT) {
          limit = Number(value);
        } else if (flag === "--strategy" && strategy === undefined && SAMPLE_STRATEGIES.some(s => s === value)) {
          strategy = value as SampleStrategy;
        } else break;
        args.splice(2, 2);
      }
    }
    if (args.length !== arity[cmd]) {
      process.stdout.write(reviewJson({ ok: false, usage: usageText() }) + "\n");
      return 2;
    }
    try {
      const [file, second, third, fourth, samples, approval] = args;
      if (cmd === "metrics") {
        const report = await metrics(file!, { modules: analysis.get("--modules")?.split(","), exclude: analysis.get("--exclude")?.split(",") });
        const { scores, functions, ...summary } = report;
        process.stdout.write(reviewJson(analysis.has("--summary") ? summary : report, 2) + "\n");
        return 0;
      }
      if (cmd === "context") {
        const report = await context(file!, second!, {
          depth: analysis.has("--depth") ? Number(analysis.get("--depth")) : undefined,
          maxBytes: analysis.has("--max-bytes") ? Number(analysis.get("--max-bytes")) : undefined,
          example: analysis.get("--example"),
        });
        process.stdout.write(JSON.stringify(report) + "\n");
        return 0;
      }
      if (cmd === "costs") {
        const report = await compareCosts(file!, second!, {
          fuel: analysis.has("--max-fuel-increase") ? Number(analysis.get("--max-fuel-increase")) : undefined,
          vectorCopies: analysis.has("--max-copy-increase") ? Number(analysis.get("--max-copy-increase")) : undefined,
        });
        process.stdout.write(reviewJson(analysis.has("--summary") ? summarizeCosts(report) : report, 2) + "\n");
        return report.ok ? 0 : 1;
      }
      const result = cmd === "profile" ? await profileInvocations(file!, second!, third!, undefined, analysis.get("--linear"))
        : cmd === "challenge" ? await challenge(file!, second!, limit, strategy)
        : cmd === "impact" ? await impact(file!, second!)
        : cmd === "inspect" ? { ok: true, ...await inspect(file!, second!) }
        : cmd === "compare" ? await compare(file!, second!, third!, fourth!, change)
        : cmd === "review" ? await review(file!, second!, third!, fourth!, samples!, change)
        : await apply(file!, second!, third!, fourth!, samples!, approval!, change);
      process.stdout.write(reviewJson(result, 2) + "\n");
      return result.ok ? 0 : 1;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const diagnostics = error instanceof EditError ? error.diagnostics : [];
      process.stdout.write(reviewJson({ ok: false, message: error.message, diagnostics }, 2) + "\n");
      return 1;
    }
  }

  if (cmd === "simulate") {
    if (filtered.length !== 3 && !(filtered.length === 5 && filtered[3] === "--module")) {
      process.stdout.write(reviewJson({ ok: false, message: "Usage: slop simulate <file|package-dir> <events.json> [--module NAME]" }) + "\n");
      return 2;
    }
    const result = await simulate(filtered[1]!, filtered[2]!, filtered[4], async frame => {
      if (!process.stdout.write(reviewJson(frame) + "\n")) await once(process.stdout, "drain");
    });
    process.stdout.write(reviewJson(result) + "\n");
    return result.exitCode;
  }

  if (cmd === "test" && (filtered.length === 2 || (filtered.length === 3 && filtered[2] === "--fuel"))) {
    const res = await runExamples(filtered[1]!, undefined, filtered[2] === "--fuel");
    const loc = (p: { file: string; line: number; column: number }) => `${p.file}:${p.line}:${p.column}`;
    const lines = res.results.map(r => {
      const { fuel } = r;
      const label = `${r.outcome}: ${r.label}`;
      if (!fuel) return label;
      const details = [`${label} (${fuel.used}/${fuel.limit} fuel, max Vec ${fuel.maxVectorLength}, max String ${fuel.maxStringScalars})`];
      if (fuel.vectorCopies) details.push(`  ${fuel.vectorCopies} vector slots copied`);
      if (fuel.denied) details.push(`  R_FUEL: denied ${fuel.denied.ticks} at ${loc(fuel.denied)}`);
      for (const site of fuel.hotspots) {
        const stack = site.stack.length ? ` via ${site.stack.map(loc).join(" -> ")}` : "";
        const copies = site.vectorCopies ? ` (${site.vectorCopies} slots copied)` : "";
        details.push(`  ${site.ticks} at ${loc(site)}${copies}${stack}`);
      }
      return details.join("\n");
    });
    emitOutput(json, res, res.diagnostics, [...lines, `${res.passed} passed, ${res.failed} failed`].join("\n"));
    return res.exitCode;
  }

  if (cmd === "fmt") {
    const file = filtered[1];
    const check = filtered[2] === "--check";
    if (!file || file.startsWith("--") || filtered.length !== (check ? 3 : 2)) {
      const d = makeDiagnostic({ code: "E_IO", severity: "error", message: "Usage: slop-lang fmt <file> [--check] [--json]" });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readFile(file);
    } catch {
      const d = makeDiagnostic({ code: "E_IO", severity: "error", message: `Failed to read '${file}'` });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const result = await formatSource(file, bytes);
    if (!result.ok) {
      emitOutput(json, result, result.diagnostics);
      return result.diagnostics.some(d => d.code === "E_INTERNAL") ? 3 : 1;
    }
    if (check) {
      const { changed } = result;
      emitOutput(json, { ok: !changed, changed, diagnostics: [] }, [], `${changed ? "Would format" : "OK"} ${file}`);
      return changed ? 1 : 0;
    }
    process.stdout.write(json ? JSON.stringify(result) + "\n" : result.source);
    return 0;
  }

  if (cmd === "watch") {
    const file = filtered[1];
    if (!file || file.startsWith("--") || !(filtered.length === 2 || (filtered.length === 3 && filtered[2] === "--test"))) {
      const d = makeDiagnostic({ code: "E_IO", severity: "error", message: "Usage: slop watch <file|package-dir> [--test] [--json]" });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const { watch } = await import("./watch.js");
    for await (const report of watch(file, filtered.includes("--test"))) {
      const { tests, reused } = report;
      const lines = report.diagnostics.map(formatDiagnosticHuman);
      for (const r of tests?.results ?? []) if (r.outcome !== "pass") lines.push(`FAIL ${r.label}: ${r.failureCode ?? r.outcome}`);
      lines.push(`${report.ok ? "OK" : "FAIL"} ${file} (${reused.length} reused)` + (tests ? ` ${tests.passed} passed, ${tests.failed} failed` : ""));
      if (!process.stdout.write((json ? JSON.stringify(report) : lines.join("\n")) + "\n")) await once(process.stdout, "drain");
    }
    return 0;
  }

  if (cmd === "check") {
    const file = filtered[1];
    if (!file || filtered.length !== 2) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: slop-lang check <file|package-dir> [--json]",
      });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const res = await checkProject(file);
    emitOutput(
      json,
      {
        ok: res.ok,
        moduleName: res.moduleName,
        modules: res.isPackage ? res.modules.map(m => m.ir.moduleName) : undefined,
        revision: res.revision,
        diagnostics: res.diagnostics,
      },
      res.diagnostics,
      res.ok ? `OK ${res.moduleName ?? file} (${res.revision})` : undefined,
    );
    return res.exitCode;
  }

  if (cmd === "build") {
    const file = filtered[1];
    const args = filtered.slice(2);
    let app: string | undefined;
    const index = args.indexOf("--app");
    if (index >= 0 && index % 2 === 0 && args[index + 1] && !args[index + 1]!.startsWith("--")) {
      app = args.splice(index, 2)[1];
    }
    const outDir = args[1];
    if (!file || args[0] !== "--out-dir" || !outDir || outDir.startsWith("--") || args.length !== 2) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: slop-lang build <file|package-dir> --out-dir <new-dir> [--app FUNCTION|MODULE.FUNCTION] [--json]",
      });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const res = await buildFile(file, outDir, undefined, app);
    emitOutput(
      json,
      {
        ok: res.ok,
        outDir: res.outDir,
        manifest: res.manifest,
        diagnostics: res.diagnostics,
      },
      res.diagnostics,
      res.ok ? `BUILT ${res.manifest!.moduleName ?? file} -> ${res.outDir} (${res.manifest!.revision})` : undefined,
    );
    return res.exitCode;
  }

  if (cmd === "sexp-view") {
    const file = filtered[1];
    if (!file || filtered.length !== 2) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: slop-lang sexp-view <file> [--json]",
      });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const res = await checkFile(file);
    if (!res.ok || !res.ir) {
      emitOutput(json, { ok: false, diagnostics: res.diagnostics }, res.diagnostics);
      return res.exitCode;
    }
    const sexp = serializeModuleView(res.ir);
    if (json) {
      process.stdout.write(
        JSON.stringify(
          { ok: true, schemaVersion: 1, moduleName: res.moduleName, sexp, diagnostics: res.diagnostics },
          null,
          2,
        ) + "\n",
      );
    } else {
      process.stdout.write(sexp + "\n");
    }
    return 0;
  }

  const d = makeDiagnostic({
    code: "E_IO",
    severity: "error",
    message: `Unknown command '${cmd}'. See slop-lang --help.`,
  });
  emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
  return 2;
}

function emitOutput(
  json: boolean,
  payload: unknown,
  diagnostics: Diagnostic[],
  successLine?: string,
): void {
  if (json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
    return;
  }
  for (const d of diagnostics) {
    process.stderr.write(formatDiagnosticHuman(d) + "\n");
  }
  if (successLine) {
    process.stdout.write(successLine + "\n");
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    const d = makeDiagnostic({
      code: "E_INTERNAL",
      severity: "error",
      message: `Internal compiler defect: ${err instanceof Error ? err.name : "Error"}`,
    });
    if (process.argv.includes("--json")) {
      process.stdout.write(JSON.stringify({ ok: false, diagnostics: [d] }, null, 2) + "\n");
    } else {
      process.stderr.write(formatDiagnosticHuman(d) + "\n");
    }
    process.exitCode = 3;
  },
);
