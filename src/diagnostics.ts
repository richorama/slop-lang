export type DiagnosticCode =
  | "E_LAYOUT"
  | "E_SYNTAX"
  | "E_STRING"
  | "E_NAME"
  | "E_DUPLICATE_ID"
  | "E_TYPE"
  | "E_ARITY"
  | "E_SCOPE"
  | "E_UNUSED_BINDING"
  | "E_CONTRACT_FORM"
  | "E_EFFECT"
  | "E_CAPABILITY"
  | "E_MATCH"
  | "E_UNSUPPORTED"
  | "E_LIMIT"
  | "E_OUTPUT_EXISTS"
  | "E_IO"
  | "E_INTERNAL";

export type RuntimeFailureCategory =
  | "BoundaryFailure"
  | "ContractFailure"
  | "ResourceFailure"
  | "RuntimeFailure";

export type RuntimeFailureCode =
  | "B_ARITY"
  | "B_TYPE"
  | "B_CAPABILITY"
  | "C_REQUIRES"
  | "C_ENSURES"
  | "R_FUEL"
  | "R_DEPTH"
  | "R_SIZE"
  | "X_INVARIANT";

export type Severity = "error" | "warning";

export interface ByteSpan {
  file: string;
  startByte: number;
  endByte: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface RelatedLocation {
  message: string;
  span: ByteSpan;
}

export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;
  message: string;
  span?: ByteSpan;
  ownerId?: string;
  related?: RelatedLocation[];
}

export interface Position {
  /** 1-based line number */
  line: number;
  /** 1-based Unicode scalar column */
  column: number;
  /** 0-based UTF-16 code-unit column (for Source Map v3) */
  utf16Column: number;
}

export function makeDiagnostic(input: Diagnostic): Diagnostic {
  const out: Diagnostic = {
    code: input.code,
    severity: input.severity,
    message: input.message,
  };
  if (input.span !== undefined) out.span = input.span;
  if (input.ownerId !== undefined) out.ownerId = input.ownerId;
  if (input.related !== undefined && input.related.length > 0) out.related = input.related;
  return out;
}

const CHECKPOINT_BYTES = 128;

export class LineIndex {
  // Each entry starts at the scalar on or immediately before a byte boundary.
  // Wide rows otherwise rescan the same prefix for each token's two locations.
  private readonly checkpoints: { byte: number; utf16: number; column: number }[] = [];
  private readonly lineStartBytes: number[] = [0];
  private readonly lineStartUtf16: number[] = [0];
  readonly text: string;
  private readonly byteLength: number;

  constructor(bytes: Uint8Array, text: string) {
    this.text = text;
    this.byteLength = bytes.length;

    let byteOffset = 0;
    let utf16Offset = 0, column = 1;
    let next = CHECKPOINT_BYTES;
    while (utf16Offset < text.length) {
      const cp = text.codePointAt(utf16Offset)!;
      const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      if (byteOffset + utf8Len >= next) {
        this.checkpoints.push({ byte: byteOffset, utf16: utf16Offset, column });
        next += CHECKPOINT_BYTES;
      }
      byteOffset += utf8Len;
      utf16Offset += cp > 0xffff ? 2 : 1;
      column++;
      if (cp === 0x0a /* LF ends both LF and CRLF */) {
        this.lineStartBytes.push(byteOffset);
        this.lineStartUtf16.push(utf16Offset);
        column = 1;
      }
    }
  }

  positionAtByte(targetByte: number): Position {
    const clamped = Math.max(0, Math.min(targetByte, this.byteLength));
    // Binary search for line index
    let lo = 0;
    let hi = this.lineStartBytes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStartBytes[mid]! <= clamped) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const lineIdx = lo;
    let byteCursor = this.lineStartBytes[lineIdx]!;
    let utf16Cursor = this.lineStartUtf16[lineIdx]!;
    let scalarCol = 1;
    const bucket = Math.floor(clamped / CHECKPOINT_BYTES);
    const point = bucket > 0 ? this.checkpoints[bucket - 1] : undefined;
    if (point && point.byte >= byteCursor) {
      byteCursor = point.byte;
      utf16Cursor = point.utf16;
      scalarCol = point.column;
    }
    let utf16Col = utf16Cursor - this.lineStartUtf16[lineIdx]!;

    while (byteCursor < clamped && utf16Cursor < this.text.length) {
      const cp = this.text.codePointAt(utf16Cursor)!;
      const utf16Len = cp > 0xffff ? 2 : 1;
      const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      byteCursor += utf8Len;
      utf16Cursor += utf16Len;
      scalarCol += 1;
      utf16Col += utf16Len;
    }

    return { line: lineIdx + 1, column: scalarCol, utf16Column: utf16Col };
  }

  span(file: string, startByte: number, endByte: number): ByteSpan {
    const start = this.positionAtByte(startByte);
    const end = this.positionAtByte(endByte);
    return {
      file,
      startByte,
      endByte,
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  }
}
