export interface Order {
  readonly subtotal: bigint;
  readonly discount: bigint;
  readonly tax: bigint;
  readonly premium: boolean;
  readonly remote: boolean;
  readonly blocked: boolean;
}

export function discounted(order: Order): bigint | undefined {
  const amount = order.subtotal - order.discount;
  if (amount < 0n || order.discount < 0n || order.tax < 0n) return undefined;
  return amount;
}
