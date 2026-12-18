import fs from "node:fs/promises";
import path from "node:path";
import { checkModule } from "./checker.js";
import type { ModuleCst } from "./cst.js";
import { makeDiagnostic, type ByteSpan, type Diagnostic, type LineIndex } from "./diagnostics.js";
import type { ModuleIr } from "./ir.js";
import { parseSource } from "./parser.js";
import type { BuildProfile } from "./profile.js";

export interface CheckedModule {
  cst: ModuleCst;
  ir: ModuleIr;
  lineIndex: LineIndex;
}

class ManifestError extends Error {
  constructor(message: string, readonly code: Diagnostic["code"] = "E_SYNTAX") {
    super(`slop.json: ${message}`);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readManifest(raw: Buffer, profile: BuildProfile): Map<string, string> {
  if (raw.length > profile.maxSourceBytes) throw new ManifestError("Manifest too large", "E_LIMIT");
  let text: string, data: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    data = JSON.parse(text);
  } catch {
    throw new ManifestError("Expected UTF-8 JSON");
  }
  // JSON.parse validates syntax but discards repeated keys. Walk just the
  // object delimiters and string tokens, comparing decoded keys per object.
  const stack: Set<string>[] = [];
  for (const [token, key] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*:?/g)) {
    if (token === "{") stack.push(new Set());
    else if (token === "}") stack.pop();
    else if (key && token.endsWith(":")) {
      const name = JSON.parse(key) as string;
      const keys = stack.at(-1)!;
      if (keys.has(name)) throw new ManifestError(`Duplicate key '${name}'`);
      keys.add(name);
    }
  }
  if (!isObject(data) || data.language !== profile.languageVersion || !isObject(data.modules) ||
      !Object.keys(data.modules).length || Object.keys(data).some(k => !["language", "modules", "adapters"].includes(k))) {
    throw new ManifestError(`Expected language '${profile.languageVersion}' and a nonempty modules object`);
  }
  if (Object.hasOwn(data, "adapters")) throw new ManifestError("Adapters are not supported", "E_UNSUPPORTED");
  const files = new Map<string, string>();
  const paths = new Set<string>();
  for (const name of Object.keys(data.modules).sort()) {
    const file = data.modules[name];
    if (typeof file !== "string" || !file.endsWith(".slop") || /[\\:\0]/.test(file) ||
        file.split("/").some(p => !p || p === "." || p === "..") || paths.has(file)) {
      throw new ManifestError(`Expected a distinct package-relative .slop path for '${name}'`);
    }
    if (Object.hasOwn(data.modules, `${name}.internal`)) {
      throw new ManifestError(`Module '${name}' conflicts with a generated file`, "E_NAME");
    }
    paths.add(file);
    files.set(name, file);
  }
  return files;
}

async function readInput(root: string, file: string) {
  let current = root;
  for (const segment of file.split("/")) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
      throw new ManifestError(`Not a regular package input: '${file}'`);
    }
  }
  return fs.readFile(current);
}

interface ParsedModule { cst: ModuleCst; lineIndex: LineIndex }

// Resolve imports before checking bodies, independently of manifest order.
function dependencyOrder(parsed: Map<string, ParsedModule>): string[] {
  const dependents = new Map<string, string[]>();
  const pending = new Map<string, number>();
  const ready: string[] = [];
  for (const [name, { cst }] of parsed) {
    pending.set(name, cst.uses.length);
    if (!cst.uses.length) ready.push(name);
    for (const { moduleName } of cst.uses) {
      if (!parsed.has(moduleName)) throw new ManifestError(`Unlisted import '${moduleName}' in '${name}'`, "E_NAME");
      if (!dependents.has(moduleName)) dependents.set(moduleName, []);
      dependents.get(moduleName)!.push(name);
    }
  }
  for (const name of ready) {
    for (const user of dependents.get(name) ?? []) {
      const remaining = pending.get(user)! - 1;
      pending.set(user, remaining);
      if (!remaining) ready.push(user);
    }
  }
  if (ready.length !== parsed.size) {
    const blocked = [...pending.keys()].filter(name => pending.get(name));
    throw new ManifestError(`Import cycle blocks: ${blocked.join(", ")}`, "E_NAME");
  }
  return ready;
}

