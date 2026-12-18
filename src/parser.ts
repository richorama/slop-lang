import type {
  BodyClauseCst,
  ChangeCst,
  CondCaseCst,
  ContractClauseCst,
  DeclCst,
  DefnDeclCst,
  EnumCaseDeclCst,
  EnumDeclCst,
  ExampleDeclCst,
  ExportDeclCst,
  ExprCst,
  FieldInitCst,
  IdClauseCst,
  MatchArmCst,
  ModuleCst,
  ModuleDeclCst,
  ParamCst,
  PatternCst,
  RecordDeclCst,
  RecordFieldDeclCst,
  TypeCst,
  UseDeclCst,
} from "./cst.js";
import { LineIndex, makeDiagnostic, type ByteSpan, type Diagnostic } from "./diagnostics.js";
import { lex, type Token } from "./lexer.js";
import type { BuildProfile } from "./profile.js";

export interface ParseResult {
  /** Angle operators consumed as type punctuation, not comparisons. */
  typeAngles: ReadonlySet<Token>;
  cst: ModuleCst | null;
  lineIndex: LineIndex | null;
  text: string;
  diagnostics: Diagnostic[];
}

interface LogicalLine {
  indent: number;
  tokens: Token[];
  spansMultiplePhysicalLines: boolean;
  children: LogicalLine[];
}

function mergeSpan(a: ByteSpan, b: ByteSpan): ByteSpan {
  return {
    file: a.file,
    startByte: a.startByte,
    endByte: b.endByte,
    startLine: a.startLine,
    startColumn: a.startColumn,
    endLine: b.endLine,
    endColumn: b.endColumn,
  };
}

/** @internal Also used as the bootstrap layout oracle, before parsing declarations. */
export function buildLogicalLines(
  tokens: Token[],
  profile: BuildProfile,
  diagnostics: Diagnostic[],
): LogicalLine[] {
  const flatLines: LogicalLine[] = [];
  let current: LogicalLine | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;

  for (const tok of tokens) {
    if (tok.firstOnLine && parenDepth === 0 && bracketDepth === 0) {
      current = {
        indent: tok.lineIndent,
        tokens: [tok],
        spansMultiplePhysicalLines: false,
        children: [],
      };
      flatLines.push(current);
    } else {
      if (!current) {
        current = {
          indent: tok.lineIndent,
          tokens: [tok],
          spansMultiplePhysicalLines: false,
          children: [],
        };
        flatLines.push(current);
      } else {
        if (tok.firstOnLine) {
          current.spansMultiplePhysicalLines = true;
        }
        current.tokens.push(tok);
      }
    }

    if (tok.kind === "lparen") {
      parenDepth += 1;
      if (parenDepth + bracketDepth > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Delimiter nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: tok.span,
          }),
        );
      }
    } else if (tok.kind === "rparen") {
      if (parenDepth === 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: "Unexpected closing ')'",
            span: tok.span,
          }),
        );
      } else {
        parenDepth -= 1;
      }
    } else if (tok.kind === "lbracket") {
      bracketDepth += 1;
      if (parenDepth + bracketDepth > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Delimiter nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: tok.span,
          }),
        );
      }
    } else if (tok.kind === "rbracket") {
      if (bracketDepth === 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_SYNTAX",
            severity: "error",
            message: "Unexpected closing ']'",
            span: tok.span,
          }),
        );
      } else {
        bracketDepth -= 1;
      }
    }
  }

  if (parenDepth > 0 || bracketDepth > 0) {
    const last = tokens[tokens.length - 1];
    diagnostics.push(
      makeDiagnostic({
        code: "E_SYNTAX",
        severity: "error",
        message: parenDepth > 0 ? "Unclosed '('" : "Unclosed '['",
        span: last?.span,
      }),
    );
  }

  // Build indent tree enforcing exact 2-space increments and valid dedents
  const roots: LogicalLine[] = [];
  const stack: LogicalLine[] = [];

  for (const line of flatLines) {
    const firstTok = line.tokens[0]!;
    if (line.indent % 2 !== 0) {
      diagnostics.push(
        makeDiagnostic({
          code: "E_LAYOUT",
          severity: "error",
          message: `Invalid indentation (${line.indent} spaces); indentation must be a multiple of 2 spaces`,
          span: firstTok.span,
        }),
      );
      continue;
    }

    if (stack.length === 0) {
      if (line.indent !== 0) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LAYOUT",
            severity: "error",
            message: "Top-level declarations must start at column 1 (0 spaces)",
            span: firstTok.span,
          }),
        );
        continue;
      }
      roots.push(line);
      stack.push(line);
      continue;
    }

    const top = stack[stack.length - 1]!;
    if (line.indent === top.indent) {
      stack.pop();
      if (stack.length === 0) {
        roots.push(line);
      } else {
        stack[stack.length - 1]!.children.push(line);
      }
      stack.push(line);
    } else if (line.indent === top.indent + 2) {
      if (stack.length + 1 > profile.maxSyntaxNesting) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LIMIT",
            severity: "error",
            message: `Layout nesting exceeds maxSyntaxNesting (${profile.maxSyntaxNesting})`,
            span: firstTok.span,
          }),
        );
        continue;
      }
      top.children.push(line);
      stack.push(line);
    } else if (line.indent > top.indent + 2) {
      diagnostics.push(
        makeDiagnostic({
          code: "E_LAYOUT",
          severity: "error",
          message: `Unexpected indentation jump from ${top.indent} to ${line.indent} spaces; child blocks must increase by exactly 2 spaces`,
          span: firstTok.span,
        }),
      );
    } else {
      // Dedent: must match an active open level
      while (stack.length > 0 && stack[stack.length - 1]!.indent > line.indent) {
        stack.pop();
      }
      if (stack.length === 0 || stack[stack.length - 1]!.indent !== line.indent) {
        diagnostics.push(
          makeDiagnostic({
            code: "E_LAYOUT",
            severity: "error",
            message: `Dedent to ${line.indent} spaces does not match any enclosing block level`,
            span: firstTok.span,
          }),
        );
        continue;
      }
      stack.pop();
      if (stack.length === 0) {
        roots.push(line);
      } else {
        stack[stack.length - 1]!.children.push(line);
      }
      stack.push(line);
    }
  }

  return roots;
}

class Parser {
  readonly typeAngles = new Set<Token>();

  constructor(
    private readonly file: string,
    private readonly profile: BuildProfile,
    readonly diagnostics: Diagnostic[],
  ) {}

  private err(code: Diagnostic["code"], message: string, span?: ByteSpan): void {
    this.diagnostics.push(makeDiagnostic({ code, severity: "error", message, span }));
  }

