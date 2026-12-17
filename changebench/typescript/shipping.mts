export type DeliveryError = { readonly tag: "InvalidOrder" } | { readonly tag: "Blocked" };
export type Result<T> = { readonly tag: "Err"; readonly error: DeliveryError }
  | { readonly tag: "Ok"; readonly value: T };

export function fee(premium: boolean, remote: boolean, blocked: boolean, net: bigint): Result<bigint> {
  if (net < 0n) return { tag: "Err", error: { tag: "InvalidOrder" } };
  if (blocked) return { tag: "Err", error: { tag: "Blocked" } };
  const base = net >= 5000n ? 0n : premium ? 299n : 499n;
  return { tag: "Ok", value: remote ? base + 250n : base };
}
