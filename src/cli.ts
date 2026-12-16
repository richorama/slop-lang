#!/usr/bin/env node
import { buildFile, checkFile, COMPILER_VERSION } from "./build.js";
import { makeDiagnostic, type Diagnostic } from "./diagnostics.js";
import { serializeModuleView } from "./sexp-view.js";

function formatDiagnosticHuman(d: Diagnostic): string {
  const loc = d.span ? `${d.span.file}:${d.span.startLine}:${d.span.startColumn}` : "<input>";
  const idPart = d.ownerId ? ` [id:${d.ownerId}]` : "";
  return `${d.severity.toUpperCase()} ${d.code} ${loc}${idPart}: ${d.message}`;
}

function usageText(): string {
  return (
    `graft ${COMPILER_VERSION}\n` +
    `Usage:\n` +
    `  graft check <file> [--json]\n` +
    `  graft build <file> --out-dir <new-dir> [--json]\n` +
    `  graft sexp-view <file> [--json]\n`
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

  if (cmd === "check") {
    const file = filtered[1];
    if (!file || filtered.length !== 2) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: graft check <file> [--json]",
      });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const res = await checkFile(file);
    emitOutput(
      json,
      {
        ok: res.ok,
        moduleName: res.moduleName,
        revision: res.revision,
        diagnostics: res.diagnostics,
      },
      res.diagnostics,
      res.ok ? `OK ${res.moduleName} (${res.revision})` : undefined,
    );
    return res.exitCode;
  }

  if (cmd === "build") {
    const file = filtered[1];
    const outIdx = filtered.indexOf("--out-dir");
    const outDir = outIdx >= 0 ? filtered[outIdx + 1] : undefined;
    if (!file || outIdx !== 2 || !outDir || filtered.length !== 4) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: graft build <file> --out-dir <new-dir> [--json]",
      });
      emitOutput(json, { ok: false, diagnostics: [d] }, [d]);
      return 2;
    }
    const res = await buildFile(file, outDir);
    emitOutput(
      json,
      {
        ok: res.ok,
        outDir: res.outDir,
        manifest: res.manifest,
        diagnostics: res.diagnostics,
      },
      res.diagnostics,
      res.ok ? `BUILT ${res.manifest!.moduleName} -> ${res.outDir} (${res.manifest!.revision})` : undefined,
    );
    return res.exitCode;
  }

  if (cmd === "sexp-view") {
    const file = filtered[1];
    if (!file || filtered.length !== 2) {
      const d = makeDiagnostic({
        code: "E_IO",
        severity: "error",
        message: "Usage: graft sexp-view <file> [--json]",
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
    message: `Unknown command '${cmd}'. Expected 'check', 'build', or 'sexp-view'.`,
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