  parseChange(tokens: Token[]): ChangeCst | null {
    const roots = buildLogicalLines(tokens, this.profile, this.diagnostics);
    const root = roots[0];
    if (roots.length !== 1 || root?.tokens.length !== 2 || root.tokens[0]?.raw !== "change" ||
        (root.tokens[1]?.kind !== "name" && root.tokens[1]?.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected one 'change <function>' request", roots[1]?.tokens[0]?.span ?? tokens[0]?.span);
      return null;
    }
    const change: ChangeCst = { target: root.tokens[1], definitions: [], preservePolicy: false, clauses: [] };
    for (const line of root.children) {
      const keyword = line.tokens[0]!;
      const second = line.tokens[1];
      if (keyword.raw === "define") {
        if (change.preservePolicy || change.limits || change.scaling || change.clauses.length) {
          this.err("E_SYNTAX", "Definitions must precede all obligations", keyword.span);
          return null;
        }
        if (change.definitions.length >= 32) {
          this.err("E_LIMIT", "Expected at most 32 change definitions", keyword.span);
          return null;
        }
        if (second?.kind !== "name" || line.tokens.length !== 2 || line.children.length !== 1) {
          this.err("E_SYNTAX", "Expected 'define <name>' with one indented expression", keyword.span);
          return null;
        }
        const value = this.parseLineExpr(line.children[0]!);
        if (!value) return null;
        change.definitions.push({ name: second, value });
        continue;
      }
      if (keyword.raw === "expect") {
        const named = line.tokens.length === 5 && line.tokens[3]?.raw === "by" && line.tokens[4]?.kind === "name";
        if (second?.raw !== "scaling" || line.tokens[2]?.raw !== "linear" ||
            (line.tokens.length !== 3 && !named) || line.children.length) {
          this.err("E_SYNTAX", "Expected 'expect scaling linear [by <parameter>]'", keyword.span);
        } else if (change.scaling) {
          this.err("E_SYNTAX", "Duplicate scaling expectation", keyword.span);
        } else {
          change.scaling = { by: line.tokens[4]?.raw };
        }
        continue;
      }
      if (keyword.raw === "limit") {
        const metric = second?.raw === "fuel-increase" ? "fuel" : second?.raw === "copy-increase" ? "vectorCopies" : undefined;
        const amount = line.tokens[2];
        if (!metric || amount?.kind !== "percent" || line.tokens.length !== 3 || line.children.length) {
          this.err("E_SYNTAX", "Expected 'limit fuel-increase <N>%' or 'limit copy-increase <N>%'", keyword.span);
        } else if (change.limits?.[metric] !== undefined) {
          this.err("E_SYNTAX", `Duplicate ${second!.raw} limit`, keyword.span);
        } else if (!Number.isSafeInteger(Number(amount.intValue))) {
          this.err("E_LIMIT", "Cost percentage exceeds the safe integer range", amount.span);
        } else {
          change.limits ??= {};
          change.limits[metric] = Number(amount.intValue);
        }
        continue;
      }
      const preserve = keyword.raw === "preserve";
      if (preserve && second?.raw === "rejection-policy" && line.tokens.length === 2 && !line.children.length) {
        if (change.preservePolicy) this.err("E_SYNTAX", "Duplicate policy obligation", keyword.span);
        change.preservePolicy = true;
        continue;
      }
      if (!preserve && keyword.raw !== "ensure") {
        this.err("E_SYNTAX", "Expected 'define', 'limit', 'expect', 'preserve' or 'ensure'", keyword.span);
        continue;
      }
      let guard: ExprCst | undefined;
      if (second?.raw === "when") {
        if (line.tokens.length < 3) {
          this.err("E_SYNTAX", "Expected an input predicate after 'when'", second.span);
          continue;
        }
        const expr = this.parseInlineCompound(line.tokens.slice(2), false);
        if (!expr) return null;
        guard = expr;
      }
      if (preserve) {
        if ((second && !guard) || line.children.length) {
          this.err("E_SYNTAX", "Expected 'preserve [when <input predicate>]'", keyword.span);
        }
        change.clauses.push({ keyword, guard });
      } else {
        const clause = this.parseContractClause(guard ? { ...line, tokens: [keyword] } : line, "EnsuresClause");
        if (!clause) return null;
        change.clauses.push({ keyword, guard, predicate: clause.predicate });
      }
    }
    if (!change.clauses.length || change.clauses.length > 32) {
      this.err("E_LIMIT", "Expected 1 to 32 preserve/ensure value clauses", change.target.span);
    }
    return change;
  }

  parseModule(tokens: Token[], trailingTrivia: string): ModuleCst | null {
    const roots = buildLogicalLines(tokens, this.profile, this.diagnostics);
    if (roots.length === 0) {
      if (this.diagnostics.length === 0) {
        this.err("E_SYNTAX", "Empty source file; expected 'module <name>' declaration");
      }
      return null;
    }

    let idx = 0;
    const first = roots[0]!;
    const moduleDecl = this.parseModuleDecl(first);
    if (!moduleDecl) return null;
    idx += 1;

    const uses: UseDeclCst[] = [];
    const exports: ExportDeclCst[] = [];
    const declarations: DeclCst[] = [];
    let phase: "imports" | "exports" | "decls" = "imports";

    for (; idx < roots.length; idx++) {
      const line = roots[idx]!;
      const head = line.tokens[0]!;
      if (head.kind === "name" && head.raw === "module") {
        this.err("E_SYNTAX", "Only one 'module' declaration is permitted per file", head.span);
        continue;
      }
      if (head.kind === "name" && head.raw === "use") {
        if (phase !== "imports") {
          this.err("E_SYNTAX", "'use' declarations must precede exports and declarations", head.span);
          continue;
        }
        const u = this.parseUseDecl(line);
        if (u) uses.push(u);
        continue;
      }
      if (head.kind === "name" && head.raw === "export") {
        if (phase === "decls") {
          this.err("E_SYNTAX", "'export' declarations must precede value/type declarations", head.span);
          continue;
        }
        phase = "exports";
        const exp = this.parseExportDecl(line);
        if (exp) exports.push(exp);
        continue;
      }
      phase = "decls";
      if (head.kind === "name" && head.raw === "defadapter") {
        this.err("E_UNSUPPORTED", "'defadapter' declarations are not supported in Stage 2 (planned for Stage 3)", head.span);
        continue;
      }
      if (head.kind === "name" && head.raw === "record") {
        const rec = this.parseRecordDecl(line);
        if (rec) declarations.push(rec);
        continue;
      }
      if (head.kind === "name" && head.raw === "enum") {
        const en = this.parseEnumDecl(line);
        if (en) declarations.push(en);
        continue;
      }
      if (head.kind === "name" && head.raw === "example") {
        const ex = this.parseExampleDecl(line);
        if (ex) declarations.push(ex);
        continue;
      }
      if (head.kind === "name" && head.raw === "defn") {
        const defn = this.parseDefn(line);
        if (defn) declarations.push(defn);
        continue;
      }
      this.err("E_SYNTAX", `Unexpected top-level form '${head.raw}'`, head.span);
    }

    const lastTok = tokens[tokens.length - 1]!;
    const firstTok = tokens[0]!;
    return {
      kind: "Module",
      file: this.file,
      tokens,
      trailingTrivia,
      moduleDecl,
      uses,
      exports,
      declarations,
      span: mergeSpan(firstTok.span, lastTok.span),
    };
  }

  private parseModuleDecl(line: LogicalLine): ModuleDeclCst | null {
    const [kw, nameTok, ...rest] = line.tokens;
    if (!kw || kw.kind !== "name" || kw.raw !== "module") {
      this.err("E_SYNTAX", "File must begin with 'module <name>'", kw?.span);
      return null;
    }
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'module' declaration cannot have child forms", line.children[0]!.tokens[0]!.span);
    }
    if (!nameTok || (nameTok.kind !== "name" && nameTok.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected module name after 'module'", nameTok?.span ?? kw.span);
      return null;
    }
    if (rest.length > 0) {
      this.err("E_SYNTAX", `Unexpected trailing token '${rest[0]!.raw}' in module declaration`, rest[0]!.span);
    }
    return {
      kind: "ModuleDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      span: mergeSpan(kw.span, nameTok.span),
    };
  }

  private parseUseDecl(line: LogicalLine): UseDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'use' declaration cannot have child forms", line.children[0]!.tokens[0]!.span);
    }
    const modTok = toks[1];
    if (!modTok || (modTok.kind !== "name" && modTok.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected module name after 'use'", modTok?.span ?? kw.span);
      return null;
    }
    if (toks[2]?.kind !== "lbracket") {
      this.err("E_SYNTAX", "Expected '[' import list in 'use module [name ...]'", toks[2]?.span ?? modTok.span);
      return null;
    }
    const nameTokens: Token[] = [];
    const names: string[] = [];
    let pos = 3;
    while (pos < toks.length && toks[pos]!.kind !== "rbracket") {
      const t = toks[pos]!;
      if (t.kind === "comma") {
        this.err("E_SYNTAX", "'use' import lists are whitespace-separated, not comma-separated", t.span);
        return null;
      }
      if (t.kind !== "name") {
        this.err("E_SYNTAX", `Invalid imported symbol '${t.raw}' in 'use'`, t.span);
        return null;
      }
      nameTokens.push(t);
      names.push(t.raw);
      pos += 1;
    }
    const closeTok = toks[pos];
    if (!closeTok || closeTok.kind !== "rbracket") {
      this.err("E_SYNTAX", "Expected ']' closing 'use' import list", toks[pos - 1]?.span ?? kw.span);
      return null;
    }
    if (pos + 1 < toks.length) {
      this.err("E_SYNTAX", `Unexpected trailing token '${toks[pos + 1]!.raw}' in 'use'`, toks[pos + 1]!.span);
    }
    if (names.length === 0) {
      this.err("E_SYNTAX", "'use' import list must name at least one symbol", kw.span);
      return null;
    }
    return {
      kind: "UseDecl",
      keywordToken: kw,
      moduleToken: modTok,
      moduleName: modTok.raw,
      nameTokens,
      names,
      span: mergeSpan(kw.span, closeTok.span),
    };
  }

