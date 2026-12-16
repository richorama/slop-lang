const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeVlq(value: number): string {
  let vlq = value < 0 ? (-value << 1) + 1 : value << 1;
  let out = "";
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += VLQ_CHARS[digit]!;
  } while (vlq > 0);
  return out;
}

export interface SourceMapping {
  readonly genLine: number; // 0-based
  readonly genCol: number; // 0-based UTF-16 column
  readonly srcLine: number; // 0-based
  readonly srcCol: number; // 0-based UTF-16 column
}

export class SourceMapBuilder {
  private readonly mappingsByLine: Map<number, SourceMapping[]> = new Map();

  addMapping(mapping: SourceMapping): void {
    let list = this.mappingsByLine.get(mapping.genLine);
    if (!list) {
      list = [];
      this.mappingsByLine.set(mapping.genLine, list);
    }
    list.push(mapping);
  }

  toJson(generatedFile: string, relativeSourcePath: string, totalLines: number): string {
    let prevSrcLine = 0;
    let prevSrcCol = 0;
    let prevSourceIdx = 0;
    const lines: string[] = [];

    for (let line = 0; line < totalLines; line++) {
      const segs = this.mappingsByLine.get(line);
      if (!segs || segs.length === 0) {
        lines.push("");
        continue;
      }
      segs.sort((a, b) => a.genCol - b.genCol);
      let prevGenCol = 0;
      const encoded: string[] = [];
      for (const seg of segs) {
        const s =
          encodeVlq(seg.genCol - prevGenCol) +
          encodeVlq(0 - prevSourceIdx) +
          encodeVlq(seg.srcLine - prevSrcLine) +
          encodeVlq(seg.srcCol - prevSrcCol);
        prevGenCol = seg.genCol;
        prevSourceIdx = 0;
        prevSrcLine = seg.srcLine;
        prevSrcCol = seg.srcCol;
        encoded.push(s);
      }
      lines.push(encoded.join(","));
    }

    // No sourcesContent by default (spec §10), deterministic key order, no absolute paths.
    return (
      JSON.stringify(
        {
          version: 3,
          file: generatedFile,
          sources: [relativeSourcePath],
          names: [],
          mappings: lines.join(";"),
        },
        null,
        2,
      ) + "\n"
    );
  }
}
