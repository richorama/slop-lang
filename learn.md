# Learn slop-lang in Y Minutes

**Six small programs and one change request.** Start with a price in pennies.
Finish by finding a bug that passes every example. No previous Lisp required.

Open **Lessons** in the [local playground](web/README.md), or save any `slop`
block below as `<module-name>.slop`. Each is a complete, independent program.
From the source checkout with Node 24:

```sh
npm ci && npm run build
node dist/src/cli.js test prices.slop
```

## 01 · Read from the left

Put the operation first. Read `* price count` as “multiply price by count”.
Indent by two spaces per level. A semicolon starts a comment.

```slop
module prices

; Parameters have types. The arrow names the result type.
; ! pure means no effects. The body is one expression.
defn cost [price: Int, count: Int] -> Int ! pure
  body
    * price count

; An example passes when its expression is true. = compares values.
example "three coffees"
  = (cost 250 3) 750

; Parentheses put a nested call on one line. Indentation works too.
example "coffee and a pastry"
  = 450
    + (cost 250 1) 200
```

**Try:** Change 250 to 251 in the first example and run it again. The types
still match, but “three coffees” fails: 251 × 3 is 753, not 750. Undo the
change and rerun to see both examples pass.

**In a terminal:** Save the program as `prices.slop` and run
`node dist/src/cli.js watch prices.slop --test` to rerun the examples on
each save. Stop with Ctrl+C. You can also [edit in VS Code](editors/vscode/README.md).

## 02 · Bind once, choose a branch

A `let` binds one name inside the indented expression below it. No reassignment.
Both branches of `if` must return the same type. Only one runs.

```slop
module vouchers

defn payable [price: Int, voucher: Int] -> Int ! pure
  body
    let net = - price voucher
      if < net 0
        0
        net

example "no cash back"
  = (payable 300 500) 0

example "keep the difference"
  = (payable 300 50) 250
```

**Try:** Replace the first branch’s 0 with "free". Follow the diagnostic back to the source. There is no conversion from String to Int.

## 03 · Update without mutation

A record has a name and typed fields. Supply each field once with `:name`.
A dotted path reads a field. `with` produces a new value.

```slop
module baskets

record Basket
  subtotal: Int
  premium: Bool

defn upgrade [basket: Basket] -> Basket ! pure
  body
    with basket :premium true

example "the original is still ordinary"
  let old = Basket :subtotal 3000 :premium false
    let next = upgrade old
      and
        not old.premium
        next.premium
        = old.subtotal next.subtotal
```

**Try:** Also set :subtotal 0 in the upgrade. Which part of the example notices?

## 04 · Handle absence explicitly

A `Vec<Int>` contains only integers. Indexing it returns an `Option<Int>`:
`Some` carries a value, `None` does not. A `match` must cover both.

```slop
module menu

defn first-price [items: Vec<Int>] -> Int ! pure
  body
    match at items 0
      case Some price
        price
      case None
        0

example "first price"
  = (first-price [250, 400]) 250

example "empty menu"
  = (first-price []) 0

; Division also makes failure explicit.
example "division by zero"
  = (div 250 0) None
```

**Try:** Delete the None arm, including its 0. The compiler notices even if you delete the empty-menu example too.

## 05 · Pass a function, check its promise

`map` calls a pure function for each item. A function’s `ensures` clause
checks its `result` at runtime on every normal return, even inside a callback.
`filter-map` keeps only `Some` payloads; `string-join` puts a separator between them.

```slop
module sale

defn half [price: Int] -> Int ! pure
  requires >= price 0
  ensures <= result price
  body
    match div price 2
      case Some pennies
        pennies
      case None
        0

example "half price, rounded down"
  = (map [200, 301] half) [100, 150]

example "anonymous function"
  = [201, 302]
    map [200, 301]
      fn [price: Int] -> Int ! pure
        + price 1

; Take two pages and join their items without a loop of appends.
example "prices on the first two pages"
  let pages = [[200, 301], [99], []]
    = (vec-flatten (vec-slice pages 0 2)) [200, 301, 99]

; Produce one text value without repeatedly copying a growing prefix.
example "list nonzero prices"
  let labels =
    filter-map [200, 0, 301]
      fn [p: Int] -> Option<String> ! pure
        if > p 0
          Some (int-to-string p)
          None
    = (string-join labels ", ") "200, 301"
```

**Try:** Replace the Some branch’s pennies with (+ price 1). Look for C_ENSURES. A failed contract is different from an example returning false.

## 06 · Separate rejection from calculation

Use `Result` for expected errors. Ordered `reject` rules return `Err` on the
first match. Otherwise `accept` wraps its expression in `Ok`. Stable UUIDs
identify exported declarations across edits. Money is still in pennies.

```slop
module delivery
export fee DeliveryError

enum DeliveryError
  id "018f0000-0000-7000-8000-000000000105"
  InvalidSubtotal

defn fee [premium: Bool, subtotal: Int] -> Result<Int, DeliveryError> ! pure
  id "018f0000-0000-7000-8000-000000000106"
  reject DeliveryError.InvalidSubtotal when < subtotal 0
  accept
    if >= subtotal 5000
      0
      499

example "ordinary delivery"
  = (fee false 2500) (Ok 499)

example "free for large orders"
  = (fee true 5000) (Ok 0)
```

**Try:** Change 5000 to 3000. Both examples still pass. What happens to an ordinary £35 basket?

## 07 · Specify the edit

Now the request: **free delivery from £30 for premium customers only**.
In the playground choose **Delivery challenge**. Start from the original
module. The following is a separate [premium.change](examples/premium.change),
not more source to paste into the module:

```change
change fee
  preserve rejection-policy
  preserve when not premium
  preserve when < subtotal 3000
  ensure when and premium (>= subtotal 3000)
    = after 0
  ensure <= after before
```

- `preserve rejection-policy` protects the ordered rejection rules.
- `preserve when` compares the whole successful value on matching inputs.
- `ensure` can relate old and new successful values, `before` and `after`.
  Here those are fees, not `Ok` wrappers. A changed rejection also fails review.

**Try three edits:**

1. Leave the code alone. The examples pass, but a premium £30 basket still costs 499p to deliver.
2. Lower the threshold for everybody. Now ordinary customers get an unintended discount.
3. Replace the condition with `if or (>= subtotal 5000) (and premium (>= subtotal 3000))`. Keep the two branches. Run again. Then try `>` instead of `>=` at 3000.

Reproduce the first failure from the checkout (expected exit status 1):

```sh
node dist/src/cli.js compare examples/delivery.slop examples/delivery.slop fee \
  --generated --change examples/premium.change
```

This contract is about **one transition**, not every future call. Generated
inputs give evidence, not proof. [Review the fix with the CLI](design/changes.md),
[build a sample app](examples/README.md), or continue with the
[extended banking and JavaScript walkthrough](design/walkthrough.md).