  private parseExportDecl(line: LogicalLine): ExportDeclCst | null {
    const [kw, ...nameTokens] = line.tokens;
    if (!kw) return null;
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'export' declaration cannot have child forms", line.children[0]!.tokens[0]!.span);
    }
    if (nameTokens.length === 0) {
      this.err("E_SYNTAX", "'export' requires at least one declaration name", kw.span);
      return null;
    }
    const names: string[] = [];
    for (const tok of nameTokens) {
      if (tok.kind !== "name") {
        this.err("E_SYNTAX", `Invalid export name '${tok.raw}'`, tok.span);
        return null;
      }
      names.push(tok.raw);
    }
    return {
      kind: "ExportDecl",
      keywordToken: kw,
      nameTokens,
      names,
      span: mergeSpan(kw.span, nameTokens[nameTokens.length - 1]!.span),
    };
  }

  private parseIdClause(child: LogicalLine): IdClauseCst | null {
    const cHead = child.tokens[0]!;
    if (child.children.length > 0) {
      this.err("E_LAYOUT", "'id' clause cannot have child forms", child.children[0]!.tokens[0]!.span);
    }
    const valTok = child.tokens[1];
    if (!valTok || valTok.kind !== "string" || child.tokens.length !== 2) {
      this.err("E_SYNTAX", "'id' clause must be 'id \"UUID\"'", valTok?.span ?? cHead.span);
      return null;
    }
    return {
      kind: "IdClause",
      keywordToken: cHead,
      valueToken: valTok,
      value: valTok.stringValue!,
      span: mergeSpan(cHead.span, valTok.span),
    };
  }

  private parseRecordDecl(line: LogicalLine): RecordDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    const nameTok = toks[1];
    if (!nameTok || nameTok.kind !== "name" || toks.length !== 2) {
      this.err("E_SYNTAX", "Expected 'record <Name>'", nameTok?.span ?? kw.span);
      return null;
    }
    let idClause: IdClauseCst | undefined;
    const fields: RecordFieldDeclCst[] = [];

    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind === "name" && cHead.raw === "id") {
        if (idClause || fields.length > 0) {
          this.err("E_SYNTAX", "'id' clause must appear at most once and before record fields", cHead.span);
          continue;
        }
        const parsedId = this.parseIdClause(child);
        if (parsedId) idClause = parsedId;
        continue;
      }
      if (child.children.length > 0) {
        this.err("E_LAYOUT", "Record field declaration cannot have child forms", child.children[0]!.tokens[0]!.span);
      }
      if (cHead.kind !== "annotation") {
        this.err("E_SYNTAX", `Expected record field 'name: Type', found '${cHead.raw}'`, cHead.span);
        continue;
      }
      const fieldName = cHead.raw.slice(0, -1);
      const parsedType = this.parseTypeFromSlice(child.tokens, 1);
      if (!parsedType) continue;
      if (parsedType.next !== child.tokens.length) {
        this.err(
          "E_SYNTAX",
          `Unexpected trailing token '${child.tokens[parsedType.next]!.raw}' in record field declaration`,
          child.tokens[parsedType.next]!.span,
        );
        continue;
      }
      fields.push({
        kind: "RecordFieldDecl",
        nameToken: cHead,
        name: fieldName,
        type: parsedType.type,
        span: mergeSpan(cHead.span, parsedType.type.span),
      });
    }

    if (fields.length === 0) {
      this.err("E_SYNTAX", `'record ${nameTok.raw}' must declare at least one field`, kw.span);
      return null;
    }
    return {
      kind: "RecordDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      idClause,
      fields,
      span: mergeSpan(kw.span, fields[fields.length - 1]!.span),
    };
  }

  private parseEnumDecl(line: LogicalLine): EnumDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    const nameTok = toks[1];
    if (!nameTok || nameTok.kind !== "name" || toks.length !== 2) {
      this.err("E_SYNTAX", "Expected 'enum <Name>'", nameTok?.span ?? kw.span);
      return null;
    }
    let idClause: IdClauseCst | undefined;
    const cases: EnumCaseDeclCst[] = [];

    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind === "name" && cHead.raw === "id") {
        if (idClause || cases.length > 0) {
          this.err("E_SYNTAX", "'id' clause must appear at most once and before enum cases", cHead.span);
          continue;
        }
        const parsedId = this.parseIdClause(child);
        if (parsedId) idClause = parsedId;
        continue;
      }
      if (child.children.length > 0) {
        this.err("E_LAYOUT", "Enum case declaration cannot have child forms", child.children[0]!.tokens[0]!.span);
      }
      if (cHead.kind !== "name") {
        this.err("E_SYNTAX", `Expected enum case name, found '${cHead.raw}'`, cHead.span);
        continue;
      }
      if (child.tokens.length === 1) {
        cases.push({ kind: "EnumCaseDecl", nameToken: cHead, name: cHead.raw, span: cHead.span });
      } else {
        const parsedType = this.parseTypeFromSlice(child.tokens, 1);
        if (!parsedType) continue;
        if (parsedType.next !== child.tokens.length) {
          this.err(
            "E_SYNTAX",
            `Enum case '${cHead.raw}' accepts at most one payload type; use a record for multiple fields`,
            child.tokens[parsedType.next]!.span,
          );
          continue;
        }
        cases.push({
          kind: "EnumCaseDecl",
          nameToken: cHead,
          name: cHead.raw,
          payloadType: parsedType.type,
          span: mergeSpan(cHead.span, parsedType.type.span),
        });
      }
    }

    if (cases.length === 0) {
      this.err("E_SYNTAX", `'enum ${nameTok.raw}' must declare at least one case`, kw.span);
      return null;
    }
    return {
      kind: "EnumDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      idClause,
      cases,
      span: mergeSpan(kw.span, cases[cases.length - 1]!.span),
    };
  }

  private parseExampleDecl(line: LogicalLine): ExampleDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    const labelTok = toks[1];
    if (!labelTok || labelTok.kind !== "string" || toks.length !== 2) {
      this.err("E_SYNTAX", "Expected 'example \"label\"'", labelTok?.span ?? kw.span);
      return null;
    }
    if (line.children.length !== 1) {
      this.err("E_LAYOUT", "'example' must contain exactly one indented Bool expression", kw.span);
      return null;
    }
    const expr = this.parseLineExpr(line.children[0]!);
    if (!expr) return null;
    return {
      kind: "ExampleDecl",
      keywordToken: kw,
      labelToken: labelTok,
      label: labelTok.stringValue!,
      expr,
      span: mergeSpan(kw.span, expr.span),
    };
  }

  private parseTypeFromSlice(tokens: Token[], start: number): { type: TypeCst; next: number } | null {
    const tok = tokens[start];
    if (!tok || (tok.kind !== "name" && tok.kind !== "qualified_name")) {
      this.err("E_SYNTAX", "Expected type name", tok?.span);
      return null;
    }
    let pos = start + 1;

    if (tok.kind === "name" && tok.raw === "Fn") {
      if (pos >= tokens.length || tokens[pos]!.kind !== "operator" || tokens[pos]!.raw !== "<") {
        this.err("E_SYNTAX", "Expected 'Fn<[ParamType, ...], ReturnType>'", tok.span);
        return null;
      }
      pos += 1;
      if (pos >= tokens.length || tokens[pos]!.kind !== "lbracket") {
        this.err("E_SYNTAX", "Expected '[' parameter type list in 'Fn<[...], R>'", tokens[pos]?.span ?? tok.span);
        return null;
      }
      pos += 1;
      const params: TypeCst[] = [];
      if (tokens[pos]?.kind !== "rbracket") {
        while (pos < tokens.length) {
          const p = this.parseTypeFromSlice(tokens, pos);
          if (!p) return null;
          params.push(p.type);
          pos = p.next;
          if (tokens[pos]?.kind === "comma") {
            pos += 1;
            if (tokens[pos]?.kind === "rbracket") {
              this.err("E_SYNTAX", "Trailing comma is not permitted in Fn parameter types", tokens[pos]!.span);
              return null;
            }
            continue;
          }
          break;
        }
      }
      if (pos >= tokens.length || tokens[pos]!.kind !== "rbracket") {
        this.err("E_SYNTAX", "Expected ']' closing Fn parameter types", tokens[pos]?.span ?? tok.span);
        return null;
      }
      pos += 1;
      if (pos >= tokens.length || tokens[pos]!.kind !== "comma") {
        this.err("E_SYNTAX", "Expected ',' before Fn return type", tokens[pos]?.span ?? tok.span);
        return null;
      }
      pos += 1;
      const ret = this.parseTypeFromSlice(tokens, pos);
      if (!ret) return null;
      pos = ret.next;
      if (pos >= tokens.length || tokens[pos]!.kind !== "operator" || tokens[pos]!.raw !== ">") {
        this.err("E_SYNTAX", "Expected '>' closing Fn type", tokens[pos]?.span ?? tok.span);
        return null;
      }
      this.typeAngles.add(tokens[start + 1]!);
      this.typeAngles.add(tokens[pos]!);
      const endSpan = tokens[pos]!.span;
      pos += 1;
      return {
        type: {
          kind: "FnType",
          nameToken: tok,
          params,
          returnType: ret.type,
          span: mergeSpan(tok.span, endSpan),
        },
        next: pos,
      };
    }

    const args: TypeCst[] = [];
    let endSpan = tok.span;
    if (pos < tokens.length && tokens[pos]!.kind === "operator" && tokens[pos]!.raw === "<") {
      pos += 1;
      while (pos < tokens.length) {
        const arg = this.parseTypeFromSlice(tokens, pos);
        if (!arg) return null;
        args.push(arg.type);
        pos = arg.next;
        if (pos < tokens.length && tokens[pos]!.kind === "comma") {
          pos += 1;
          continue;
        }
        break;
      }
      if (pos >= tokens.length || tokens[pos]!.kind !== "operator" || tokens[pos]!.raw !== ">") {
        this.err("E_SYNTAX", "Expected '>' closing generic type arguments", tokens[pos]?.span ?? tok.span);
        return null;
      }
      this.typeAngles.add(tokens[start + 1]!);
      this.typeAngles.add(tokens[pos]!);
      endSpan = tokens[pos]!.span;
      pos += 1;
    }
    return {
      type: {
        kind: "TypeRef",
        nameToken: tok,
        name: tok.raw,
        args,
        span: mergeSpan(tok.span, endSpan),
      },
      next: pos,
    };
  }

  private parseParamList(
    toks: Token[],
    startPos: number,
    ownerKw: Token,
  ): { params: ParamCst[]; next: number } | null {
    let pos = startPos;
    if (!toks[pos] || toks[pos]!.kind !== "lbracket") {
      this.err("E_SYNTAX", `Expected '[' parameter list in '${ownerKw.raw}' header`, toks[pos]?.span ?? ownerKw.span);
      return null;
    }
    pos += 1;
    const params: ParamCst[] = [];
    if (toks[pos]?.kind !== "rbracket") {
      while (pos < toks.length) {
        const pTok = toks[pos];
        if (!pTok || pTok.kind !== "annotation") {
          this.err(
            "E_SYNTAX",
            `Expected parameter 'name: Type' in '${ownerKw.raw}' parameter list`,
            pTok?.span ?? ownerKw.span,
          );
          return null;
        }
        const pName = pTok.raw.slice(0, -1);
        pos += 1;
        const parsedType = this.parseTypeFromSlice(toks, pos);
        if (!parsedType) return null;
        params.push({
          kind: "Param",
          nameToken: pTok,
          name: pName,
          type: parsedType.type,
          span: mergeSpan(pTok.span, parsedType.type.span),
        });
        pos = parsedType.next;
        if (toks[pos]?.kind === "comma") {
          pos += 1;
          if (toks[pos]?.kind === "rbracket") {
            this.err("E_SYNTAX", "Trailing comma is not permitted in parameter list", toks[pos]!.span);
            return null;
          }
          continue;
        }
        break;
      }
    }
    if (!toks[pos] || toks[pos]!.kind !== "rbracket") {
      this.err("E_SYNTAX", "Expected ']' closing parameter list", toks[pos]?.span ?? ownerKw.span);
      return null;
    }
    pos += 1;
    return { params, next: pos };
  }

  private parseDefn(line: LogicalLine): DefnDeclCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    if (line.spansMultiplePhysicalLines) {
      this.err("E_SYNTAX", "'defn' header must fit on a single physical line", kw.span);
      return null;
    }
    const nameTok = toks[1];
    if (!nameTok || nameTok.kind !== "name") {
      this.err("E_SYNTAX", "Expected function name after 'defn'", nameTok?.span ?? kw.span);
      return null;
    }
    const paramRes = this.parseParamList(toks, 2, kw);
    if (!paramRes) return null;
    const { params } = paramRes;
    let pos = paramRes.next;

    if (!toks[pos] || toks[pos]!.kind !== "arrow") {
      this.err("E_SYNTAX", "Expected '->' return type in 'defn' header", toks[pos]?.span ?? kw.span);
      return null;
    }
    pos += 1;

    const retParsed = this.parseTypeFromSlice(toks, pos);
    if (!retParsed) return null;
    pos = retParsed.next;

    if (!toks[pos] || toks[pos]!.kind !== "bang") {
      this.err("E_SYNTAX", "Expected '!' effect annotation in 'defn' header", toks[pos]?.span ?? retParsed.type.span);
      return null;
    }
    pos += 1;

    const effTok = toks[pos];
    if (!effTok) {
      this.err("E_SYNTAX", "Expected 'pure' or effect list after '!'", toks[pos - 1]!.span);
      return null;
    }
    if (effTok.kind === "lbracket") {
      if (toks[pos + 1]?.kind === "rbracket") {
        this.err("E_SYNTAX", "'! []' is invalid; use '! pure' for pure functions", effTok.span);
        return null;
      }
      this.err("E_UNSUPPORTED", "Nonempty effect sets are not supported in Stage 2 (planned for Stage 3)", effTok.span);
      return null;
    }
    if (effTok.kind !== "name" || effTok.raw !== "pure") {
      this.err("E_SYNTAX", `Expected 'pure' after '!', found '${effTok.raw}'`, effTok.span);
      return null;
    }
    pos += 1;
    if (pos < toks.length) {
      this.err("E_SYNTAX", `Unexpected trailing token '${toks[pos]!.raw}' in 'defn' header`, toks[pos]!.span);
      return null;
    }

    // Parse clauses in strict order: id? -> requires* -> ensures* -> (body | reject+ accept)
    let clausePhase: "id" | "requires" | "ensures" | "reject" | "done" = "id";
    let idClause: IdClauseCst | undefined;
    const requires: ContractClauseCst[] = [];
    const ensures: ContractClauseCst[] = [];
    const rejects: DefnDeclCst["rejects"] = [];
    let bodyClause: BodyClauseCst | undefined;

    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind !== "name") {
        this.err("E_SYNTAX", `Unexpected clause '${cHead.raw}' inside 'defn'`, cHead.span);
        continue;
      }
      if (cHead.raw === "id") {
        if (clausePhase !== "id" || idClause) {
          this.err("E_SYNTAX", "'id' clause must appear at most once and before contracts/body", cHead.span);
          continue;
        }
        if (child.children.length > 0) {
          this.err("E_LAYOUT", "'id' clause cannot have child forms", child.children[0]!.tokens[0]!.span);
        }
        const valTok = child.tokens[1];
        if (!valTok || valTok.kind !== "string" || child.tokens.length !== 2) {
          this.err("E_SYNTAX", "'id' clause must be 'id \"UUID\"'", valTok?.span ?? cHead.span);
          continue;
        }
        idClause = {
          kind: "IdClause",
          keywordToken: cHead,
          valueToken: valTok,
          value: valTok.stringValue!,
          span: mergeSpan(cHead.span, valTok.span),
        };
        clausePhase = "requires";
        continue;
      }

      if (clausePhase === "reject" && cHead.raw !== "reject" && cHead.raw !== "accept") {
        this.err("E_SYNTAX", "Only another 'reject' or 'accept' can follow 'reject'", cHead.span);
        continue;
      }
      if (cHead.raw === "reject") {
        const [, caseToken, when, ...rest] = child.tokens;
        if (clausePhase === "done" || caseToken?.kind !== "qualified_name" || when?.raw !== "when") {
          this.err("E_SYNTAX", "Expected 'reject Enum.Case when predicate' before 'accept'", cHead.span);
          continue;
        }
        clausePhase = "reject";
        const clause = this.parseContractClause({ ...child, tokens: [when, ...rest] }, "RequiresClause");
        if (clause) rejects.push({ caseToken, predicate: clause.predicate, span: mergeSpan(cHead.span, clause.span) });
        continue;
      }

      if (cHead.raw === "requires") {
        if (clausePhase === "ensures" || clausePhase === "done") {
          this.err("E_SYNTAX", "'requires' clauses must precede 'ensures' and 'body'", cHead.span);
          continue;
        }
        clausePhase = "requires";
        const pred = this.parseContractClause(child, "RequiresClause");
        if (pred) requires.push(pred);
        continue;
      }

      if (cHead.raw === "ensures") {
        if (clausePhase === "done") {
          this.err("E_SYNTAX", "'ensures' clauses must precede 'body'", cHead.span);
          continue;
        }
        clausePhase = "ensures";
        const pred = this.parseContractClause(child, "EnsuresClause");
        if (pred) ensures.push(pred);
        continue;
      }

      if (cHead.raw === "body" || cHead.raw === "accept") {
        if (cHead.raw === "accept" && clausePhase !== "reject") {
          this.err("E_SYNTAX", "'accept' requires one or more preceding 'reject' clauses", cHead.span);
          continue;
        }
        if (clausePhase === "done" || bodyClause) {
          this.err("E_SYNTAX", "Duplicate 'body' clause in 'defn'", cHead.span);
          continue;
        }
        clausePhase = "done";
        if (child.tokens.length > 1) {
          this.err("E_SYNTAX", `'${cHead.raw}' marker cannot have inline tokens; indent the body expression on the next line`, child.tokens[1]!.span);
          continue;
        }
        if (child.children.length !== 1) {
          this.err("E_LAYOUT", `'${cHead.raw}' must contain exactly one indented expression`, cHead.span);
          continue;
        }
        const expr = this.parseLineExpr(child.children[0]!);
        if (expr) {
          bodyClause = {
            kind: "BodyClause",
            keywordToken: cHead,
            expr,
            span: mergeSpan(cHead.span, expr.span),
          };
        }
        continue;
      }

      this.err("E_SYNTAX", `Unknown 'defn' clause '${cHead.raw}'`, cHead.span);
    }

    if (!bodyClause) {
      if (this.diagnostics.length === 0) {
        this.err("E_SYNTAX", `'defn ${nameTok.raw}' is missing mandatory '${rejects.length ? "accept" : "body"}' clause`, kw.span);
      }
      return null;
    }

    return {
      kind: "DefnDecl",
      keywordToken: kw,
      nameToken: nameTok,
      name: nameTok.raw,
      params,
      returnType: retParsed.type,
      effect: { kind: "pure", token: effTok },
      idClause,
      requires,
      ensures,
      rejects,
      body: bodyClause,
      span: mergeSpan(kw.span, bodyClause.span),
    };
  }

  private parseContractClause(
    line: LogicalLine,
    kind: "RequiresClause" | "EnsuresClause",
  ): ContractClauseCst | null {
    const kw = line.tokens[0]!;
    const hasInline = line.tokens.length > 1;
    const hasChild = line.children.length > 0;

    if (hasInline && hasChild) {
      this.err("E_SYNTAX", `'${kw.raw}' accepts either an inline expression or one indented child expression, not both`, kw.span);
      return null;
    }
    if (!hasInline && !hasChild) {
      this.err("E_SYNTAX", `'${kw.raw}' requires a Bool predicate expression`, kw.span);
      return null;
    }
    let predicate: ExprCst | null;
    if (hasInline) {
      predicate = this.parseInlineCompound(line.tokens.slice(1), false);
    } else {
      if (line.children.length !== 1) {
        this.err("E_LAYOUT", `'${kw.raw}' must contain exactly one child expression`, kw.span);
        return null;
      }
      predicate = this.parseLineExpr(line.children[0]!);
    }
    if (!predicate) return null;
    return {
      kind,
      keywordToken: kw,
      predicate,
      span: mergeSpan(kw.span, predicate.span),
    };
  }

  private parseLineExpr(line: LogicalLine): ExprCst | null {
    const head = line.tokens[0]!;

    if (head.kind === "name") {
      if (head.raw === "let") return this.parseLetLine(line);
      if (head.raw === "if") return this.parseIfLine(line);
      if (head.raw === "cond") return this.parseCondLine(line);
      if (head.raw === "match") return this.parseMatchLine(line);
      if (head.raw === "fn") return this.parseFnLine(line);
      if (head.raw === "field") return this.parseFieldLine(line);
      if (head.raw === "with") return this.parseWithLine(line);

      // Block record constructor: `RecordName` followed by indented `:field ...` clauses
      if (
        line.tokens.length === 1 &&
        line.children.length > 0 &&
        line.children[0]!.tokens[0]!.kind === "keyword"
      ) {
        return this.parseBlockRecordInit(head, line.children);
      }

      // Inline record constructor: `RecordName :field val ...`
      if (line.tokens.length >= 2 && line.tokens[1]!.kind === "keyword") {
        if (line.children.length > 0) {
          this.err(
            "E_SYNTAX",
            "Cannot mix inline ':field value' pairs with indented field clauses in record construction",
            line.children[0]!.tokens[0]!.span,
          );
          return null;
        }
        return this.parseInlineRecordInit(head, line.tokens.slice(1));
      }
    }

    const items = this.parseInlineItems(line.tokens);
    if (!items) return null;

    if (items.length === 1 && line.children.length === 0) {
      return items[0]!;
    }

    const callee = items[0]!;
    const args: ExprCst[] = items.slice(1);
    for (const child of line.children) {
      if (child.tokens[0]!.kind === "keyword") {
        this.err(
          "E_SYNTAX",
          `Unexpected field clause '${child.tokens[0]!.raw}'; ordinary calls do not accept keyword arguments`,
          child.tokens[0]!.span,
        );
        return null;
      }
      const childExpr = this.parseLineExpr(child);
      if (!childExpr) return null;
      args.push(childExpr);
    }
    const lastSpan = args.length > 0 ? args[args.length - 1]!.span : callee.span;
    return {
      kind: "CallExpr",
      parenthesized: false,
      callee,
      args,
      span: mergeSpan(callee.span, lastSpan),
    };
  }

  private parseFieldClause(child: LogicalLine): FieldInitCst | null {
    const kwTok = child.tokens[0]!;
    if (kwTok.kind !== "keyword") {
      this.err("E_SYNTAX", `Expected ':field' clause, found '${kwTok.raw}'`, kwTok.span);
      return null;
    }
    const fieldName = kwTok.raw.slice(1);
    const hasInline = child.tokens.length > 1;
    const hasChild = child.children.length > 0;
    if (hasInline && hasChild) {
      this.err(
        "E_SYNTAX",
        `Field clause '${kwTok.raw}' accepts either an inline expression or one child expression, not both`,
        kwTok.span,
      );
      return null;
    }
    if (!hasInline && !hasChild) {
      this.err("E_SYNTAX", `Field clause '${kwTok.raw}' requires a value expression`, kwTok.span);
      return null;
    }
    let value: ExprCst | null;
    if (hasInline) {
      value = this.parseInlineCompound(child.tokens.slice(1), false);
    } else {
      if (child.children.length !== 1) {
        this.err("E_LAYOUT", `Block field clause '${kwTok.raw}' must have exactly one child expression`, kwTok.span);
        return null;
      }
      value = this.parseLineExpr(child.children[0]!);
    }
    if (!value) return null;
    return {
      kind: "FieldInit",
      keywordToken: kwTok,
      name: fieldName,
      value,
      span: mergeSpan(kwTok.span, value.span),
    };
  }

  private parseBlockRecordInit(nameTok: Token, children: LogicalLine[]): ExprCst | null {
    const fields: FieldInitCst[] = [];
    for (const child of children) {
      const f = this.parseFieldClause(child);
      if (!f) return null;
      fields.push(f);
    }
    return {
      kind: "RecordInitExpr",
      nameToken: nameTok,
      recordName: nameTok.raw,
      fields,
      span: mergeSpan(nameTok.span, fields[fields.length - 1]!.span),
    };
  }

  private parseInlineFieldPairs(tokens: Token[], start: number): FieldInitCst[] | null {
    const fields: FieldInitCst[] = [];
    let pos = start;
    while (pos < tokens.length) {
      const kwTok = tokens[pos]!;
      if (kwTok.kind !== "keyword") {
        this.err("E_SYNTAX", `Expected ':field' keyword, found '${kwTok.raw}'`, kwTok.span);
        return null;
      }
      pos += 1;
      if (pos >= tokens.length) {
        this.err("E_SYNTAX", `Missing value after field keyword '${kwTok.raw}'`, kwTok.span);
        return null;
      }
      const val = this.parseInlineItem(tokens, pos);
      if (!val) return null;
      fields.push({
        kind: "FieldInit",
        keywordToken: kwTok,
        name: kwTok.raw.slice(1),
        value: val.expr,
        span: mergeSpan(kwTok.span, val.expr.span),
      });
      pos = val.next;
    }
    return fields;
  }

  private parseInlineRecordInit(nameTok: Token, pairTokens: Token[], fullSpan?: ByteSpan): ExprCst | null {
    const fields = this.parseInlineFieldPairs(pairTokens, 0);
    if (!fields || fields.length === 0) {
      if (fields && fields.length === 0) {
        this.err("E_SYNTAX", `Record constructor '${nameTok.raw}' requires field initializers`, nameTok.span);
      }
      return null;
    }
    return {
      kind: "RecordInitExpr",
      nameToken: nameTok,
      recordName: nameTok.raw,
      fields,
      span: fullSpan ?? mergeSpan(nameTok.span, fields[fields.length - 1]!.span),
    };
  }

  private parseFieldLine(line: LogicalLine): ExprCst | null {
    if (line.children.length > 0) {
      this.err("E_LAYOUT", "'field' cannot have child forms", line.children[0]!.tokens[0]!.span);
      return null;
    }
    return this.parseInlineField(line.tokens);
  }

  private parseInlineField(tokens: Token[], fullSpan?: ByteSpan): ExprCst | null {
    const kw = tokens[0]!;
    if (tokens.length < 3) {
      this.err("E_SYNTAX", "'field' requires a target expression and one ':field' keyword", kw.span);
      return null;
    }
    const targetRes = this.parseInlineItem(tokens, 1);
    if (!targetRes) return null;
    const fieldTok = tokens[targetRes.next];
    if (!fieldTok || fieldTok.kind !== "keyword") {
      this.err("E_SYNTAX", "Expected ':field' keyword after target in 'field'", fieldTok?.span ?? kw.span);
      return null;
    }
    if (targetRes.next + 1 !== tokens.length) {
      this.err(
        "E_SYNTAX",
        `Unexpected trailing token '${tokens[targetRes.next + 1]!.raw}' in 'field'`,
        tokens[targetRes.next + 1]!.span,
      );
      return null;
    }
    return {
      kind: "FieldExpr",
      keywordToken: kw,
      target: targetRes.expr,
      fieldToken: fieldTok,
      fieldName: fieldTok.raw.slice(1),
      span: fullSpan ?? mergeSpan(kw.span, fieldTok.span),
    };
  }

  private parseWithLine(line: LogicalLine): ExprCst | null {
    const kw = line.tokens[0]!;
    if (line.tokens.length < 2) {
      this.err("E_SYNTAX", "'with' requires a target record expression", kw.span);
      return null;
    }
    const targetRes = this.parseInlineItem(line.tokens, 1);
    if (!targetRes) return null;
    const hasInline = targetRes.next < line.tokens.length;
    const hasChildren = line.children.length > 0;
    if (hasInline && hasChildren) {
      this.err(
        "E_SYNTAX",
        "Cannot mix inline ':field value' replacements with indented field clauses in 'with'",
        line.children[0]!.tokens[0]!.span,
      );
      return null;
    }
    if (!hasInline && !hasChildren) {
      this.err("E_SYNTAX", "'with' requires at least one ':field' replacement", kw.span);
      return null;
    }
    if (hasInline) {
      const updates = this.parseInlineFieldPairs(line.tokens, targetRes.next);
      if (!updates || updates.length === 0) return null;
      return {
        kind: "WithExpr",
        keywordToken: kw,
        target: targetRes.expr,
        updates,
        span: mergeSpan(kw.span, updates[updates.length - 1]!.span),
      };
    }
    const updates: FieldInitCst[] = [];
    for (const child of line.children) {
      const u = this.parseFieldClause(child);
      if (!u) return null;
      updates.push(u);
    }
    return {
      kind: "WithExpr",
      keywordToken: kw,
      target: targetRes.expr,
      updates,
      span: mergeSpan(kw.span, updates[updates.length - 1]!.span),
    };
  }

  private parseInlineWith(tokens: Token[], fullSpan?: ByteSpan): ExprCst | null {
    const kw = tokens[0]!;
    if (tokens.length < 4) {
      this.err("E_SYNTAX", "'with' requires a target expression and at least one ':field value' replacement", kw.span);
      return null;
    }
    const targetRes = this.parseInlineItem(tokens, 1);
    if (!targetRes) return null;
    const updates = this.parseInlineFieldPairs(tokens, targetRes.next);
    if (!updates || updates.length === 0) {
      if (updates && updates.length === 0) {
        this.err("E_SYNTAX", "'with' requires at least one ':field value' replacement", kw.span);
      }
      return null;
    }
    return {
      kind: "WithExpr",
      keywordToken: kw,
      target: targetRes.expr,
      updates,
      span: fullSpan ?? mergeSpan(kw.span, updates[updates.length - 1]!.span),
    };
  }

  private parseLetLine(line: LogicalLine): ExprCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    const bindTok = toks[1];
    if (!bindTok) {
      this.err("E_SYNTAX", "Expected binding name after 'let'", kw.span);
      return null;
    }

    let name: string;
    let typeAnnotation: TypeCst | undefined;
    let pos = 2;

    if (bindTok.kind === "annotation") {
      name = bindTok.raw.slice(0, -1);
      const parsedType = this.parseTypeFromSlice(toks, pos);
      if (!parsedType) return null;
      typeAnnotation = parsedType.type;
      pos = parsedType.next;
    } else if (bindTok.kind === "name") {
      name = bindTok.raw;
    } else {
      this.err("E_SYNTAX", `Expected binding name after 'let', found '${bindTok.raw}'`, bindTok.span);
      return null;
    }

    const eqTok = toks[pos];
    if (!eqTok || eqTok.kind !== "operator" || eqTok.raw !== "=") {
      this.err("E_SYNTAX", "Expected '=' in 'let' header", eqTok?.span ?? bindTok.span);
      return null;
    }
    pos += 1;

    const rest = toks.slice(pos);
    if (rest.length > 0) {
      if (line.children.length !== 1) {
        this.err("E_LAYOUT", "Inline 'let' requires exactly one indented body expression", kw.span);
        return null;
      }
      const init = this.parseInlineCompound(rest, false);
      const body = this.parseLineExpr(line.children[0]!);
      if (!init || !body) return null;
      return {
        kind: "LetExpr",
        keywordToken: kw,
        nameToken: bindTok,
        name,
        typeAnnotation,
        blockInit: false,
        init,
        body,
        span: mergeSpan(kw.span, body.span),
      };
    } else {
      if (line.children.length !== 2) {
        this.err(
          "E_LAYOUT",
          "Block-valued 'let ... =' requires exactly two child expressions (initializer, then body)",
          kw.span,
        );
        return null;
      }
      const init = this.parseLineExpr(line.children[0]!);
      const body = this.parseLineExpr(line.children[1]!);
      if (!init || !body) return null;
      return {
        kind: "LetExpr",
        keywordToken: kw,
        nameToken: bindTok,
        name,
        typeAnnotation,
        blockInit: true,
        init,
        body,
        span: mergeSpan(kw.span, body.span),
      };
    }
  }

  private parseIfLine(line: LogicalLine): ExprCst | null {
    const kw = line.tokens[0]!;
    const condTokens = line.tokens.slice(1);
    if (condTokens.length === 0) {
      this.err("E_SYNTAX", "'if' requires an inline condition expression", kw.span);
      return null;
    }
    if (line.children.length !== 2) {
      this.err("E_LAYOUT", "'if' requires exactly two indented branch expressions (then and else)", kw.span);
      return null;
    }
    const condition = this.parseInlineCompound(condTokens, false);
    const thenBranch = this.parseLineExpr(line.children[0]!);
    const elseBranch = this.parseLineExpr(line.children[1]!);
    if (!condition || !thenBranch || !elseBranch) return null;
    return {
      kind: "IfExpr",
      keywordToken: kw,
      condition,
      thenBranch,
      elseBranch,
      span: mergeSpan(kw.span, elseBranch.span),
    };
  }

  private parseCondLine(line: LogicalLine): ExprCst | null {
    const kw = line.tokens[0]!;
    if (line.tokens.length > 1) {
      this.err("E_SYNTAX", "'cond' takes no inline arguments", line.tokens[1]!.span);
      return null;
    }
    if (line.children.length < 2) {
      this.err("E_SYNTAX", "'cond' requires at least one 'case' clause and a final 'else' clause", kw.span);
      return null;
    }
    const cases: CondCaseCst[] = [];
    let elseBranch: ExprCst | null = null;

    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind === "name" && cHead.raw === "case") {
        if (elseBranch) {
          this.err("E_SYNTAX", "'case' cannot appear after 'else' in 'cond'", cHead.span);
          return null;
        }
        const predTokens = child.tokens.slice(1);
        if (predTokens.length === 0) {
          this.err("E_SYNTAX", "'case' in 'cond' requires a Bool predicate", cHead.span);
          return null;
        }
        if (child.children.length !== 1) {
          this.err("E_LAYOUT", "'case' in 'cond' must contain exactly one indented value expression", cHead.span);
          return null;
        }
        const pred = this.parseInlineCompound(predTokens, false);
        const val = this.parseLineExpr(child.children[0]!);
        if (!pred || !val) return null;
        cases.push({
          kind: "CondCase",
          keywordToken: cHead,
          predicate: pred,
          value: val,
          span: mergeSpan(cHead.span, val.span),
        });
      } else if (cHead.kind === "name" && cHead.raw === "else") {
        if (elseBranch) {
          this.err("E_SYNTAX", "Duplicate 'else' clause in 'cond'", cHead.span);
          return null;
        }
        if (child.tokens.length > 1) {
          this.err("E_SYNTAX", "'else' takes no inline arguments", child.tokens[1]!.span);
          return null;
        }
        if (child.children.length !== 1) {
          this.err("E_LAYOUT", "'else' in 'cond' must contain exactly one indented value expression", cHead.span);
          return null;
        }
        elseBranch = this.parseLineExpr(child.children[0]!);
        if (!elseBranch) return null;
      } else {
        this.err("E_SYNTAX", `Expected 'case' or 'else' inside 'cond', found '${cHead.raw}'`, cHead.span);
        return null;
      }
    }

    if (cases.length === 0 || !elseBranch) {
      this.err("E_SYNTAX", "'cond' requires at least one 'case' clause followed by a final 'else' clause", kw.span);
      return null;
    }

    return {
      kind: "CondExpr",
      keywordToken: kw,
      cases,
      elseBranch,
      span: mergeSpan(kw.span, elseBranch.span),
    };
  }

  private parseMatchLine(line: LogicalLine): ExprCst | null {
    const kw = line.tokens[0]!;
    const subjTokens = line.tokens.slice(1);
    if (subjTokens.length === 0) {
      this.err("E_SYNTAX", "'match' requires a subject expression", kw.span);
      return null;
    }
    const subject = this.parseInlineCompound(subjTokens, false);
    if (!subject) return null;
    if (line.children.length === 0) {
      this.err("E_SYNTAX", "'match' requires at least one 'case' arm", kw.span);
      return null;
    }

    const arms: MatchArmCst[] = [];
    for (const child of line.children) {
      const cHead = child.tokens[0]!;
      if (cHead.kind !== "name" || cHead.raw !== "case") {
        this.err("E_SYNTAX", `Expected 'case <pattern>' inside 'match', found '${cHead.raw}'`, cHead.span);
        return null;
      }
      const patTokens = child.tokens.slice(1);
      if (patTokens.length === 0) {
        this.err("E_SYNTAX", "'case' in 'match' requires a pattern", cHead.span);
        return null;
      }
      if (child.children.length !== 1) {
        this.err("E_LAYOUT", "'case' in 'match' must contain exactly one indented result expression", cHead.span);
        return null;
      }
      const pattern = this.parsePatternTokens(patTokens);
      const body = this.parseLineExpr(child.children[0]!);
      if (!pattern || !body) return null;
      arms.push({
        kind: "MatchArm",
        keywordToken: cHead,
        pattern,
        body,
        span: mergeSpan(cHead.span, body.span),
      });
    }

    return {
      kind: "MatchExpr",
      keywordToken: kw,
      subject,
      arms,
      span: mergeSpan(kw.span, arms[arms.length - 1]!.span),
    };
  }

  private parsePatternTokens(tokens: Token[]): PatternCst | null {
    if (tokens.length === 0) {
      this.err("E_SYNTAX", "Empty pattern");
      return null;
    }
    const first = tokens[0]!;

    if (first.kind === "lparen" && tokens[tokens.length - 1]!.kind === "rparen") {
      let depth = 0;
      let closesAtEnd = false;
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i]!.kind === "lparen") depth++;
        else if (tokens[i]!.kind === "rparen") {
          depth--;
          if (depth === 0) {
            closesAtEnd = i === tokens.length - 1;
            break;
          }
        }
      }
      if (closesAtEnd) {
        return this.parsePatternTokens(tokens.slice(1, -1));
      }
    }

    if (first.kind === "bool") {
      if (tokens.length !== 1) {
        this.err("E_SYNTAX", `Unexpected token '${tokens[1]!.raw}' after boolean pattern`, tokens[1]!.span);
        return null;
      }
      return { kind: "BoolPat", token: first, value: first.boolValue!, span: first.span };
    }

    if (first.kind === "name" && first.raw === "_") {
      if (tokens.length !== 1) {
        this.err("E_SYNTAX", `Unexpected token '${tokens[1]!.raw}' after wildcard '_'`, tokens[1]!.span);
        return null;
      }
      return { kind: "WildcardPat", token: first, span: first.span };
    }

    if (first.kind === "name" && first.raw === "None") {
      if (tokens.length !== 1) {
        this.err("E_SYNTAX", "'None' takes no payload pattern", tokens[1]!.span);
        return null;
      }
      return { kind: "CtorPat", nameToken: first, name: "None", span: first.span };
    }

    if (first.kind === "name" && (first.raw === "Some" || first.raw === "Ok" || first.raw === "Err")) {
      if (tokens.length === 1) {
        this.err("E_SYNTAX", `Constructor pattern '${first.raw}' requires one payload pattern`, first.span);
        return null;
      }
      const sub = this.parseNestedPatAtom(tokens, 1);
      if (!sub) return null;
      if (sub.next !== tokens.length) {
        this.err(
          "E_SYNTAX",
          `Unexpected token '${tokens[sub.next]!.raw}' in constructor pattern '${first.raw}' (wrap nested payload constructors in parentheses)`,
          tokens[sub.next]!.span,
        );
        return null;
      }
      return {
        kind: "CtorPat",
        nameToken: first,
        name: first.raw,
        payload: sub.pat,
        span: mergeSpan(first.span, sub.pat.span),
      };
    }

    if (first.kind === "qualified_name") {
      if (tokens.length === 1) {
        return { kind: "CtorPat", nameToken: first, name: first.raw, span: first.span };
      }
      const sub = this.parseNestedPatAtom(tokens, 1);
      if (!sub) return null;
      if (sub.next !== tokens.length) {
        this.err(
          "E_SYNTAX",
          `Unexpected token '${tokens[sub.next]!.raw}' in enum pattern '${first.raw}'`,
          tokens[sub.next]!.span,
        );
        return null;
      }
      return {
        kind: "CtorPat",
        nameToken: first,
        name: first.raw,
        payload: sub.pat,
        span: mergeSpan(first.span, sub.pat.span),
      };
    }

    if (first.kind === "name") {
      if (tokens.length !== 1) {
        this.err("E_SYNTAX", `Unexpected token '${tokens[1]!.raw}' in pattern`, tokens[1]!.span);
        return null;
      }
      return { kind: "BindPat", token: first, name: first.raw, span: first.span };
    }

    this.err("E_SYNTAX", `Unsupported pattern token '${first.raw}'`, first.span);
    return null;
  }

  private parseNestedPatAtom(tokens: Token[], start: number): { pat: PatternCst; next: number } | null {
    const tok = tokens[start]!;
    if (tok.kind === "lparen") {
      let depth = 1;
      let pos = start + 1;
      while (pos < tokens.length && depth > 0) {
        if (tokens[pos]!.kind === "lparen") depth++;
        else if (tokens[pos]!.kind === "rparen") depth--;
        if (depth > 0) pos++;
      }
      if (depth !== 0) {
        this.err("E_SYNTAX", "Unclosed '(' in pattern", tok.span);
        return null;
      }
      const inner = this.parsePatternTokens(tokens.slice(start + 1, pos));
      if (!inner) return null;
      return { pat: inner, next: pos + 1 };
    }
    if (tok.kind === "bool") {
      return { pat: { kind: "BoolPat", token: tok, value: tok.boolValue!, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "name" && tok.raw === "_") {
      return { pat: { kind: "WildcardPat", token: tok, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "name" && tok.raw === "None") {
      return { pat: { kind: "CtorPat", nameToken: tok, name: "None", span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "name" && (tok.raw === "Some" || tok.raw === "Ok" || tok.raw === "Err")) {
      this.err(
        "E_SYNTAX",
        `Nested payload constructor '${tok.raw}' must be parenthesized, e.g. '(${tok.raw} ...)'`,
        tok.span,
      );
      return null;
    }
    if (tok.kind === "qualified_name") {
      return { pat: { kind: "CtorPat", nameToken: tok, name: tok.raw, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "name") {
      return { pat: { kind: "BindPat", token: tok, name: tok.raw, span: tok.span }, next: start + 1 };
    }
    this.err("E_SYNTAX", `Invalid nested pattern token '${tok.raw}'`, tok.span);
    return null;
  }

  private parseFnLine(line: LogicalLine): ExprCst | null {
    const toks = line.tokens;
    const kw = toks[0]!;
    if (line.spansMultiplePhysicalLines) {
      this.err("E_SYNTAX", "'fn' header must fit on a single physical line", kw.span);
      return null;
    }
    const paramRes = this.parseParamList(toks, 1, kw);
    if (!paramRes) return null;
    let pos = paramRes.next;

    if (!toks[pos] || toks[pos]!.kind !== "arrow") {
      this.err("E_SYNTAX", "Expected '->' return type in 'fn' header", toks[pos]?.span ?? kw.span);
      return null;
    }
    pos += 1;
    const retParsed = this.parseTypeFromSlice(toks, pos);
    if (!retParsed) return null;
    pos = retParsed.next;

    if (!toks[pos] || toks[pos]!.kind !== "bang") {
      this.err("E_SYNTAX", "Expected '! pure' in 'fn' header", toks[pos]?.span ?? retParsed.type.span);
      return null;
    }
    pos += 1;
    const effTok = toks[pos];
    if (!effTok || effTok.kind !== "name" || effTok.raw !== "pure") {
      this.err("E_SYNTAX", "Lambda 'fn' must declare '! pure'", effTok?.span ?? kw.span);
      return null;
    }
    pos += 1;
    if (pos < toks.length) {
      this.err("E_SYNTAX", `Unexpected trailing token '${toks[pos]!.raw}' in 'fn' header`, toks[pos]!.span);
      return null;
    }
    if (line.children.length !== 1) {
      this.err("E_LAYOUT", "'fn' must contain exactly one indented body expression", kw.span);
      return null;
    }
    const body = this.parseLineExpr(line.children[0]!);
    if (!body) return null;
    return {
      kind: "FnExpr",
      keywordToken: kw,
      params: paramRes.params,
      returnType: retParsed.type,
      effect: { kind: "pure", token: effTok },
      body,
      span: mergeSpan(kw.span, body.span),
    };
  }

  private parseInlineCompound(tokens: Token[], parenthesized: boolean, fullSpan?: ByteSpan): ExprCst | null {
    if (tokens.length === 0) {
      this.err("E_SYNTAX", "Empty expression");
      return null;
    }
    const first = tokens[0]!;
    if (first.kind === "name") {
      if (
        first.raw === "let" ||
        first.raw === "if" ||
        first.raw === "cond" ||
        first.raw === "match" ||
        first.raw === "fn"
      ) {
        this.err(
          "E_SYNTAX",
          `Layout special form '${first.raw}' cannot be written inline${parenthesized ? " inside parentheses" : ""}`,
          first.span,
        );
        return null;
      }
      if (first.raw === "field") {
        return this.parseInlineField(tokens, fullSpan);
      }
      if (first.raw === "with") {
        return this.parseInlineWith(tokens, fullSpan);
      }
      if (tokens.length >= 2 && tokens[1]!.kind === "keyword") {
        return this.parseInlineRecordInit(first, tokens.slice(1), fullSpan);
      }
    }

    const items = this.parseInlineItems(tokens);
    if (!items || items.length === 0) return null;
    if (!parenthesized && items.length === 1) return items[0]!;
    const callee = items[0]!;
    const args = items.slice(1);
    return {
      kind: "CallExpr",
      parenthesized,
      callee,
      args,
      span: fullSpan ?? mergeSpan(callee.span, args.length > 0 ? args[args.length - 1]!.span : callee.span),
    };
  }

  private parseInlineItems(tokens: Token[]): ExprCst[] | null {
    const items: ExprCst[] = [];
    let pos = 0;
    while (pos < tokens.length) {
      const parsed = this.parseInlineItem(tokens, pos);
      if (!parsed) return null;
      items.push(parsed.expr);
      pos = parsed.next;
    }
    return items;
  }

  private parseInlineItem(tokens: Token[], start: number): { expr: ExprCst; next: number } | null {
    const tok = tokens[start]!;
    if (tok.kind === "int") {
      return { expr: { kind: "IntLitExpr", token: tok, value: tok.intValue!, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "bool") {
      return { expr: { kind: "BoolLitExpr", token: tok, value: tok.boolValue!, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "string") {
      return {
        expr: {
          kind: "StringLitExpr",
          token: tok,
          value: tok.stringValue!,
          scalarCount: tok.scalarCount!,
          span: tok.span,
        },
        next: start + 1,
      };
    }
    if (tok.kind === "unit") {
      return { expr: { kind: "UnitLitExpr", token: tok, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "lbracket") {
      const openTok = tok;
      let pos = start + 1;
      const elements: ExprCst[] = [];
      if (tokens[pos]?.kind !== "rbracket") {
        while (pos < tokens.length) {
          const elem = this.parseInlineItem(tokens, pos);
          if (!elem) return null;
          elements.push(elem.expr);
          pos = elem.next;
          if (tokens[pos]?.kind === "comma") {
            pos += 1;
            if (tokens[pos]?.kind === "rbracket") {
              this.err("E_SYNTAX", "Trailing comma is not permitted in vector literal", tokens[pos]!.span);
              return null;
            }
            continue;
          }
          break;
        }
      }
      const closeTok = tokens[pos];
      if (!closeTok || closeTok.kind !== "rbracket") {
        this.err("E_SYNTAX", "Expected ']' closing vector literal", tokens[pos]?.span ?? openTok.span);
        return null;
      }
      return {
        expr: { kind: "VectorExpr", elements, span: mergeSpan(openTok.span, closeTok.span) },
        next: pos + 1,
      };
    }
    if (tok.kind === "keyword") {
      this.err("E_SYNTAX", `Unexpected keyword '${tok.raw}' outside record construction, 'field', or 'with'`, tok.span);
      return null;
    }
    if (tok.kind === "name" || tok.kind === "operator" || tok.kind === "qualified_name") {
      if (
        tok.kind === "name" &&
        (tok.raw === "cond" || tok.raw === "match" || tok.raw === "fn" || tok.raw === "field" || tok.raw === "with")
      ) {
        this.err("E_SYNTAX", `Special form '${tok.raw}' cannot be used as an ordinary value`, tok.span);
        return null;
      }
      return { expr: { kind: "RefExpr", token: tok, name: tok.raw, span: tok.span }, next: start + 1 };
    }
    if (tok.kind === "lparen") {
      const openTok = tok;
      let depth = 1;
      let pos = start + 1;
      while (pos < tokens.length && depth > 0) {
        if (tokens[pos]!.kind === "lparen") depth++;
        else if (tokens[pos]!.kind === "rparen") depth--;
        if (depth > 0) pos++;
      }
      const closeTok = tokens[pos];
      if (!closeTok || depth !== 0) {
        this.err("E_SYNTAX", "Expected ')' closing parenthesized expression", openTok.span);
        return null;
      }
      const innerTokens = tokens.slice(start + 1, pos);
      if (innerTokens.length === 0) {
        this.err("E_SYNTAX", "Empty '()' is not a valid expression", mergeSpan(openTok.span, closeTok.span));
        return null;
      }
      const expr = this.parseInlineCompound(innerTokens, true, mergeSpan(openTok.span, closeTok.span));
      if (!expr) return null;
      return { expr, next: pos + 1 };
    }

    this.err("E_SYNTAX", `Unexpected token '${tok.raw}' in expression`, tok.span);
    return null;
  }
}

export function parseSource(file: string, bytes: Uint8Array, profile: BuildProfile): ParseResult {
  const lexed = lex(file, bytes, profile);
  const diagnostics = [...lexed.diagnostics];
  if (diagnostics.length > 0 || !lexed.lineIndex) {
    return { cst: null, typeAngles: new Set(), lineIndex: lexed.lineIndex, text: lexed.text, diagnostics };
  }
  const parser = new Parser(file, profile, diagnostics);
  const cst = parser.parseModule(lexed.tokens, lexed.trailingTrivia);
  return {
    cst: diagnostics.length === 0 ? cst : null,
    typeAngles: parser.typeAngles,
    lineIndex: lexed.lineIndex,
    text: lexed.text,
    diagnostics,
  };
}

export function parseChange(file: string, bytes: Uint8Array, profile: BuildProfile) {
  const { tokens, diagnostics, lineIndex } = lex(file, bytes, profile, "change");
  const request = diagnostics.length ? null : new Parser(file, profile, diagnostics).parseChange(tokens);
  return { request: diagnostics.length ? null : request, diagnostics, lineIndex };
}
