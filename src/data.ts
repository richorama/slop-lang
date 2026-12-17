// Ints are bigint at the facade. Do not silently round a JSON number or
// reinterpret a String parameter containing digits as an Int.
export function parseData(text: string): unknown {
  return JSON.parse(text, (_, value, context?: { source?: string }) => {
    if (typeof value === "number") {
      if (!context?.source || !/^-?\d+$/.test(context.source)) throw new Error("Expected a decimal integer literal");
      if (!Number.isSafeInteger(value)) throw new Error("Use {\"$int\":\"...\"} for large integers");
      return BigInt(value);
    }
    if (value && typeof value === "object" && Object.hasOwn(value, "$int")) {
      if (Object.keys(value).length !== 1 || typeof value.$int !== "string" || !/^-?\d+$/.test(value.$int)) {
        throw new Error("Expected {$int: decimal string}");
      }
      return BigInt(value.$int);
    }
    return value;
  });
}

export function reviewJson(value: unknown, spaces?: number): string {
  return JSON.stringify(value, (_, v) => typeof v === "bigint" ? { $int: v.toString() } : v, spaces);
}
