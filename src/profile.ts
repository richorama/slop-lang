export interface BuildProfile {
  readonly profileVersion: "0.5-stage1";
  readonly languageVersion: "0.5";
  readonly maxSourceBytes: number;
  readonly maxSyntaxNesting: number;
  readonly maxIntLiteralBits: number;
  readonly maxFuel: number;
  readonly maxCallDepth: number;
  readonly maxIntBits: number;
  readonly maxStringScalars: number;
  readonly maxVectorLength: number;
  readonly maxTraversalDepth: number;
  readonly maxTraversalNodes: number;
}

export const SUPPORTED_MAXIMA = {
  maxSourceBytes: 16 * 1024 * 1024,
  maxSyntaxNesting: 512,
  maxIntLiteralBits: 65_536,
  maxFuel: 100_000_000,
  maxCallDepth: 2_048,
  maxIntBits: 65_536,
  maxStringScalars: 1_000_000,
  maxVectorLength: 1_000_000,
  maxTraversalDepth: 256,
  maxTraversalNodes: 1_000_000,
} as const;

export const DEFAULT_PROFILE: BuildProfile = Object.freeze({
  profileVersion: "0.5-stage1",
  languageVersion: "0.5",
  maxSourceBytes: 1 * 1024 * 1024,
  maxSyntaxNesting: 128,
  maxIntLiteralBits: 4_096,
  maxFuel: 1_000_000,
  maxCallDepth: 256,
  maxIntBits: 4_096,
  maxStringScalars: 65_536,
  maxVectorLength: 65_536,
  maxTraversalDepth: 64,
  maxTraversalNodes: 65_536,
});

export function validateProfile(profile: BuildProfile): void {
  const keys = Object.keys(SUPPORTED_MAXIMA) as Array<keyof typeof SUPPORTED_MAXIMA>;
  for (const key of keys) {
    const val = profile[key];
    const max = SUPPORTED_MAXIMA[key];
    if (!Number.isInteger(val) || val <= 0 || val > max) {
      throw new Error(`Invalid profile limit ${key}: expected integer in 1..${max}, got ${String(val)}`);
    }
  }
}

export function intBitLength(value: bigint): number {
  const abs = value < 0n ? -value : value;
  if (abs === 0n) return 1;
  return abs.toString(2).length;
}
