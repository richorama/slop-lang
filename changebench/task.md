# Commerce 001: premium delivery

Waive the **base** delivery fee for premium customers spending at least £30
after discounts and before tax. Keep the £2.50 remote surcharge, even when
base delivery is free. Do not change anything else, including ordinary pricing,
invalid order handling, blocked destinations, or the public API.

Amounts are integer pence. The observable is `checkout.quote(order)`:
`Ok` with `net`, `delivery` and `total`, or `Err` with an error tag. Preserve
all existing examples. Edit the supplied source files, not generated output.
