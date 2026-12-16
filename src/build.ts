import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { makeDiagnostic, type Diagnostic, type LineIndex } from "./diagnostics.js";
import { DEFAULT_PROFILE, validateProfile, type BuildProfile } from "./profile.js";
import { parseSource } from "./parser.js";
import { checkModule } from "./checker.js";
import type { ModuleIr } from "./ir.js";
import { generateModule } from "./codegen.js";
import { generateRuntimeDts, generateRuntimeMjs } from "./runtime-template.js";

export const COMPILER_VERSION = "0.5.0-stage1";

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
    lineIndex: parsed.lineIndex,
    diagnostics,
  };
}

export interface BuildArtifactEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface BuildManifest {
  readonly schemaVersion: 1;
  readonly compilerVersion: string;
  readonly moduleName: string;
  readonly source: string;
  readonly revision: string;
  readonly profile: BuildProfile;
  readonly evidence: {
    readonly static: "pass";
    readonly examples: "not-run";
    readonly integration: "not-run";
  };
  readonly exports: ReadonlyArray<{
    readonly name: string;
    readonly id: string;
    readonly params: ReadonlyArray<{ readonly name: string; readonly type: string }>;
    readonly returnType: string;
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

export async function buildFile(
  filePath: string,
  outDir: string,
  profile: BuildProfile = DEFAULT_PROFILE,
): Promise<BuildFileResult> {
  const checked = await checkFile(filePath, profile);
  if (!checked.ok || !checked.ir || !checked.lineIndex || !checked.revision) {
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
          message: `Output directory '${outDir}' already exists; Stage 1 build refuses to overwrite existing directories`,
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

  // Relative source path from outDir to input file (portable, no absolute paths)
  const relSource = normalizeRelativePath(path.relative(absOut, absIn));

  const generated = generateModule(checked.ir, checked.lineIndex, profile, relSource);
  const runtimeMjs = generateRuntimeMjs();
  const runtimeDts = generateRuntimeDts();

  const artifactMap: Array<{ name: string; content: Buffer }> = [
    { name: `${checked.ir.moduleName}.mjs`, content: Buffer.from(generated.mjs, "utf8") },
    { name: `${checked.ir.moduleName}.mjs.map`, content: Buffer.from(generated.map, "utf8") },
    { name: `${checked.ir.moduleName}.d.mts`, content: Buffer.from(generated.dts, "utf8") },
    { name: "graft-runtime.mjs", content: Buffer.from(runtimeMjs, "utf8") },
    { name: "graft-runtime.d.mts", content: Buffer.from(runtimeDts, "utf8") },
  ];
  artifactMap.sort((a, b) => a.name.localeCompare(b.name));

  const fnByName = new Map(checked.ir.functions.map((f) => [f.name, f]));
  const manifest: BuildManifest = {
    schemaVersion: 1,
    compilerVersion: COMPILER_VERSION,
    moduleName: checked.ir.moduleName,
    source: path.basename(filePath),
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
    exports: checked.ir.exports.map((expName) => {
      const fn = fnByName.get(expName)!;
      return {
        name: fn.name,
        id: fn.ownerId!,
        params: fn.params.map((p) => ({ name: p.name, type: p.type })),
        returnType: fn.returnType,
      };
    }),
    artifacts: artifactMap.map((a) => ({
      path: a.name,
      sha256: sha256Hex(a.content),
      bytes: a.content.length,
    })),
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // Stage in sibling temporary directory on same filesystem, protected by lockfile
  const lockPath = path.join(parentDir, `.${baseName}.graft-lock`);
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
            message: `Output directory '${outDir}' already exists; Stage 1 build refuses to overwrite existing directories`,
          }),
        ],
      };
    }

    stagingDir = await fs.mkdtemp(path.join(parentDir, `.${baseName}.graft-stage-`));
    for (const a of artifactMap) {
      await fs.writeFile(path.join(stagingDir, a.name), a.content);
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
