type Account = Readonly<{ id: string; pence: bigint }>;
type Transfer = Readonly<{ source: Account; destination: Account }>;
type Reason = "InvalidAmount" | "InvalidBalance" | "SameAccount" | "InsufficientFunds";
type Outcome = { tag: "Ok"; value: Transfer } | { tag: "Err"; error: { tag: Reason } };

function decide(source: Account, destination: Account, amount: bigint): Reason | undefined {
  const rules = {
    InvalidAmount: () => amount <= 0n,
    InvalidBalance: () => source.pence < 0n || destination.pence < 0n,
    SameAccount: () => source.id === destination.id,
    InsufficientFunds: () => source.pence < amount,
  } satisfies Record<Reason, () => boolean>;
  return (Object.keys(rules) as Reason[]).find(key => rules[key]());
}

function accept(source: Account, destination: Account, amount: bigint): Transfer {
  return {
    source: { ...source, pence: source.pence - amount },
    destination: { ...destination, pence: destination.pence + amount },
  };
}

export function transfer(source: Account, destination: Account, amount: bigint): Outcome {
  const reason = decide(source, destination, amount);
  if (reason) return { tag: "Err", error: { tag: reason } };
  const value = accept(source, destination, amount);
  // Same success postcondition as examples/banking.slop, including identity.
  const { source: from, destination: to } = value;
  if (!(from.id === source.id && to.id === destination.id &&
        from.pence === source.pence - amount && to.pence === destination.pence + amount &&
        from.pence >= 0n && to.pence >= 0n &&
        from.pence + to.pence === source.pence + destination.pence)) {
    throw new Error("C_ENSURES");
  }
  return { tag: "Ok", value };
}
