import { parentPort, workerData } from "node:worker_threads";
import { LineIndex } from "./diagnostics.js";
import type { ModuleIr } from "./ir.js";
import { executeExamples, executePackageExamples, loadExecutable } from "./execute.js";

const modules = workerData.modules.map(({ ir, text }: { ir: ModuleIr; text: string }) =>
  ({ ir, lineIndex: new LineIndex(Buffer.from(text), text) }));
const results = workerData.isPackage ? await executePackageExamples(modules)
  : executeExamples(await loadExecutable(modules[0].ir, modules[0].lineIndex));
const passed = results.filter(r => r.outcome === "pass").length;
parentPort!.postMessage({ passed, failed: results.length - passed, results });
