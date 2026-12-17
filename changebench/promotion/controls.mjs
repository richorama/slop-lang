// Paired edits to a workspace that already implements Commerce 001.
export const edits = ['original', 'round nearest', 'uncapped', 'stack discounts', 'ignore voucher', 'old delivery net', 'correct'];

export async function seedPromotion(language, dir, edit, replace) {
  if (edit === 'original') return;
  const round = edit === 'round nearest', uncapped = edit === 'uncapped';
  const stack = edit === 'stack discounts', ignore = edit === 'ignore voucher';
  if (language === 'typescript') {
    await replace(`${dir}/pricing.mts`, '  return amount;', `  if (!order.premium) return amount;
  const rate = ${round ? '(order.subtotal * 15n + 50n)' : 'order.subtotal * 15n'} / 100n;
  const promo = ${uncapped ? 'rate' : 'rate > 2000n ? 2000n : rate'};
  return ${stack ? 'amount - promo' : ignore ? 'order.subtotal - promo' : 'promo > order.discount ? order.subtotal - promo : amount'};`);
    if (edit === 'old delivery net') await replace(`${dir}/checkout.mts`, 'order.blocked, net)', 'order.blocked, order.subtotal - order.discount)');
  } else {
    await replace(`${dir}/pricing.slop`, '        Some amount', `        if order.premium
          match div ${round ? '(+ (* order.subtotal 15) 50)' : '(* order.subtotal 15)'} 100
            case None
              None
            case Some rate
              let promo =
                ${uncapped ? 'rate' : `if > rate 2000
                  2000
                  rate`}
                ${stack ? 'Some (- amount promo)' : ignore ? 'Some (- order.subtotal promo)' : `if > promo order.discount
                  Some (- order.subtotal promo)
                  Some amount`}
          Some amount`);
    if (edit === 'old delivery net') await replace(`${dir}/checkout.slop`, '(field order :blocked) net', 'order.blocked (- order.subtotal order.discount)');
  }
}
