import { isDeepStrictEqual } from 'node:util';

// Raw orders only. Do not import a candidate, the generator, or either
// contract. Compute net as the lower of two independently discounted prices.
function expected({ subtotal, discount, tax, premium, blocked, remote }, offer) {
  if (discount < 0n || discount > subtotal || tax < 0n) return { tag: 'Err', error: { tag: 'InvalidOrder' } };
  if (blocked) return { tag: 'Err', error: { tag: 'Blocked' } };
  let net = subtotal - discount;
  if (offer && premium) {
    const saving = subtotal * 3n / 20n;
    const alternative = subtotal - (saving > 2000n ? 2000n : saving);
    if (alternative < net) net = alternative;
  }
  const free = net >= (premium ? 3000n : 5000n);
  const delivery = (free ? 0n : premium ? 299n : 499n) + (remote ? 250n : 0n);
  return { tag: 'Ok', value: { net, delivery, total: net + tax + delivery } };
}

function* orders() {
  // 3528 -> 2999; 3529 -> 3000. 13334 earns 2000p; 13340 earns 2001p before capping.
  const amounts = [-1n, 0n, 1n, 4n, 6n, 7n, 19n, 20n, 2999n, 3000n, 3001n, 3528n, 3529n, 3530n,
    4999n, 5000n, 5001n, 13333n, 13334n, 13339n, 13340n, 20000n, 9007199254740993n];
  for (const subtotal of amounts)
    for (const discount of [-1n, 0n, 1n, 528n, 529n, 530n, 2000n, 2001n])
      for (const tax of [-1n, 0n, 600n])
        for (const premium of [true, false])
          for (const blocked of [false, true])
            for (const remote of [false, true])
              yield Object.freeze({ subtotal, discount, tax, premium, remote, blocked });
}

export async function score(quote) {
  const report = { required: 0, missed: 0, preserved: 0, regressions: 0 };
  for (const order of orders()) {
    const before = expected(order, false), after = expected(order, true);
    const same = isDeepStrictEqual(before, after);
    report[same ? 'preserved' : 'required']++;
    let actual;
    try { actual = await quote(order); }
    catch (error) { actual = { threw: String(error) }; }
    if (!isDeepStrictEqual(actual, after)) {
      report[same ? 'regressions' : 'missed']++;
      report.firstFailure ??= { order, before, after, actual };
    }
  }
  return report;
}
