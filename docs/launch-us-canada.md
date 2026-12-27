# First route: United States to Canada

Corridor's first mainnet route: Canadian freelancers and small exporters paid by clients in the
United States. This page says why, what is missing, and in what order we would close the gaps.
Figures were gathered on 2026-12-27. Where a figure comes from a secondary source, it says so.

## Why this route

- **Many Canadians work for themselves.** In 2023 an average of 2,652,600 people were
  self-employed, 13.2% of everyone employed
  ([Statistics Canada](https://www.statcan.gc.ca/o1/en/app/6375-study-experiences-self-employed-workers-canada-2023)).
  We found no official count of those paid by clients abroad.
- **The cost hides in the rate.** Canada's Financial Consumer Agency found that banks' currency
  conversion markups "typically range from approximately 1% to 4% relative to the mid-market
  exchange rate", and that the cost "is embedded within an all-inclusive exchange rate": banks do
  not show it as a fee ([FCAC, Review of banking fees in Canada](https://www.canada.ca/en/financial-consumer-agency/programs/research/banking-fees/currency-conversion-markup.html)).
  On a US$300 invoice, that is about US$3 to US$12 the freelancer never sees on a statement.
  PayPal's Canadian fee page refers to its user agreement for how it converts currency
  ([PayPal Canada](https://www.paypal.com/ca/digital-wallet/paypal-consumer-fees)); we have not
  checked its markup.
- **The rate moves.** The Bank of Canada publishes a new US dollar rate every business day
  ([Bank of Canada](https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/)). A
  freelancer who invoices in US dollars learns the Canadian amount only when the money is
  converted.
- **Corridor answers those three.** The payee names the Canadian dollars that must land, sets a
  floor, and keeps the US dollars if the rate falls below it. The anchor's fee and rate are shown
  in the quote, not hidden in it. A client can pay in USDC from Stellar, Base, Ethereum or Arc,
  with no account at a payment company. Every step is on a public ledger.

This is a hypothesis. The [payee interviews](interviews.md) test it before any mainnet work.

## What is missing, and what we found

`npm run mainnet-anchors -w cli -- <domain>` reads what an anchor publishes. On 2026-12-27:

| Anchor | What we found | Can Corridor use it today? |
| --- | --- | --- |
| stablecorp.ca | Issues QCAD, a Canadian-dollar stablecoin backed 1:1 by Canadian dollars, and is backed by Circle, Coinbase and the "Stellar Foundation", in its words, among others ([Stablecorp](https://stablecorp.ca/llms.txt)). Its older QCAD issue is on Stellar: 58 accounts and about 3,502 QCAD, according to Stellar's public ledger. Its stellar.toml does not load, so it offers no SEP-24 withdrawals or SEP-38 quotes | No |
| bitbuy.ca, shakepay.com, newton.co, coinsquare.com, ndax.io, wealthsimple.com | Canadian crypto platforms. No stellar.toml we could load | Unknown |
| testanchor.stellar.org | The Stellar Development Foundation's test anchor. Passes `--testnet`, but pays out only US dollars | Testnet only |

So no anchor that pays out Canadian dollars can be used today. There were three gaps. Code closed
two of them on 2026-12-26; the first needs an agreement with an anchor.

1. **An anchor that takes Circle USDC and pays Canadian dollars**, with firm quotes (SEP-38). Two
   ways to get one:
   - **Ask one to add it.** Stablecorp already turns Canadian dollars into a coin and back, and is
     backed by both Circle and Stellar's foundation. It would need a SEP-24 and
     SEP-38 service for Circle USDC.
   - **Swap on the way.** Corridor swaps USDC to QCAD on Stellar's exchange, and a QCAD anchor
     pays out the Canadian dollars. This needs QCAD on Stellar to be current, not the older issue,
     and an anchor that withdraws QCAD over SEP-24 at a firm rate. Neither exists today.
2. **Sign-in for contract accounts. Closed in code.** The payee's money sits in a smart account,
   and most anchors sign in ordinary accounts only (SEP-10). Corridor now signs in with SEP-10 as
   one shared account, the cash-out key, with a memo for each payee, the pattern custodial wallets
   use. The anchor sees each payee as its own customer. The USDC still goes from the payee's smart
   account to the anchor, under the same on-chain policy. Tested live on SDF's test anchor
   (`npm run payee-form -w cli`, recorded as the `payee_form` payout and checked by
   `npm run verify`). What a mainnet anchor must still accept: a payment that comes from a
   contract account, to the memo it gave.
3. **Identity checks. Closed in code.** The anchor checks the payee once, with whatever ID it
   needs, in its own SEP-24 form. The payout now waits for the payee to fill it in, then goes on
   by itself. The form signs the payee in at the anchor, so the service gives its link only to the
   payee, who signs for it with the wallet key; the Telegram bot sends it to the payee's chat.
   Corridor never sees identity documents. On the test anchor, the live run plays the payee.

## Rules

- **In Canada,** the Stablecoin Act received royal assent on 2026-03-26. It sets up Bank of
  Canada oversight of stablecoin issuers, and is meant to come into force in fall 2027
  ([Osler](https://www.osler.com/en/insights/reports/2026-osler-legal-outlook/stablecoins-in-canada-from-legislation-to-implementation/)).
  The draft Stablecoin Regulations, published for comment on 2026-10-24, would have issuers
  register with the Bank of Canada, and bring payment service providers that handle prescribed
  stablecoins under the Retail Payment Activities Act
  ([Canada Gazette](https://gazette.gc.ca/rp-pr/p1/2026/2026-10-24/html/reg1-eng.html)).
- **What that means for Corridor.** The anchor converts money and holds the licence. Corridor
  writes requests and receipts, and its key can only send a paid request's USDC to the anchor that
  request names. Whether that alone makes Corridor a payment service provider under the Retail
  Payment Activities Act, or a money services business for FINTRAC, in Canada or the US, is a
  question for a lawyer before launch. We do not assume the answer.

## Price

A starting point to test in the interviews, not a decision: Corridor charges 0.5% of the
payment, shown in the quote, with nothing hidden in the rate. The anchor's own fee and rate are
shown beside it, as the app does now. Whether the total beats a payee's usual route depends on
the anchor's price; the interviews and the pilot measure it.

## Order of work

| Step | Done when |
| --- | --- |
| 1. Interview 10 Canadian freelancers paid from the US | Notes in [interviews.md](interviews.md); the price and the floor tested |
| 2. Agree terms with one anchor | It accepts Circle USDC, gives firm Canadian-dollar quotes (SEP-38) for SEP-24, and accepts the payment from the payee's smart account to its memo. Then `CASHOUT_ANCHOR` and `CASHOUT_FIAT=CAD` point Corridor at it |
| 3. Legal advice in Canada and the US | A written view on whether Corridor itself needs to register |
| 4. Audit the contracts | Router, price guard, cash-out policy and payee account reviewed by an outside firm |
| 5. Mainnet pilot | 20 payees, at most US$500 a request, every payment checked by `npm run verify` |
| 6. Measure | Canadian dollars landed against the payee's target, time to payout, and what each payee would have lost through their usual route |
