import { discounted, type Order } from "./pricing.mjs";
import { fee, type Result } from "./shipping.mjs";

export interface Quote {
  readonly net: bigint;
  readonly delivery: bigint;
  readonly total: bigint;
}

export function quote(order: Order): Result<Quote> {
  const net = discounted(order);
  if (net === undefined) return { tag: "Err", error: { tag: "InvalidOrder" } };
  const charge = fee(order.premium, order.remote, order.blocked, net);
  if (charge.tag === "Err") return charge;
  const delivery = charge.value;
  return { tag: "Ok", value: { net, delivery, total: net + order.tax + delivery } };
}
