# First route: United States to Nigeria

Corridor's first mainnet route: Nigerian freelancers and small exporters paid by clients in the
United States. This page says why, what is missing, and in what order we would close the gaps.
Figures were gathered on 2026-12-26. Where a figure comes from a secondary source, it says so.

## Why this route

- **It is large.** Nigeria received about $21 billion in remittances in 2024, more than a third of
  all that went to Sub-Saharan Africa ([Nairametrics, citing the CBN and the World Bank](https://nairametrics.com/2025/07/26/diaspora-remittances-to-nigeria-hit-20-93b-in-2024);
  [BusinessDay](https://businessday.ng/news/article/world-bank-predicts-bigger-diaspora-remittance-for-nigeria-in-2024/)).
  Sources differ by about a billion dollars, depending on whose series they use.
- **Getting paid for work is harder than receiving a gift.** The fee for a $200 family transfer
  from the US is low: about 2.72% in the third quarter of 2025, according to comparison sites
  that cite the World Bank's survey ([Arca](https://arcawallet.app/blog/us-to-nigeria-remittance-costs-explained/),
  [RemitFinder](https://www.remitfinder.com/best-exchange-rate-to-send-money-from-usa-to-nigeria)).
  We have not checked that figure at the source. A freelancer's invoice takes another path:
  - **PayPal:** guides report that personal accounts in Nigeria cannot receive payments
    ([Guardian Nigeria](https://guardian.ng/business-services/best-apps-receive-international-payments-nigeria-2/)).
  - **Payoneer:** guides report a $4 fee on US dollar withdrawals under $400, and a conversion
    rate up to 3.5% below the mid-market rate ([Wise](https://wise.com/gb/blog/payoneer-nigeria);
    [WorldFirst](https://www.worldfirst.com/af/blog/business-banking-insights/payoneer-review-nigeria/)).
    On a $300 invoice that could be about 4.8%. These are guide figures, not Payoneer's price
    list.
  - **The rate moves.** Guides advise freelancers to hold dollars and convert later, because the
    naira moves between invoice and payout ([Cleva](https://www.getcleva.com/blog/receiving-dollar-payments-in-nigeria-best-platforms-and-what-to-avoid)).
- **Corridor answers those three.** The payee names the naira that must land, sets a floor, and
  keeps the dollars if the rate falls below it. A client can pay in USDC from Stellar, Base,
  Ethereum or Arc, with no account at a payment company. Every step is on a public ledger.

This is a hypothesis. The [payee interviews](interviews.md) test it before any mainnet work.

## What is missing, and what we found

`npm run mainnet-anchors -w cli -- <domain>` reads what an anchor publishes. On 2026-12-26:

| Anchor | What its stellar.toml says | Can Corridor use it today? |
| --- | --- | --- |
| ngnc.online | Mainnet. Issues NGNC, its own naira coin. Does not list Circle USDC, no SEP-38 quotes, no SEP-45 | No |
| slimepay.com | An open-source anchor for USDC to Nigerian bank accounts ([code](https://github.com/slimepay/stellar-anchor)), but its toml is for testnet | Not yet |
| paychant.com, cowrie.exchange, yellowcard.io, linkerfi.com, flutterwave.com | No stellar.toml we could load | Unknown |

So no anchor that pays out naira passes Corridor's check today. Three gaps:

1. **An anchor that takes Circle USDC and pays naira**, with firm quotes (SEP-38). Two ways to get
   one:
   - **Ask one to add it.** Slimepay already handles USDC to bank accounts. NGNC could take Circle
     USDC beside its own coin.
   - **Swap on the way.** Corridor swaps USDC to NGNC on Stellar's exchange, and NGNC pays out the
     naira. This needs NGNC to withdraw NGNC over SEP-24 at a firm rate. We have not checked that.
2. **Sign-in for contract accounts (SEP-45).** The payee's money sits in a smart account, and
   anchors sign in ordinary accounts only (SEP-10). Either the anchor adds SEP-45, or the payee's
   own wallet signs in and the anchor accepts the payment from the smart account. The second
   needs the anchor's agreement.
3. **KYC.** The anchor checks the payee once, for example with a BVN or NIN, as Slimepay's anchor
   does. Corridor never holds identity documents.

## Rules

- **In Nigeria,** the Investments and Securities Act 2025 treats digital assets, stablecoins
  included, as securities, and the SEC registers exchanges and other virtual asset service
  providers. It has registered Quidax and Luno, among others
  ([SEC Nigeria](https://sec.gov.ng/for-investors/keep-track-of-circulars/sec-nigeria-grants-approvals-to-digital-asset-exchanges-and-other-virtual-asset-service-providers/);
  [Chambers](https://chambers.com/practice-guides/guides/blockchain-crypto-assets-2026/nigeria/law-and-practice)).
  The CBN issued its own rules for non-security virtual assets in 2026, and operators have asked
  for a single licensing route ([Techeconomy](https://techeconomy.ng/nigerias-stablecoin-industry-needs-one-licensing-route-vaspa)).
- **What that means for Corridor.** The anchor converts money and holds the licence. Corridor
  writes requests and receipts, and its key can only send a paid request's USDC to the anchor that
  request names. Whether that alone needs registration in Nigeria, or in the US, is a question for
  a lawyer before launch. We do not assume the answer.
- **In the US,** a 1% federal excise tax has applied since 2026-01-01 to transfers funded with cash,
  money orders or cashier's checks, according to a comparison site
  ([Arca](https://arcawallet.app/blog/us-to-nigeria-remittance-costs-explained/)). A client paying
  in USDC from their own wallet does not use those.

## Price

A starting point to test in the interviews, not a decision: Corridor charges 0.5% of the
payment, shown in the quote, with nothing hidden in the rate. The anchor's own fee and rate are
shown beside it, as the app does now. Against a Payoneer withdrawal of about 4.8% on $300, that
leaves room for the anchor's margin and still lands more.

## Order of work

| Step | Done when |
| --- | --- |
| 1. Interview 10 Nigerian freelancers paid from the US | Notes in [interviews.md](interviews.md); the price and the floor tested |
| 2. Agree terms with one anchor | It accepts Circle USDC, quotes naira (SEP-38), and accepts payment from the payee's smart account, or offers SEP-45 |
| 3. Legal advice in Nigeria and the US | A written view on whether Corridor itself needs to register |
| 4. Audit the contracts | Router, price guard, cash-out policy and payee account reviewed by an outside firm |
| 5. Mainnet pilot | 20 payees, at most $500 a request, every payment checked by `npm run verify` |
| 6. Measure | Naira landed against the payee's target, time to payout, and what each payee would have lost through their usual route |
