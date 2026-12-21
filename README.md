# Corridor

**Get paid from anywhere. Land the exact amount.**

Corridor is a payment link for people who are paid from abroad. The payee names the amount they
want in local money and a floor. The payer pays in USDC on Stellar, Base, Ethereum or Arc, or in
another dollar coin. The payee gets that amount through a Stellar anchor, or keeps the dollars.

Built on [Stellar](https://stellar.org). Runs on testnet. The contracts are not audited.

<img src="docs/receipt.png" alt="A Corridor receipt: 5.00 USD landed, paid from Base, with a transaction hash for each step" width="380">

## Check it in 30 seconds

```bash
git clone https://github.com/LORDS-001/Corridor && cd Corridor
npm ci && npm run verify
```

This reads public ledgers only. It needs no keys and never asks a Corridor server. It checks that
every contract runs the recorded code, that every payment did what this page says, and that every
attack failed for the stated reason.

|                                            |                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Router                                     | [`CBLIYT…BUJM`](https://stellar.expert/explorer/testnet/contract/CBLIYTQUN6U3ULQTSFZDIEI4DXZO5YBENESO4QFDVODYYVY4DVJKBUJM) |
| A payment from Base, settled on Stellar    | [`cdf5470d…`](https://stellar.expert/explorer/testnet/tx/cdf5470dab48055369558bfe4e76fd2aee2ef1db3efe47b0403101ab0afdb5c9) |
| An anchor payout under the on-chain policy | [`719b8a07…`](https://stellar.expert/explorer/testnet/tx/719b8a071bcac460702bdd04a005e31a6479932b0735825ae5202836d62473bb) |
| A depegged coin, refused                   | [`fba79a70…`](https://stellar.expert/explorer/testnet/tx/fba79a7068fe4145d336b9f0541a89b955d6ed38ef1e8d32bac98d89ce9c9d58) |

Every address and hash is in [deployments.json](deployments.json), which the scripts write.

## Who it is for

Freelancers and small exporters who invoice clients abroad. They do not know what will arrive
until it arrives: fees and rates come off along the way, and the client often holds dollars on a
different chain. Corridor turns this around. The payee says what must land, and the app works out
what the payer sends.

## It works

Each row is a real testnet transaction.

| Step                                                          | Transaction                                                                                                                |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Request created and paid in USDC on Stellar                   | [`beedbb5a…`](https://stellar.expert/explorer/testnet/tx/beedbb5ab8cfef068a43eb6978c41c3d5c22ac2d71f1e1b96ca9f2212564bbc3) |
| Paid in another coin: price checked, swapped, change returned | [`54c51bed…`](https://stellar.expert/explorer/testnet/tx/54c51beda85d42725e51b1a1ddbbf3b46f534dd1e561a36c50776ce9f6c1ae1f) |
| USDC burned on Base                                           | [`0x3459227b…`](https://sepolia.basescan.org/tx/0x3459227b9fcc1392491f34d0667889b9cfae324f8fd5abe7732c93940fcd0ab7)        |
| The same payment settled on Stellar                           | [`cdf5470d…`](https://stellar.expert/explorer/testnet/tx/cdf5470dab48055369558bfe4e76fd2aee2ef1db3efe47b0403101ab0afdb5c9) |
| USDC burned on Arc                                            | [`0x30531d5a…`](https://explorer.testnet.arc.io/tx/0x30531d5a38973fb66113def68a873f2110497d85d22efb3776dd816f6d817655)     |
| The same payment settled on Stellar                           | [`f6cb64b9…`](https://stellar.expert/explorer/testnet/tx/f6cb64b9af96c98132fdd91267b83aa6f6a41193568b4a1bb143ce1034c14e07) |
| Request closed while money was on its way: payer refunded     | [`8ba20b6d…`](https://stellar.expert/explorer/testnet/tx/8ba20b6d8c1b095a7280274dd5fb012986d3dc5acaab9a198a1c4ce18e55e244) |
| USDC sent to the anchor by the payee's smart account          | [`719b8a07…`](https://stellar.expert/explorer/testnet/tx/719b8a071bcac460702bdd04a005e31a6479932b0735825ae5202836d62473bb) |
| Payout recorded on the request                                | [`fae31f7c…`](https://stellar.expert/explorer/testnet/tx/fae31f7cc3a4ca01005bb1622bd28629612338ba2a8c466b0a5beac7689390c8) |
| Rate fell below the floor: held, the payee keeps the USDC     | [`9d5c2a0a…`](https://stellar.expert/explorer/testnet/tx/9d5c2a0a774f4607444c21f17e433462926ecc96ac4a5d689dc5af6be5820b30) |

## Attack lab

`npm run attack` tries 16 ways to cheat. A wallet would refuse to send these, because they fail in
simulation, so the lab signs and submits them anyway. Each one failed on the ledger.

| #   | Attempt                                        | Stopped by      | Result                 | Transaction                                                                                                                |
| --- | ---------------------------------------------- | --------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A1  | Pay with a coin trading at $0.95               | Price guard     | PegBroken #101         | [`fba79a70…`](https://stellar.expert/explorer/testnet/tx/fba79a7068fe4145d336b9f0541a89b955d6ed38ef1e8d32bac98d89ce9c9d58) |
| A2  | Pay while an oracle price is stale             | Price guard     | StaleOracle #102       | [`deb04e5e…`](https://stellar.expert/explorer/testnet/tx/deb04e5e013ab3c5072d836dc5ace2b58d60aa72dda0fcb3ae5dc5a3be30eb2f) |
| A3  | Pay while the oracles disagree                 | Price guard     | QuorumFailed #103      | [`78cbf916…`](https://stellar.expert/explorer/testnet/tx/78cbf9162dd703e80c8cbe6d78a3e392fa0394b5b94b5dda89f286a49c157511) |
| A4  | Pay through a manipulated pool                 | Price guard     | RateDeviation #104     | [`27696d9d…`](https://stellar.expert/explorer/testnet/tx/27696d9d79aa995bb09a05c6246e1187aca6782dfa48257c624801ba72712a0d) |
| A5  | Take a swap below the payer's minimum          | Router          | SlippageExceeded #10   | [`0c6a7a9a…`](https://stellar.expert/explorer/testnet/tx/0c6a7a9a6f099ba40dbb744260801dc4299380231532d00121fcad2e7aff9a09) |
| A6  | Pay after the deadline                         | Router          | RequestExpired #5      | [`00695cc1…`](https://stellar.expert/explorer/testnet/tx/00695cc1d6d17707ca3c4bf3ffc314de537cff6374105461110aff32c932852a) |
| A7  | Pay a request that is already paid             | Router          | NotOpen #7             | [`0d82ca1f…`](https://stellar.expert/explorer/testnet/tx/0d82ca1f7f3d92a0c9056ce771c6e147cedc7033f850c26b0a63a9307b161947) |
| A8  | Underpay by the smallest possible unit         | Router          | InsufficientPayment #9 | [`3121d549…`](https://stellar.expert/explorer/testnet/tx/3121d549082eebe53b31f863a66daea0ea4201865fae6ee529163268296dc55a) |
| A9  | Pay with a coin that is not allowed            | Router          | AssetNotAllowed #8     | [`827f6d1c…`](https://stellar.expert/explorer/testnet/tx/827f6d1c91763beb154947e3ac6474420028f528f1c26c9f118db4bdfb891d66) |
| A10 | Replay a CCTP payment                          | Router          | MessageUsed #11        | [`ccfa0f65…`](https://stellar.expert/explorer/testnet/tx/ccfa0f65da09412b1a2df421ee73b0cb15dbee698e9707668f6cb6090292dc2b) |
| A11 | Settle with CCTP money sent elsewhere          | Router          | WrongRecipient #12     | [`96ea1180…`](https://stellar.expert/explorer/testnet/tx/96ea1180454b35b37ea97fbbf903f066d25e79c889127dc7d4ea7b522fddf81e) |
| A12 | Expire an open request early                   | Router          | NotExpired #6          | [`d0e55835…`](https://stellar.expert/explorer/testnet/tx/d0e55835e8d3fdace9b7ef58e8b156b0ad02bcaebccf326ba03180bfd940fe13) |
| A13 | Pay while the router is paused                 | Router          | Paused #1              | [`1ea970f8…`](https://stellar.expert/explorer/testnet/tx/1ea970f8301ff0f85ca914f6b1b2bbbdc1b131932f399266df9c49346296ccde) |
| A14 | Cash out to an anchor the payee did not choose | Cash-out policy | AnchorNotAllowed #201  | [`d5320548…`](https://stellar.expert/explorer/testnet/tx/d5320548699816f50f3259ae5d7b167aac633c6f5b6fe89574393f3fbe01b5b6) |
| A15 | Cash out more than the request paid            | Cash-out policy | OverLimit #202         | [`78839f45…`](https://stellar.expert/explorer/testnet/tx/78839f45c1dd5757cd2c31d61174bc22aa37b5a8fedf18ccc329276f455bbb53) |
| A16 | Cash out after the rate fell below the floor   | Rate floor      | Held, no payout        | [`c7dde792…`](https://stellar.expert/explorer/testnet/tx/c7dde792aa5ff317c74c9007a80e076cba9032e9752a2bba668ebd3a48ce6ebc) |

## How it works

```mermaid
flowchart LR
  P[Payer] -- "USDC or another dollar on Stellar" --> R[Router]
  P -- "USDC on Base, Ethereum or Arc" --> C[Circle CCTP] --> R
  R -- "is the price fair?" --> G[Price guard]
  R -- "swap" --> D[Soroswap]
  R -- "exact USDC" --> A[Payee's smart account]
  R -. "anything over" .-> P
  A -- "only what the policy allows" --> N[Anchor] --> B[Local money]
```

- **One transaction.** A Stellar payment is checked, swapped, delivered and refunded together, or
  not at all.
- **Two prices must agree.** A coin other than USDC is accepted only if at least two oracle
  contracts put it within 1% of a dollar, and the swap matches their price.
- **Cross-chain money cannot get stuck.** Only the router can redeem the transfer. It either
  settles the request or refunds the payer.
- **The payout key is on a leash.** The payee's wallet owns the account. Corridor's key can send
  one paid request's USDC to the anchor that request names, once, before the deadline.

[ARCHITECTURE.md](ARCHITECTURE.md) has the details and the trust assumptions.

## What is real, and what is not

Real, on public testnets: the contracts, USDC, Circle's CCTP and its attestations, the Soroswap
exchange, the Reflector and RedStone oracles, and the anchor protocols (SEP-10, 24, 38 and 45).

Not real, or not proven:

- **The bank payout is simulated.** The anchor is the Stellar Development Foundation's test
  anchor. It runs the real protocol but moves no fiat. Its forms are filled with test data. It
  offers only USD for this flow today, so the demo lands USD.
- **The anchor's own figure can differ.** It reports paying a little more than it quoted.
  Corridor compares the floor with the quote.
- **tPYUSD and tUSDX are our own test coins.** We provide their liquidity and part or all of
  their prices, and the scripts reset their pools between runs.
- **The floor check runs in our service.** Target, floor and anchor are fixed on the ledger when
  the request is made. Comparing them with a new rate happens off-chain, because rates do. If the
  service misbehaved, the policy still limits the money to the payee's chosen anchor.
- **The held demo is staged.** The test rate is fixed, so that request's floor is set one cent
  above it.
- **Payments from Ethereum Sepolia** use the same code as Base and Arc, but have not been run live.
- **No audit, no mainnet deployment, no users yet.**

## Run it

You need Node 22.18 or later. For the contracts, also [rustup](https://rustup.rs) and
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. `make` is optional: each
target is one of these commands.

```bash
npm ci
npm start               # the quote service and the app, at http://localhost:5173
npm run verify          # check the record above, no keys needed
npm run demo            # one payment of each kind, live
npm run attack          # the attack lab, live
npm test                # JavaScript tests
bash scripts/check.sh   # contract format, tests, lints and build
npm run e2e -w web      # a real payment in a browser, and accessibility checks
```

In the app, choose **Try it with a test wallet**. There is nothing to install or fund.

The demo and attack scripts make their own testnet keys. Payments from Base or Arc also need a
little testnet USDC and gas in the wallet that `npm run fund -w cli` prints. Payouts need the
cash-out key that a deployment names, so to run those yourself, first deploy your own copy with
`npm run deploy`.

## Layout

| Folder                  | What is in it                                                         |
| ----------------------- | --------------------------------------------------------------------- |
| [contracts/](contracts) | Router, price guard, exchange adapter, cash-out policy, smart account |
| [sdk/](sdk)             | TypeScript client for browsers and Node                               |
| [service/](service)     | Quotes, payouts and the cross-chain relayer                           |
| [web/](web)             | The app                                                               |
| [cli/](cli)             | Deploy, demo, attack lab and verify                                   |
| [fuzz/](fuzz)           | Fuzz target for cross-chain messages                                  |