// One slot per manifest entry, scoped to a single sequential editing session.
interface Slot {
  content: Buffer;
  parsed: ReturnType<typeof parseSource>;
  check?: { imports: ModuleIr[]; result: ReturnType<typeof checkModule> };
}
export class PackageCache {
  readonly slots = new Map<string, Slot>();
  readonly reused: string[] = [];
  private profile = "";
  begin(profile: BuildProfile) {
    this.reused.length = 0;
    const key = JSON.stringify(profile);
    if (this.profile !== key) this.slots.clear();
    this.profile = key;
  }
}

export async function checkPackage(root: string, profile: BuildProfile, cache = new PackageCache(),
  overlays?: ReadonlyMap<string, Buffer>) {
  cache.begin(profile);
  const diagnostics: Diagnostic[] = [];
  const entries: { relativePath: string; content: Buffer }[] = [];
  const modules: CheckedModule[] = [];
  let exitCode: 0 | 1 | 2 = 1;
  try {
    if ((await fs.lstat(path.resolve(root))).isSymbolicLink()) {
      throw new ManifestError("Package directory must not be a symlink");
    }
    const manifest = await readInput(root, "slop.json");
    entries.push({ relativePath: "slop.json", content: manifest });
    const parsed = new Map<string, ParsedModule>();
    const files = readManifest(manifest, profile);
    const paths = new Set(files.values());
    for (const key of cache.slots.keys()) if (!paths.has(key)) cache.slots.delete(key);
    for (const [name, relativePath] of files) {
      const content = overlays?.get(path.resolve(root, relativePath)) ?? await readInput(root, relativePath);
      entries.push({ relativePath, content });
      let slot = cache.slots.get(relativePath);
      if (!slot?.content.equals(content)) {
        slot = { content: Buffer.from(content), parsed: parseSource(relativePath, content, profile) };
        cache.slots.set(relativePath, slot);
      }
      const { cst, lineIndex, diagnostics: errors } = slot.parsed;
      diagnostics.push(...errors);
      if (!cst || !lineIndex) continue;
      if (cst.moduleDecl.name !== name) {
        throw new ManifestError(`Expected 'module ${name}' in '${relativePath}'`, "E_NAME");
      }
      parsed.set(name, { cst, lineIndex });
    }
    if (parsed.size !== files.size) return { exitCode, diagnostics, entries, modules };
    const checked = new Map<string, ModuleIr>();
    const ids = new Map<string, ByteSpan>();
    const labels = new Map<string, ByteSpan>();
    function unique(seen: Map<string, ByteSpan>, key: string, span: ByteSpan) {
      const first = seen.get(key);
      if (!first) {
        seen.set(key, span);
        return;
      }
      diagnostics.push(makeDiagnostic({
        code: seen === ids ? "E_DUPLICATE_ID" : "E_NAME", severity: "error", span,
        message: `Duplicate ${seen === ids ? "id" : "example label"} '${key}'`,
        related: [{ span: first, message: "First declared here" }],
      }));
    }
    for (const name of dependencyOrder(parsed)) {
      const { cst, lineIndex } = parsed.get(name)!;
      if (cst.uses.some(u => !checked.has(u.moduleName))) continue; // dependency failed
      const slot = cache.slots.get(files.get(name)!)!;
      // The CST is unchanged. Identity of direct imports captures transitive
      // edits too: each recheck builds fresh IR, even for a body-only edit.
      const imports = cst.uses.map(u => checked.get(u.moduleName)!);
      if (slot.check && imports.every((ir, i) => slot.check!.imports[i] === ir)) {
        cache.reused.push(name);
      } else {
        slot.check = { imports, result: checkModule(cst, profile, checked) };
      }
      const { result } = slot.check;
      diagnostics.push(...result.diagnostics);
      const { ir } = result;
      if (!ir) continue;
      for (const decl of [...ir.records, ...ir.enums, ...ir.functions]) {
        if (decl.ownerId) unique(ids, decl.ownerId, decl.span);
      }
      for (const ex of ir.examples) unique(labels, ex.label, ex.span);
      checked.set(name, ir);
      modules.push({ cst, ir, lineIndex });
    }
    if (!diagnostics.some(d => d.severity === "error")) exitCode = 0;
  } catch (err) {
    if (err instanceof ManifestError) {
      diagnostics.push(makeDiagnostic({ code: err.code, severity: "error", message: err.message }));
    } else if (err instanceof Error && "code" in err && "syscall" in err) {
      exitCode = 2;
      diagnostics.push(makeDiagnostic({ code: "E_IO", severity: "error", message: err.message }));
    } else throw err;
  }
  return { exitCode, diagnostics, entries, modules };
}
