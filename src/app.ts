import { readFile } from "node:fs/promises";
import { formatType, typeKey, type FunctionIr, type ModuleIr, type SlopType } from "./ir.js";

// A small editable starting shape, not a claim that the preconditions hold.
function initialArgs(ir: ModuleIr, fn: FunctionIr) {
  let remaining = 256;
  function value(t: SlopType): unknown {
    if (--remaining < 0) return null;
    switch (t.kind) {
      case "Int": return 0;
      case "Bool": return false;
      case "String": return "";
      case "Unit": return { tag: "Unit" };
      case "ForeignError": return { tag: "Rejected" };
      case "Option": return { tag: "None" };
      case "Result": return { tag: "Ok", value: value(t.ok) };
      case "Vec": return [];
      case "Fn": return null;
      case "Record": case "Enum": {
        const d = ir.typeRegistry[typeKey(t.moduleName, t.name)]!;
        if (d.kind === "RecordDecl") return Object.fromEntries(d.fields.map(f => [f.name, value(f.type)]));
        const c = d.cases[0]!;
        return { tag: c.name, value: c.payloadType ? value(c.payloadType) : undefined };
      }
    }
  }
  return JSON.stringify(fn.params.map(p => value(p.type)), null, 2);
}

export async function addApp(ir: ModuleIr, fn: FunctionIr, add: (name: string, text: string) => void) {
  const signature = `[${fn.params.map(p => `${p.name}: ${formatType(p.type)}`).join(", ")}] -> ${formatType(fn.returnType)}`;
  add("public/entry.mjs", `import { slop } from "./modules/${ir.moduleName}.mjs";
export const name = ${JSON.stringify(`${ir.moduleName}.${fn.name}`)};
export const signature = ${JSON.stringify(signature)};
export const arity = ${fn.params.length};
export const initial = ${JSON.stringify(initialArgs(ir, fn))};
export const call = slop[${JSON.stringify(fn.name)}];
`);
  const data = await readFile(new URL("./data.js", import.meta.url), "utf8");
  add("public/data.mjs", data.replace(/^\/\/# sourceMappingURL=.*$/m, ""));
  for (const file of ["server.mjs", "index.html", "app.mjs", "invoke.mjs"]) {
    const source = await readFile(new URL(`../../hosts/${file}`, import.meta.url), "utf8");
    add(file === "server.mjs" ? file : `public/${file}`, source);
  }
}
