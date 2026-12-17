import { isDeepStrictEqual } from 'node:util';

// This oracle consumes raw orders, not the implementations' intermediate
// results, generated samples or change-contract predicates.
function expected(order, offer) {
  const { subtotal, discount, tax, premium, remote, blocked } = order;
  if (discount < 0n || discount > subtotal || tax < 0n) return { tag: 'Err', error: { tag: 'InvalidOrder' } };
  if (blocked) return { tag: 'Err', error: { tag: 'Blocked' } };
  const net = subtotal - discount;
  const threshold = premium && offer ? 3000n : 5000n;
  let delivery = remote ? 250n : 0n;
  if (net < threshold) delivery += premium ? 299n : 499n;
  return { tag: 'Ok', value: { net, delivery, total: net + delivery + tax } };
}

function* orders() {
  for (const premium of [false, true])
    for (const remote of [false, true])
      for (const blocked of [false, true])
        for (const tax of [-1n, 0n, 600n])
          for (const discount of [-1n, 0n, 1n, 500n])
            for (const subtotal of [-1n, 0n, 1n, 2999n, 3000n, 3001n, 3499n, 3500n, 3501n, 4999n, 5000n, 5001n, 9007199254740993n])
              yield Object.freeze({ subtotal, discount, tax, premium, remote, blocked });
}

export async function score(quote) {
  const report = { required: 0, missed: 0, preserved: 0, regressions: 0 };
  for (const order of orders()) {
    const before = expected(order, false);
    const after = expected(order, true);
    const same = isDeepStrictEqual(before, after);
    report[same ? 'preserved' : 'required']++;
    let actual;
    try {
      actual = await quote(order);
    } catch (error) {
      actual = { threw: String(error) };
    }
    if (!isDeepStrictEqual(actual, after)) {
      report[same ? 'regressions' : 'missed']++;
      report.firstFailure ??= { order, before, after, actual };
    }
  }
  return report;
}
