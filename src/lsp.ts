import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSource } from "./build.js";
import { LineIndex, type Diagnostic } from "./diagnostics.js";
import { formatSource } from "./format.js";
import { checkPackage, PackageCache } from "./package.js";
import { DEFAULT_PROFILE } from "./profile.js";

interface Document { uri: string; version: number; text: string }
interface Message {
  id?: number | string;
  method: string;
  params?: { textDocument?: Document; contentChanges?: { text: string; range?: unknown }[] };
}

function send(body: object) {
  const json = JSON.stringify({ jsonrpc: "2.0", ...body });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
}

// Count bytes, not UTF-16 characters; frames may be split or coalesced.
async function* messages(): AsyncGenerator<Message> {
  let pending = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const end = pending.indexOf("\r\n\r\n");
      if (end < 0) {
        if (pending.length > 8192) throw new Error("Invalid LSP header");
        break;
      }
      const header = pending.toString("ascii", 0, end);
      const size = Number(/^Content-Length:\s*(\d+)\s*$/im.exec(header)?.[1]);
      if (!Number.isSafeInteger(size) || size > 16 * 1024 * 1024) throw new Error("Invalid LSP length");
      const next = end + 4 + size;
      if (pending.length < next) break;
      const body = pending.toString("utf8", end + 4, next);
      pending = pending.subarray(next);
      try { yield JSON.parse(body); }
      catch { send({ id: null, error: { code: -32700, message: "Parse error" } }); }
    }
  }
}

async function packageRoot(file: string) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (await lstat(join(dir, "slop.json")).catch(() => null)) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

const start = { line: 0, character: 0 };
function position(index: LineIndex, byte: number) {
  const { line, utf16Column } = index.positionAtByte(byte);
  return { line: line - 1, character: utf16Column };
}
function publish(doc: Document, errors: Diagnostic[]) {
  const index = new LineIndex(Buffer.from(doc.text), doc.text);
  const diagnostics = errors.map(({ span, code, severity, message }) => ({
    source: "slop", message, code, severity: severity === "error" ? 1 : 2,
    range: span ? { start: position(index, span.startByte), end: position(index, span.endByte) } : { start, end: start },
  }));
  send({ method: "textDocument/publishDiagnostics", params: { uri: doc.uri, version: doc.version, diagnostics } });
}

class Workspace {
  readonly open = new Map<string, Document>();
  readonly caches = new Map<string, PackageCache>();

  async refresh() {
    const overlays = new Map<string, Buffer>();
    const packages = new Map<string, string[]>();
    for (const [file, doc] of this.open) {
      const root = await packageRoot(file);
      const bytes = Buffer.from(doc.text);
      if (!root) {
        publish(doc, checkSource(file, bytes).diagnostics);
        continue;
      }
      overlays.set(file, bytes);
      if (!packages.has(root)) packages.set(root, []);
      packages.get(root)!.push(file);
    }
    for (const root of this.caches.keys()) if (!packages.has(root)) this.caches.delete(root);
    for (const [root, files] of packages) {
      const cache = this.caches.get(root) ?? new PackageCache();
      this.caches.set(root, cache);
      const { entries, diagnostics } = await checkPackage(root, DEFAULT_PROFILE, cache, overlays);
      const listed = new Set(entries.map(e => resolve(root, e.relativePath)));
      for (const file of files) {
        const errors = diagnostics.filter(d => !d.span || resolve(root, d.span.file) === file);
        if (!listed.has(file) && !errors.length) errors.push(...checkSource(file, overlays.get(file)!).diagnostics);
        publish(this.open.get(file)!, errors);
      }
    }
  }
}

export async function serve(): Promise<number> {
  const workspace = new Workspace();
  let initialized = false, shutdown = false;
  for await (const { id, method, params } of messages()) {
    const error = (code: number, message: string) => {
      if (id !== undefined) send({ id, error: { code, message } });
    };
    if (method === "exit") return shutdown ? 0 : 1;
    if (shutdown) { error(-32600, "Shut down"); continue; }
    if (method === "initialize" && !initialized) {
      initialized = true;
      send({ id, result: { capabilities: { positionEncoding: "utf-16", documentFormattingProvider: true,
        textDocumentSync: { openClose: true, change: 1, save: true } } } });
      continue;
    }
    if (!initialized) { error(-32002, "Not initialized"); continue; }
    if (method === "shutdown") { shutdown = true; send({ id, result: null }); continue; }
    const doc = params?.textDocument;
    if (!doc) { error(-32601, "Method not found"); continue; }
    let file: string;
    try { file = fileURLToPath(doc.uri); } catch { error(-32602, "Expected file URI"); continue; }
    const current = workspace.open.get(file);
    if (method === "textDocument/formatting") {
      if (!current) { error(-32602, "Document not open"); continue; }
      const bytes = Buffer.from(current.text);
      const formatted = await formatSource(file, bytes);
      const end = position(new LineIndex(bytes, current.text), bytes.length);
      send({ id, result: formatted.ok && formatted.changed ? [{ range: { start, end }, newText: formatted.source }] : [] });
      continue;
    }
    if (method === "textDocument/didOpen" && typeof doc.text === "string") workspace.open.set(file, doc);
    else if (method === "textDocument/didChange" && current) {
      const change = params?.contentChanges?.at(-1);
      if (!change || change.range || typeof change.text !== "string" || doc.version <= current.version) continue;
      workspace.open.set(file, { ...doc, text: change.text });
    } else if (method === "textDocument/didClose" && current) {
      workspace.open.delete(file);
      publish(current, []);
    } else if (method !== "textDocument/didSave") { error(-32601, "Method not found"); continue; }
    await workspace.refresh();
  }
  return 0;
}
