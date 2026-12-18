import { readFile, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { checkSource, computeRevisionHash, type runCheckedExamples } from "./build.js";
import { checkPackage, PackageCache, type CheckedModule } from "./package.js";
import { DEFAULT_PROFILE } from "./profile.js";

// Node retains imported ESM forever. Keep generated modules off the watch
// thread, but send the checked snapshot rather than rereading changing files.
function examples(modules: CheckedModule[], isPackage: boolean) {
  return new Promise<Pick<Awaited<ReturnType<typeof runCheckedExamples>>, "passed" | "failed" | "results">>((resolve, reject) => {
    const worker = new Worker(new URL("./watch-worker.js", import.meta.url), {
      workerData: { isPackage, modules: modules.map(({ ir, lineIndex }) => ({ ir, text: lineIndex.text })) },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(new Error(`Example worker exited without results (${code})`)));
  });
}

export async function* watch(input: string, test: boolean) {
  const cache = new PackageCache();
  let last: string | undefined;
  // Poll bytes rather than relying on mtime or inode identity across atomic saves.
  for (;; await delay(300)) {
    const isPackage = (await stat(input).catch(() => null))?.isDirectory() ?? false;
    let snapshot: string, checked;
    if (isPackage) {
      const result = await checkPackage(input, DEFAULT_PROFILE, cache);
      const hash = computeRevisionHash(result.entries);
      snapshot = hash + JSON.stringify(result.diagnostics);
      checked = { ...result, revision: result.exitCode === 0 ? hash : null };
    } else {
      const raw = await readFile(input).catch((error: NodeJS.ErrnoException) => error);
      if (!Buffer.isBuffer(raw)) {
        snapshot = `io:${raw.message}`;
        if (last !== snapshot) yield { ok: false, revision: null, reused: [], diagnostics: [
          { code: "E_IO" as const, severity: "error" as const, message: raw.message }], tests: undefined };
        last = snapshot;
        continue;
      }
      snapshot = computeRevisionHash([{ relativePath: input, content: raw }]);
      if (last === snapshot) continue;
      const { ir, lineIndex, cst, revision, diagnostics, exitCode } = checkSource(input, raw);
      checked = { revision, diagnostics, exitCode, modules: ir && lineIndex && cst ? [{ ir, lineIndex, cst }] : [] };
    }
    if (last === snapshot) continue;
    last = snapshot;
    const { revision, diagnostics, exitCode, modules } = checked;
    const tests = test && exitCode === 0 ? await examples(modules, isPackage) : undefined;
    yield { ok: exitCode === 0 && !tests?.failed, revision, diagnostics, reused: isPackage ? [...cache.reused] : [], tests };
  }
}
