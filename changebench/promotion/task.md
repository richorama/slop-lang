# Commerce 002: best discount

Start with Commerce 001's premium delivery offer already in place. Give every
premium customer **15% of the original subtotal** off, rounded down to whole
pence and capped at £20. Apply the larger of this promotion and the existing
fixed discount, never both. Do not change ordinary customers' discounts.

Validate the original order as before. Invalid orders (including negative or
excessive fixed discounts) still take precedence over blocked destinations.
Use the winning discount to calculate both net and delivery eligibility:
premium delivery is free from £30 net, ordinary delivery from £50 net;
otherwise the base is £2.99 or £4.99 respectively. Always add the £2.50
remote surcharge when applicable. Tax is unchanged and added only at the end.
A bigger discount may **increase** the total by removing free delivery.

Keep the public API, examples and return shape. All amounts are integer pence.
Edit the supplied sources, not the generated JS.
