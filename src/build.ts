import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { makeDiagnostic, type Diagnostic, type LineIndex } from "./diagnostics.js";
import { DEFAULT_PROFILE, validateProfile, type BuildProfile } from "./profile.js";
import type { ModuleCst } from "./cst.js";
import { checkPackage } from "./package.js";
import { executeExamples, executePackageExamples, loadExecutable } from "./execute.js";
import { parseSource } from "./parser.js";
import { checkModule } from "./checker.js";
import { formatType, type ModuleIr } from "./ir.js";
import { addApp } from "./app.js";
import { generateModule } from "./codegen.js";
import { generateRuntimeDts, generateRuntimeMjs } from "./runtime-template.js";

export const COMPILER_VERSION = "0.5.0-stage2.4";

export interface RevisionEntry {
  readonly relativePath: string;
  readonly content: Buffer;
}

export function normalizeRelativePath(p: string): string {
  const posix = p.split(path.sep).join("/").replace(/^\.\//, "");
  return path.posix.normalize(posix);
}

export function computeRevisionHash(entries: readonly RevisionEntry[]): string {
  const normalized = entries.map((e) => ({
    pathBuf: Buffer.from(normalizeRelativePath(e.relativePath), "utf8"),
    content: e.content,
  }));
  normalized.sort((a, b) => Buffer.compare(a.pathBuf, b.pathBuf));

  const hash = crypto.createHash("sha256");
  const lenBuf = Buffer.alloc(8);
  for (const item of normalized) {
    lenBuf.writeBigUInt64BE(BigInt(item.pathBuf.length), 0);
    hash.update(lenBuf);
    hash.update(item.pathBuf);
    lenBuf.writeBigUInt64BE(BigInt(item.content.length), 0);
    hash.update(lenBuf);
    hash.update(item.content);
  }
  return `sha256:${hash.digest("hex")}`;
}

function sha256Hex(buf: Buffer): string {
  return `sha256:${crypto.createHash("sha256").update(buf).digest("hex")}`;
}

export interface CheckFileResult {
  readonly ok: boolean;
  readonly exitCode: 0 | 1 | 2;
  readonly file: string;
  readonly moduleName: string | null;
  readonly revision: string | null;
  readonly ir: ModuleIr | null;
  readonly cst?: ModuleCst;
  readonly lineIndex: LineIndex | null;
  readonly diagnostics: Diagnostic[];
}

export async function checkFile(
  filePath: string,
  profile: BuildProfile = DEFAULT_PROFILE,
): Promise<CheckFileResult> {
  try {
    validateProfile(profile);
  } catch (err: any) {
    return {
      ok: false,
      exitCode: 2,
      file: filePath,
      moduleName: null,
      revision: null,
      ir: null,
      lineIndex: null,
      diagnostics: [
        makeDiagnostic({
          code: "E_LIMIT",
          severity: "error",
          message: err instanceof Error ? err.message : "Invalid build profile",
        }),
      ],
    };
  }

  let raw: Buffer;
  try {
    raw = await fs.readFile(filePath);
  } catch (err: any) {
    return {
      ok: false,
      exitCode: 2,
      file: filePath,
      moduleName: null,
      revision: null,
      ir: null,
      lineIndex: null,
      diagnostics: [
        makeDiagnostic({
          code: "E_IO",
          severity: "error",
          message: `Failed to read '${filePath}': ${err?.code ?? "I/O error"}`,
        }),
      ],
    };
  }

  return checkSource(filePath, raw, profile);
}

/** Check a captured snapshot, never a second read of a possibly changing file. */
export function checkSource(filePath: string, raw: Buffer, profile = DEFAULT_PROFILE): CheckFileResult {
  const displayName = path.basename(filePath);
  const revision = computeRevisionHash([{ relativePath: displayName, content: raw }]);
  const parsed = parseSource(displayName, raw, profile);
  const diagnostics: Diagnostic[] = [...parsed.diagnostics];

  if (!parsed.cst || diagnostics.some((d) => d.severity === "error")) {
    return {
      ok: false,
      exitCode: 1,
      file: filePath,
      moduleName: parsed.cst?.moduleDecl.name ?? null,
      revision,
      ir: null,
      lineIndex: parsed.lineIndex,
      diagnostics,
    };
  }

  const checked = checkModule(parsed.cst, profile);
  diagnostics.push(...checked.diagnostics);
  const hasError = diagnostics.some((d) => d.severity === "error");

  return {
    ok: !hasError,
    exitCode: hasError ? 1 : 0,
    file: filePath,
    moduleName: parsed.cst.moduleDecl.name,
    revision,
    ir: hasError ? null : checked.ir,
    cst: parsed.cst,
    lineIndex: parsed.lineIndex,
    diagnostics,
  };
}

/** Directory mode has no implicit entry point. Keep file-only tools on checkFile. */
export async function checkProject(input: string, profile = DEFAULT_PROFILE) {
  const stat = await fs.stat(input).catch(() => null);
  if (!stat?.isDirectory()) {
    const { ok, moduleName, diagnostics, revision, exitCode, ir, cst, lineIndex } = await checkFile(input, profile);
    const modules = ir && lineIndex && cst ? [{ ir, lineIndex, cst }] : [];
    return { ok, moduleName, diagnostics, revision, exitCode, modules, isPackage: false };
  }
  try {
    validateProfile(profile);
  } catch (error) {
    const diagnostics = [makeDiagnostic({ code: "E_LIMIT", severity: "error", message: String(error) })];
    return { ok: false, moduleName: null, diagnostics, exitCode: 2 as const, modules: [], revision: null, isPackage: true };
  }
  const { modules, entries, diagnostics, exitCode } = await checkPackage(input, profile);
  return { ok: exitCode === 0, moduleName: null, diagnostics, exitCode, modules,
    revision: exitCode === 0 ? computeRevisionHash(entries) : null, isPackage: true };
}

export interface BuildArtifactEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface BuildManifest {
  readonly schemaVersion: 1;
  readonly app?: { entry: string; browser: string; server: string };
  readonly compilerVersion: string;
  readonly moduleName: string | null;
  readonly modules?: readonly { name: string; source: string }[];
  readonly source: string;
  readonly revision: string;
  readonly profile: BuildProfile;
  readonly evidence: {
    readonly static: "pass";
    readonly examples: "not-run";
    readonly integration: "not-run";
  };
  readonly exports: ReadonlyArray<{
    readonly module?: string;
    readonly kind: "defn" | "record" | "enum";
    readonly name: string;
    readonly id: string;
    readonly params?: ReadonlyArray<{ readonly name: string; readonly type: string }>;
    readonly returnType?: string;
  }>;
  readonly artifacts: readonly BuildArtifactEntry[];
}

export interface BuildFileResult {
  readonly ok: boolean;
  readonly exitCode: 0 | 1 | 2;
  readonly outDir: string;
  readonly manifest: BuildManifest | null;
  readonly diagnostics: Diagnostic[];
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (err: any) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

function moduleExports(ir: ModuleIr) {
  const fnByName = new Map(ir.functions.map((f) => [f.name, f]));
  const recByName = new Map(ir.records.map((r) => [r.name, r]));
  const enumByName = new Map(ir.enums.map((e) => [e.name, e]));
  return ir.exports.map((expName) => {
    const fn = fnByName.get(expName);
    if (fn) {
      return {
        kind: "defn" as const,
        name: fn.name,
        id: fn.ownerId!,
        params: fn.params.map((p) => ({ name: p.name, type: formatType(p.type) })),
        returnType: formatType(fn.returnType),
      };
    }
    const rec = recByName.get(expName);
    if (rec) {
      return { kind: "record" as const, name: rec.name, id: rec.ownerId! };
    }
    const en = enumByName.get(expName)!;
    return { kind: "enum" as const, name: en.name, id: en.ownerId! };
  });
}

export async function buildFile(
  filePath: string,
  outDir: string,
  profile: BuildProfile = DEFAULT_PROFILE,
  app?: string,
): Promise<BuildFileResult> {
  const checked = await checkProject(filePath, profile);
  if (!checked.ok || !checked.revision) {
    return {
      ok: false,
      exitCode: checked.exitCode === 0 ? 1 : checked.exitCode,
      outDir,
      manifest: null,
      diagnostics: checked.diagnostics,
    };
  }

  const absOut = path.resolve(outDir);
  const absIn = path.resolve(filePath);
  const parentDir = path.dirname(absOut);
  const baseName = path.basename(absOut);

  // Fast fail before staging if destination already exists
  if (await pathExists(absOut)) {
    return {
      ok: false,
      exitCode: 2,
      outDir,
      manifest: null,
      diagnostics: [
        ...checked.diagnostics,
        makeDiagnostic({
          code: "E_OUTPUT_EXISTS",
          severity: "error",
          message: `Output directory '${outDir}' already exists; build refuses to overwrite existing directories`,
        }),
      ],
    };
  }

  // Ensure parent directory exists
  try {
    await fs.mkdir(parentDir, { recursive: true });
  } catch (err: any) {
    return {
      ok: false,
      exitCode: 2,
      outDir,
      manifest: null,
      diagnostics: [
        ...checked.diagnostics,
        makeDiagnostic({
          code: "E_IO",
          severity: "error",
          message: `Failed to prepare parent directory for '${outDir}': ${err?.code ?? "I/O error"}`,
        }),
      ],
    };
  }

  const artifactMap: Array<{ name: string; content: Buffer }> = [];
  const add = (name: string, text: string) => artifactMap.push({ name, content: Buffer.from(text) });
  let deployment: BuildManifest["app"];
  if (app !== undefined) {
    const entry = checked.isPackage || app.includes(".") ? app : `${checked.moduleName}.${app}`;
    const [mod, name, extra] = entry.split(".");
    const ir = checked.modules.find(m => m.ir.moduleName === mod)?.ir;
    const fn = ir?.functions.find(f => f.exported && f.name === name && extra === undefined);
    if (!ir || !fn) {
      return { ok: false, exitCode: 1, outDir, manifest: null, diagnostics: [makeDiagnostic({
        code: "E_NAME", severity: "error", message: `Expected an exported app function${checked.isPackage ? " (module.function)" : ""}: ${app}`,
      })] };
    }
    try {
      await addApp(ir, fn, add);
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
      return { ok: false, exitCode: 2, outDir, manifest: null, diagnostics: [makeDiagnostic({
        code: "E_IO", severity: "error", message: `Cannot load app host files: ${error.code}`,
      })] };
    }
    deployment = { entry, browser: "public/index.html", server: "server.mjs" };
  }
  add(deployment ? "public/modules/slop-runtime.mjs" : "slop-runtime.mjs", generateRuntimeMjs());
  if (!deployment) add("slop-runtime.d.mts", generateRuntimeDts());
  for (const { ir, lineIndex } of checked.modules) {
    const source = checked.isPackage ? path.join(absIn, ir.file) : absIn;
    const relSource = deployment ? ir.file : normalizeRelativePath(path.relative(absOut, source));
    const generated = generateModule(ir, lineIndex, profile, relSource, { splitInternal: checked.isPackage });
    if (deployment) {
      // No source paths relative to the build machine or dangling source maps.
      const emit = (name: string, js: string) => add(`public/modules/${name}.mjs`, js.replace(/^\/\/# sourceMappingURL=.*$/m, ""));
      emit(ir.moduleName, generated.mjs);
      if (generated.internalMjs) emit(`${ir.moduleName}.internal`, generated.internalMjs);
      continue;
    }
    add(`${ir.moduleName}.mjs`, generated.mjs);
    add(`${ir.moduleName}.mjs.map`, generated.map);
    add(`${ir.moduleName}.d.mts`, generated.dts);
    if (checked.isPackage) {
      add(`${ir.moduleName}.internal.mjs`, generated.internalMjs!);
      add(`${ir.moduleName}.internal.mjs.map`, generated.internalMap!);
    }
  }
  artifactMap.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

  const manifest: BuildManifest = {
    schemaVersion: 1,
    app: deployment,
    compilerVersion: COMPILER_VERSION,
    moduleName: checked.moduleName,
    modules: checked.isPackage ? checked.modules.map(({ ir }) => ({ name: ir.moduleName, source: ir.file })) : undefined,
    source: checked.isPackage ? "slop.json" : path.basename(filePath),
    revision: checked.revision,
    profile: {
      profileVersion: profile.profileVersion,
      languageVersion: profile.languageVersion,
      maxSourceBytes: profile.maxSourceBytes,
      maxSyntaxNesting: profile.maxSyntaxNesting,
      maxIntLiteralBits: profile.maxIntLiteralBits,
      maxFuel: profile.maxFuel,
      maxCallDepth: profile.maxCallDepth,
      maxIntBits: profile.maxIntBits,
      maxStringScalars: profile.maxStringScalars,
      maxVectorLength: profile.maxVectorLength,
      maxTraversalDepth: profile.maxTraversalDepth,
      maxTraversalNodes: profile.maxTraversalNodes,
    },
    evidence: {
      static: "pass",
      examples: "not-run",
      integration: "not-run",
    },
    exports: checked.modules.flatMap(({ ir }) => moduleExports(ir).map(entry =>
      checked.isPackage ? { module: ir.moduleName, ...entry } : entry)),
    artifacts: artifactMap.map((a) => ({
      path: a.name,
      sha256: sha256Hex(a.content),
      bytes: a.content.length,
    })),
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // Stage in sibling temporary directory on same filesystem, protected by lockfile
  const lockPath = path.join(parentDir, `.${baseName}.slop-lock`);
  let lockHandle: fs.FileHandle | null = null;
  let stagingDir: string | null = null;

  try {
    try {
      lockHandle = await fs.open(lockPath, "wx");
    } catch (err: any) {
      if (err?.code === "EEXIST") {
        return {
          ok: false,
          exitCode: 2,
          outDir,
          manifest: null,
          diagnostics: [
            ...checked.diagnostics,
            makeDiagnostic({
              code: "E_OUTPUT_EXISTS",
              severity: "error",
              message: `Concurrent build lock '${lockPath}' is active for '${outDir}'`,
            }),
          ],
        };
      }
      throw err;
    }

    // Re-check inside lock
    if (await pathExists(absOut)) {
      return {
        ok: false,
        exitCode: 2,
        outDir,
        manifest: null,
        diagnostics: [
          ...checked.diagnostics,
          makeDiagnostic({
            code: "E_OUTPUT_EXISTS",
            severity: "error",
            message: `Output directory '${outDir}' already exists; build refuses to overwrite existing directories`,
          }),
        ],
      };
    }

    stagingDir = await fs.mkdtemp(path.join(parentDir, `.${baseName}.slop-stage-`));
    if (deployment) await fs.mkdir(path.join(stagingDir, "public/modules"), { recursive: true });
    for (const a of artifactMap) {
      await fs.writeFile(path.join(stagingDir, a.name), a.content, { flag: "wx" });
    }
    await fs.writeFile(path.join(stagingDir, "build-manifest.json"), manifestBuf);

    // Atomic same-filesystem publication; fs.rename fails on non-empty/existing target on POSIX/Linux
    await fs.rename(stagingDir, absOut);
    stagingDir = null; // Published!

    return {
      ok: true,
      exitCode: 0,
      outDir,
      manifest,
      diagnostics: checked.diagnostics,
    };
  } catch (err: any) {
    const code = err?.code === "EEXIST" || err?.code === "ENOTEMPTY" ? "E_OUTPUT_EXISTS" : "E_IO";
    return {
      ok: false,
      exitCode: 2,
      outDir,
      manifest: null,
      diagnostics: [
        ...checked.diagnostics,
        makeDiagnostic({
          code,
          severity: "error",
          message: `Failed to publish build output '${outDir}': ${err?.code ?? "I/O error"}`,
        }),
      ],
    };
  } finally {
    if (stagingDir) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
    if (lockHandle) {
      await lockHandle.close().catch(() => {});
      await fs.unlink(lockPath).catch(() => {});
    }
  }
}

export async function runExamples(file: string, profile = DEFAULT_PROFILE, traceFuel = false) {
  return runCheckedExamples(await checkProject(file, profile), profile, traceFuel);
}

// Keep the source spans, revision and executed IR from the same read.
export async function runCheckedExamples(checked: Awaited<ReturnType<typeof checkProject>>, profile: BuildProfile, traceFuel: boolean) {
  const traceLimit = traceFuel ? profile.maxFuel : undefined;
  const first = checked.modules[0];
  const results = !checked.ok || !first ? [] : checked.isPackage
    ? await executePackageExamples(checked.modules, profile, traceLimit)
    : executeExamples(await loadExecutable(first.ir, first.lineIndex, profile), traceLimit);
  const passed = results.filter(r => r.outcome === "pass").length;
  const failed = results.length - passed;
  return {
    ok: checked.ok && !failed, exitCode: failed ? 1 : checked.exitCode,
    revision: checked.revision, diagnostics: checked.diagnostics, passed, failed, results,
    evidence: { examples: !checked.ok || !results.length ? "not-run" : failed ? "fail" : "pass" },
  };
}
