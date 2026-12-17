import { readFile } from "node:fs/promises";
import { parseData } from "./behaviour.js";
import { checkProject } from "./build.js";
import { loadExecutable, loadPackageExecutable, runtimeFailure } from "./execute.js";
import { typesEqual, type ModuleIr } from "./ir.js";

// Check nominal state identity, not just the shape of its JavaScript value.
function isMachine(ir: ModuleIr): boolean {
  const find = (name: string) => ir.functions.find(f => f.exported && f.name === name);
  const init = find("init"), update = find("update"), view = find("view");
  if (!init || !update || !view || init.params.length || update.params.length !== 2 || view.params.length !== 1) return false;
  const state = init.returnType;
  return typesEqual(state, update.params[0]!.type) && typesEqual(state, update.returnType) && typesEqual(state, view.params[0]!.type);
}

export async function simulate(input: string, eventsFile: string, moduleName: string | undefined,
  emit: (frame: { step: number; view: unknown }) => Promise<void>) {
  const project = await checkProject(input);
  if (!project.ok) return { ok: false, exitCode: project.exitCode, diagnostics: project.diagnostics };
  const candidates = project.modules.filter(({ ir }) => (moduleName === undefined || ir.moduleName === moduleName) && isMachine(ir));
  if (candidates.length !== 1) {
    const message = candidates.length ? "Multiple state machines; select one with --module NAME"
      : "Expected exported init [] -> S, update [S, Event] -> S and view [S] -> Output in the same module";
    return { ok: false, exitCode: 1, message };
  }
  const { ir, lineIndex } = candidates[0]!;
  let text: string;
  try {
    text = await readFile(eventsFile, "utf8");
  } catch {
    return { ok: false, exitCode: 2, message: `Cannot read events file: ${eventsFile}` };
  }
  let events: unknown;
  try {
    events = parseData(text);
  } catch (error) {
    return { ok: false, exitCode: 1, message: error instanceof SyntaxError ? "Invalid events JSON" : (error as Error).message };
  }
  if (!Array.isArray(events)) return { ok: false, exitCode: 1, message: "Expected a JSON array of events" };
  const { slop } = project.isPackage ? await loadPackageExecutable(project.modules, ir.moduleName)
    : await loadExecutable(ir, lineIndex);
  const source = { module: ir.moduleName, revision: project.revision };
  let state: unknown;
  for (let step = 0; step <= events.length; step++) {
    // Each invocation uses the ordinary facade, including all checks and a fresh budget.
    let phase = step === 0 ? "init" : "update";
    let view: unknown;
    try {
      state = step === 0 ? await slop.init!() : await slop.update!(state, events[step - 1]);
      phase = "view";
      view = await slop.view!(state);
    } catch (error) {
      return { ...source, ok: false, exitCode: 1, step, phase, ...runtimeFailure(error) };
    }
    await emit({ step, view });
  }
  return { ...source, ok: true, exitCode: 0, events: events.length };
}
