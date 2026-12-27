# Corridor

[![Verify](https://github.com/LORDS-001/Corridor/actions/workflows/verify.yml/badge.svg)](https://github.com/LORDS-001/Corridor/actions/workflows/verify.yml)
[![Live](https://github.com/LORDS-001/Corridor/actions/workflows/live.yml/badge.svg)](https://github.com/LORDS-001/Corridor/actions/workflows/live.yml)
[![CI](https://github.com/LORDS-001/Corridor/actions/workflows/ci.yml/badge.svg)](https://github.com/LORDS-001/Corridor/actions/workflows/ci.yml)

**Get paid from anywhere. Land the exact amount.**

Corridor is a payment link for people who are paid from abroad. The payee names the amount they
want in local money and a floor. The payer pays in USDC on Stellar, Base, Ethereum or Arc, or in
another dollar coin. The payee gets that amount through a Stellar anchor, or keeps the dollars.

- **The payee names what lands.** The app works out what the payer sends, from any of four
  chains, and returns anything over in the same transaction.
- **The payout key is on a leash.** Corridor can send one paid request's USDC to the anchor that
  request names, once, and the contract refuses anything else. If the rate falls below the
  payee's floor, Corridor holds the payout and the payee keeps the USDC.
- **Every claim can be checked.** Sixteen ways to cheat were tried live: fifteen failed on the
  ledger, and one payout was held at the floor. `npm run verify` checks every payment and attack
  on this page from public ledgers, with no keys. The Verify badge above runs it every day.

Built on [Stellar](https://stellar.org) for
[Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). All
of it was written from 2026-12-20, inside the submission window. Runs on testnet. The contracts
are not audited.

On testnet the payout lands in US dollars, because the one test anchor that can quote pays out
only USD. On mainnet the same flow lands Canadian dollars, euros or pesos through an anchor that
pays out that currency. Corridor already reads each anchor's published terms and says which ones it can
use.

**Watch it:** [the demo video on YouTube](https://youtu.be/stwjvabJ9Pg), 2:45.

**Try it:** [corridor-production-c111f86c.up.railway.app](https://corridor-production-c111f86c.up.railway.app). Choose **Try it with a test
wallet**: there is nothing to install or fund. Or in Telegram:
[@CorridorStellarBot](https://t.me/CorridorStellarBot), and send `/start`.

<p align="center"><img src="docs/images/landing.png" alt="Corridor's landing page: Get paid from anywhere. Land the exact amount. Beside it, a real testnet payment of 8.57 USD, paid on Stellar and paid out by the anchor"></p>

<p align="center"><sub>The public app. Every image in this README is a screenshot of the live testnet app or the real output of a command, taken on 2026-12-25 by <code>npm run screens -w web</code>, which anyone can run again.</sub></p>

## Check it in 30 seconds

```bash
git clone https://github.com/LORDS-001/Corridor && cd Corridor
npm ci && npm run verify
```

This reads public ledgers only. It needs no keys and never asks a Corridor server. It checks that
every contract runs the recorded code, that every payment did what this page says, and that every
attack failed for the stated reason.

<p align="center"><img src="docs/images/verify.png" alt="npm run verify: every contract runs the recorded code, the Base and Ethereum payments arrived on Stellar, one payout landed and one was held. 107 passed, 0 failed"></p>

<p align="center"><sub>Part of one run. The full run passes 107 checks; the attack section is shown under Attack lab.</sub></p>

<!-- key: written by npm run readme -->
| What | Where |
| --- | --- |
| Router | [`CC3NUL…R2MO`](https://stellar.expert/explorer/testnet/contract/CC3NUL72EEUA7S7CMZTLQYPCXGMWVJJPGREY7HY3YDDWWRSTOTOQR2MO) |
| A payment from Arc, settled on Stellar | [`d17743df…`](https://stellar.expert/explorer/testnet/tx/d17743df1e59900a1fa1a1b63cb797f2955b9c70469b9763a09ebedfa04040ec) |
| An anchor payout under the on-chain policy | [`436e2d53…`](https://stellar.expert/explorer/testnet/tx/436e2d538236828b5ef2194fbb07f1adbec97e71e32ecaaa8bb2cdd67330077c) |
| A depegged coin, refused | [`0c55ba3e…`](https://stellar.expert/explorer/testnet/tx/0c55ba3ef0b7a6b35cb042a1dafd2e96df3c6d169b456c6429befa44a2eb12c5) |
<!-- /key -->

Every address and hash is in [deployments.json](deployments.json), which the scripts write.

## Who it is for

Freelancers and small exporters who invoice clients abroad. They do not know what will arrive
until it arrives: fees and rates come off along the way, and the client often holds dollars on a
different chain. Corridor turns this around. The payee says what must land, and the app works out
what the payer sends.

Often the cost is not a fee at all but the exchange rate, and on top of it the payee carries the
risk that the rate moves. Corridor lets the payee set a floor, and pays out only above it.

The first route we plan is the United States to Canada: Canadian freelancers paid by US clients.
In 2023, 2,652,600 people in Canada were self-employed
([Statistics Canada](https://www.statcan.gc.ca/o1/en/app/6375-study-experiences-self-employed-workers-canada-2023)).
Canada's Financial Consumer Agency found that banks' conversion markups typically run about 1% to
4% above the mid-market rate, built into the rate rather than shown as a fee
([FCAC](https://www.canada.ca/en/financial-consumer-agency/programs/research/banking-fees/currency-conversion-markup.html)).
Corridor shows the anchor's fee and rate in the quote, and lets the payee name the Canadian
dollars that must land. The plan, with its sources and what is still missing, is in
[docs/launch-us-canada.md](docs/launch-us-canada.md).

<p align="center"><img src="docs/images/new-request.png" alt="New payment request: land 5.00 USD, never less than 4.95. The payer sends 6.25 USDC. Two anchors compared: testanchor.stellar.org quoted, anchor-sep-server-dev.stellar.org not usable" width="640"></p>

<p align="center"><sub>The payee names what must land and a floor. Corridor quotes what the payer sends, and shows which anchors it compared.</sub></p>

## It works

A payer opens the link, picks a coin and a chain, and pays. This payment was made by the screenshot
script on 2026-12-25: [open its receipt](https://corridor-production-c111f86c.up.railway.app/r/6d39bf229daa4bb6f3eb8cd15697435751e96acaa846a03e40be0476ebed892f), or check it from the ledger with
`npm run verify -- --id 6d39bf22…` (the full ID is on the receipt).

<table>
<tr>
<td width="50%"><img src="docs/images/pay.png" alt="The payer's page: 5.00 USD to land. Pay with USDC on Stellar, tPYUSD, tUSDX, or USDC on Base, Ethereum or Arc, each with its cost"></td>
<td width="50%"><img src="docs/images/receipt.png" alt="The receipt: cashed out, 5.00 USD landed, 6.25 USDC sent and received, paid on Stellar and paid out by the anchor, each with a transaction hash"></td>
</tr>
<tr>
<td align="center"><sub>One link, six ways to pay. Each shows what it costs.</sub></td>
<td align="center"><sub>The receipt links each step to the ledger.</sub></td>
</tr>
</table>

Each row below is a real testnet transaction.

<!-- steps: written by npm run readme -->
| Step | Transaction |
| --- | --- |
| Request paid in USDC on Stellar | [`2a43dc01…`](https://stellar.expert/explorer/testnet/tx/2a43dc01db8a7ba718152973263097b57053fdec8e5fd7aa6dc2cb62cff78730) |
| Paid in another coin: price checked, swapped, change returned | [`971f00f3…`](https://stellar.expert/explorer/testnet/tx/971f00f3ca749b1bfceec53548158548327a806d7a509d5f6c82ae1cf45962a0) |
| USDC burned on Arc | [`0x3b9fc125…`](https://explorer.testnet.arc.io/tx/0x3b9fc12569ee96c89ffa8fe0e59c01e88c5630bd28247f6c8ad30f226f90691c) |
| The same payment settled on Stellar | [`d17743df…`](https://stellar.expert/explorer/testnet/tx/d17743df1e59900a1fa1a1b63cb797f2955b9c70469b9763a09ebedfa04040ec) |
| USDC burned on Base | [`0xe7c6f241…`](https://sepolia.basescan.org/tx/0xe7c6f241161fd8a8e701b638c05a5c2d184a5b0794374357a7008f332b2047ac) |
| The same payment settled on Stellar | [`d04ab810…`](https://stellar.expert/explorer/testnet/tx/d04ab810d771c74e63fed466a02bede85d40cab692c63a4550dd978d142c09da) |
| USDC burned on Ethereum | [`0x66bd5bf3…`](https://sepolia.etherscan.io/tx/0x66bd5bf314f377b6b6c406d2a6b772fa969f332a2e41af12505a47d47be52728) |
| The same payment settled on Stellar | [`77fda837…`](https://stellar.expert/explorer/testnet/tx/77fda837d475c1268c40c3d03df554814707ad9de04ac25e7ef348b0014a30e3) |
| Request closed while money was on its way: payer refunded | [`c3f35800…`](https://stellar.expert/explorer/testnet/tx/c3f358002cc25ddd04422d8ed3c1407c04c8619b2ab169a75d9f917182b8396b) |
| USDC sent to the anchor by the payee's smart account | [`436e2d53…`](https://stellar.expert/explorer/testnet/tx/436e2d538236828b5ef2194fbb07f1adbec97e71e32ecaaa8bb2cdd67330077c) |
| Payout recorded on the request | [`920cf82b…`](https://stellar.expert/explorer/testnet/tx/920cf82b2fd895ec262551e9bca32a6cc9994da2d664d9d6a15854e4170cca2c) |
| Rate fell below the floor: held, the payee keeps the USDC | [`727e5aff…`](https://stellar.expert/explorer/testnet/tx/727e5aff96981b485735bc1662f5576555934aa919ccfeb7dbe09c5dbfb044e2) |
| Request made with a passkey: no wallet, no XLM | [`487d1eec…`](https://stellar.expert/explorer/testnet/tx/487d1eec04be5ae6823013d7b6ee15ab71d81cf214979292d5bc844bbd907582) |
| Its payout to the anchor | [`e172fc1f…`](https://stellar.expert/explorer/testnet/tx/e172fc1fd63fc13521972d795229bbe2338b4dc04c1e3e03fe98ecfe6ed82ed5) |
| Payout through the anchor's own form, signed in with SEP-10 and a memo | [`ad82e44e…`](https://stellar.expert/explorer/testnet/tx/ad82e44ed932c8d58a1a1a96010c26db064e51c2f5dd88123a006a92025b699d) |
| An AI agent's USDC, sent with x402 | [`38d9e8e8…`](https://stellar.expert/explorer/testnet/tx/38d9e8e8b00dc4eb45348dc523674bb2131d5dcae3eacb98ee64d37a08c9418b) |
| The same payment settled through the router | [`47828fc9…`](https://stellar.expert/explorer/testnet/tx/47828fc9fe5cd50232cdd3951cdd42d19bfec85d32f78d9330afdafc3260912e) |
<!-- /steps -->

The payment from Base in the table, in the app and on [stellar.expert](https://stellar.expert),
an explorer that Corridor does not run:

<table>
<tr>
<td width="40%"><img src="docs/images/receipt-base.png" alt="Receipt steps: 1.000001 USDC sent from Base, burned for transfer, confirmed by Circle, paid on Stellar into the payee's account, 0.000001 USDC returned to the payer"></td>
<td width="60%"><img src="docs/images/explorer-settled.png" alt="stellar.expert: transaction 83d93f26, status Successful, ledger 6366110, invoked the router's settle_cctp"></td>
</tr>
<tr>
<td align="center"><sub>Burned on Base, confirmed by Circle, paid on Stellar.</sub></td>
<td align="center"><sub><a href="https://stellar.expert/explorer/testnet/tx/83d93f26505f1a853c70348420697dce561e91d4a6465480fac16328f1bb6721">83d93f26…</a>: Successful, the router's <code>settle_cctp</code>.</sub></td>
</tr>
</table>

## Attack lab

`npm run attack` tries each way to cheat below. A wallet would refuse to send these, because they
fail in simulation, so the lab signs and submits them anyway. Fifteen failed on the ledger. The
last one was held at the floor, so no payout went out.

<p align="center"><img src="docs/images/lab.png" alt="The attack lab page: 16 attempts, A1 to A15 blocked with their contract errors, A16 held at the floor, each with its transaction" width="800"></p>

<p align="center"><sub>The same record in the app, at <a href="https://corridor-production-c111f86c.up.railway.app/lab">/lab</a>.</sub></p>

<!-- attacks: written by npm run readme -->
| # | Attempt | Stopped by | Result | Transaction |
| --- | --- | --- | --- | --- |
| A1 | Pay with a coin trading at $0.95 | Price guard | PegBroken #101 | [`0c55ba3e…`](https://stellar.expert/explorer/testnet/tx/0c55ba3ef0b7a6b35cb042a1dafd2e96df3c6d169b456c6429befa44a2eb12c5) |
| A2 | Pay while an oracle price is stale | Price guard | StaleOracle #102 | [`1d8f1335…`](https://stellar.expert/explorer/testnet/tx/1d8f13355a1b5b9f27474743f7607f302e0dbd29a335afaf45fec5073ede354c) |
| A3 | Pay while the oracles disagree | Price guard | QuorumFailed #103 | [`d2484e20…`](https://stellar.expert/explorer/testnet/tx/d2484e20e6ea723debd8c209fe1dd0db47f56d1a80b4ed37a2df713f091964b2) |
| A4 | Pay through a manipulated pool | Price guard | RateDeviation #104 | [`aac93a16…`](https://stellar.expert/explorer/testnet/tx/aac93a160fd9218fc96197d04b36053003a264927d2e7bceefe5efc316d605f7) |
| A5 | Take a swap below the payer's minimum | Router | SlippageExceeded #10 | [`e9b9b26b…`](https://stellar.expert/explorer/testnet/tx/e9b9b26b7cbf143ee83843693c6eb7f5fdbe3a994cefbb16de7509e3feb61b08) |
| A6 | Pay after the deadline | Router | RequestExpired #5 | [`f1031219…`](https://stellar.expert/explorer/testnet/tx/f103121979bb4ce357bb303c1117ea8c83c36a13df4ff41c774ed031f8cc67bc) |
| A7 | Pay a request that is already paid | Router | NotOpen #7 | [`cce998c7…`](https://stellar.expert/explorer/testnet/tx/cce998c70963d4d818efd308dd382cb5b3582e994d3634e7def9127a45580c19) |
| A8 | Underpay by the smallest possible unit | Router | InsufficientPayment #9 | [`0fc0db1d…`](https://stellar.expert/explorer/testnet/tx/0fc0db1d4a26b4ce6fb5a8f669e101dd385294b335d2b690215c0afc1400362e) |
| A9 | Pay with a coin that is not allowed | Router | AssetNotAllowed #8 | [`120d1f9d…`](https://stellar.expert/explorer/testnet/tx/120d1f9d2105d57560952fa8f5230b0afd0a2820d3b5a8ff8ab3bae3da3fbde5) |
| A10 | Replay a CCTP payment | Router | MessageUsed #11 | [`c2bc8f02…`](https://stellar.expert/explorer/testnet/tx/c2bc8f0240316d7684195905354d6fa5f88f7245c8900869dcbca1f80e6bcf56) |
| A11 | Settle with CCTP money sent elsewhere | Router | WrongRecipient #12 | [`489f88a8…`](https://stellar.expert/explorer/testnet/tx/489f88a83cc005a3e9d94396576e4842d4821e38916c771ece8d01171578b88b) |
| A12 | Expire an open request early | Router | NotExpired #6 | [`7070f2b6…`](https://stellar.expert/explorer/testnet/tx/7070f2b6b3031befd735cc146186af1e05f81bd882eeb6e2d9be2d1d184f43cc) |
| A13 | Pay while the router is paused | Router | Paused #1 | [`5fafcc4b…`](https://stellar.expert/explorer/testnet/tx/5fafcc4b8fae01e8ef49fb31275d8f69f0772f8466867fdb1326789d93574368) |
| A14 | Cash out to an anchor the payee did not choose | Cash-out policy | AnchorNotAllowed #201 | [`62462113…`](https://stellar.expert/explorer/testnet/tx/62462113a386b2815a13455ac58f1e1be2863a7c2f77c0bb7235d1e83cb55a76) |
| A15 | Cash out more than the request paid | Cash-out policy | OverLimit #202 | [`d9737af8…`](https://stellar.expert/explorer/testnet/tx/d9737af8d485422bb9ce1c9dd5374ac8584a7b1c1405c7b3e1d0ffa89e2e7bc7) |
| A16 | Cash out after the rate fell below the floor | Rate floor | Held, no payout | [`baf88ce2…`](https://stellar.expert/explorer/testnet/tx/baf88ce2ce72dfb4a6442f0c8dd850e65c7cb97d0e4dedfe77ea5a85dbe8a1f2) |
<!-- /attacks -->

<table>
<tr>
<td width="50%"><img src="docs/images/explorer-refused.png" alt="stellar.expert: transaction b6cd77ce, status Failed, a call to the router's pay with tPYUSD"></td>
<td width="50%"><img src="docs/images/verify-attacks.png" alt="npm run verify, attack section: A1 to A15 refused with the stated error, A16 held, no payout"></td>
</tr>
<tr>
<td align="center"><sub>A1 on stellar.expert: the payment with a depegged coin, Failed.</sub></td>
<td align="center"><sub><code>npm run verify</code> checks each attack failed for its stated reason.</sub></td>
</tr>
</table>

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
- **A payee needs no wallet.** A passkey can own the account: a fingerprint, face or PIN approves,
  the contract checks it, and Corridor pays the network fees.
- **The payout key is on a leash.** The payee owns the account. Corridor's key can send
  one paid request's USDC to the anchor that request names, once, before the deadline.
- **Anchors are compared.** The service reads what each anchor publishes (its `stellar.toml` and
  SEP-38 info), ranks the quotes it can use by what lands per USDC, and says why it cannot use the
  rest. The app shows the comparison under the quote.

<table>
<tr>
<td width="55%"><img src="docs/images/request.png" alt="A request: 5.00 USD, open, guaranteed at least 4.95 USD, with its payment link and QR code"></td>
<td width="45%"><img src="docs/images/anchors.png" alt="Compared 2 anchors: testanchor.stellar.org quoted; anchor-sep-server-dev.stellar.org not usable because it takes another USDC, not Circle's"></td>
</tr>
<tr>
<td align="center"><sub>A request on the ledger, with its link. Amount, floor and anchor are fixed there.</sub></td>
<td align="center"><sub>The anchor comparison, with the reason one is not usable.</sub></td>
</tr>
</table>

[ARCHITECTURE.md](ARCHITECTURE.md) has the details and the trust assumptions.

## For AI agents

An agent can ask to be paid, and pay, without a browser or a wallet app.

- **x402.** `GET /v1/requests/<id>/x402` answers `402 Payment Required` with what to pay. Any
  x402 client for Stellar signs a USDC transfer and calls again. The service settles it and pays the
  request through the router, which checks it like any other payment. If someone paid first, the
  USDC goes back. `npm run agent` does this live and records it above.
- **An MCP server.** [mcp/](mcp) gives an agent five tools: `get_quote`, `create_request`,
  `get_status`, `get_receipt` and `pay_request`, which pays through x402 and refuses anything
  above the agent's cap.

<p align="center"><img src="docs/images/x402.png" alt="curl to the x402 endpoint: HTTP 402 Payment Required, with x402Version 2, scheme exact, network stellar:testnet, the USDC asset, amount 62500000 and payTo" width="760"></p>

<p align="center"><sub>What an agent gets from the public service for an open request: what to pay, in x402 v2.</sub></p>

```bash
claude mcp add corridor -- node /path/to/Corridor/mcp/src/main.ts
```

It uses the public service and a throwaway testnet key that it keeps in `.corridor/`, and buys
the test USDC it needs with test XLM. Set `CORRIDOR_SECRET_KEY` to use your own testnet key.

## In Telegram

[@CorridorStellarBot](https://t.me/CorridorStellarBot) does in a chat what the app does on Stellar. Each chat gets its own testnet wallet.

- **Get paid.** `/request 5` makes a request on the ledger and sends its link with a QR code.
  `/quote` compares the anchors first. `/requests`, `/wallet` and `/withdraw` follow the money.
- **Pay.** Paste a link, or `/pay <link>`, and choose USDC, tPYUSD or tUSDX. If the wallet is
  short, the bot adds test money first. Base, Ethereum and Arc open in the browser.
- **Hear what happens.** The payee is told when a request is paid, when the money lands, when a
  payout is held at the floor (with a button to try again) and when a link closes unpaid.
- **Prices every day.** `/prices` shows what the price guard accepts now, read from its two
  oracles, the anchor's quote, and reference rates for Canadian dollars, shillings, cedis, rand
  and more.
  `/daily 8` sends them at 08:00 UTC.
- **Check it.** `/verify <link>` runs the same checks as `npm run verify -- --id`, from the
  public ledger. `/lab` lists the attack lab.

`npm run try -w telegram` runs a payee and a payer through it in the terminal, with real testnet
payments and no bot token. A run on 2026-12-26:

```text
>> payee: /request 5
Request 1661eb…db97: 🟣 Open
5.00 USD to land, never less than 4.95 USD.
The payer sends 6.25 USDC, from Stellar, Base, Ethereum or Arc.

>> payer presses [Pay 6.25 USDC]
✅ Paid: request 1661eb…db97.

── to payee
Request 1661eb…db97: ✅ Cashed out
5.00 USD landed.
🏦 Landed. The test anchor reports paying 5.63 USD.

>> payee: /verify 1661eb…db97
Request 1661eb…db97: 4 passed, 0 failed
```

To run your own copy, make a bot with [@BotFather](https://t.me/BotFather) and start it with its
token: `TELEGRAM_BOT_TOKEN=... npm run telegram`. The container runs it beside the service when
that variable is set. The bot keeps each chat's testnet key in `.corridor/telegram.json`, so it
holds the test money it moves: fine on testnet, and not how a mainnet version would work.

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
- **On testnet, one anchor can quote.** The comparison also asks the Stellar Development
  Foundation's development anchor, which takes its own USDC rather than Circle's, so the app lists
  it with that reason.
- **Real anchors are supported, and proven on the test anchor only.** An anchor without SEP-45
  is signed in to with SEP-10, as one shared account with a memo for each payee, and the payout
  then waits for the payee to fill in the anchor's own form (identity and bank details). The form
  link goes only to the payee, who signs for it: in the app with the wallet or the passkey, or
  through the Telegram bot. `npm run payee-form -w cli` runs this path live, and so does a
  browser test for a wallet and for a passkey (`web/e2e/payee-form.spec.ts`, which says how to
  run it). There the test plays the payee and fills in the test anchor's form. The anchor is set
  with `CASHOUT_ANCHOR`.
- **No mainnet anchor is chosen yet.** `npm run mainnet-anchors -w cli -- <domain>` reads what
  an anchor publishes and says what Corridor still needs from it. On 2026-12-27, stablecorp.ca,
  which issues QCAD, a Canadian-dollar coin, published no stellar.toml, and the three others we
  could reach (mykobo.co, clpx.finance, api.anclap.com) do not take Circle's USDC. With
  `--testnet` it checks testnet anchors. The first route will be the United States to Canada;
  [docs/launch-us-canada.md](docs/launch-us-canada.md) says why, which Canadian anchors we checked,
  and what is missing.

<p align="center"><img src="docs/images/mainnet-anchors.png" alt="npm run mainnet-anchors for stablecorp.ca, mykobo.co, clpx.finance and api.anclap.com: stablecorp.ca's stellar.toml did not load; the other three do not list Circle USDC, do not withdraw USDC over SEP-24 and give no SEP-38 quotes" width="760"></p>

<p align="center"><sub>What those four anchors publish.</sub></p>
- **x402 payments pass through Corridor.** The agent's USDC lands in the service's intake
  account, which pays the request a few seconds later. The receipt names that account as the
  payer. The router needs the payer's signature on its own call, and x402 signs a plain transfer.
- **No audit, no mainnet deployment, no users yet.**

## How to run

You need Node 22.18 or later. For the contracts, also [rustup](https://rustup.rs) and
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. `make` is optional: each
target is one of these commands.

```bash
npm ci
npm start               # the quote service and the app, at http://localhost:5173
npm run verify          # check the record above, no keys needed
npm test                # JavaScript tests
npm run e2e -w web      # a real payment in a browser, and accessibility checks
npm run agent           # an agent pays a request with x402, through `npm start`'s service
bash scripts/check.sh   # contract format, tests, lints and build
```

<p align="center"><img src="docs/images/tests.png" alt="npm test: sdk 9 of 9, cli 26 of 26, service 28 of 28, mcp 6 of 6, web 9 of 9 passed" width="560"></p>

<p align="center"><sub>78 JavaScript tests across five packages. The contract tests run in <code>scripts/check.sh</code> and in CI.</sub></p>

The contracts on testnet are CI's own Linux build of this source. After every build, CI runs
`node scripts/reproducible.mjs` to check that the two still match, byte for byte. A build on
Windows gives different bytes for two of the contracts.

In the app, choose **Try it with a test wallet**, or **Create an account with a passkey** to get
paid. There is nothing to install or fund.

The demo and the attack lab act as the contracts' admin: they set test prices and pause the
router. So they run against your own copy, which takes about three minutes to deploy:

```bash
bash scripts/check.sh   # builds the contracts
npm run deploy          # deploys them and rewrites deployments.json
npm run demo            # one payment of each kind, live. Add "-- base" to pay from Base
npm run attack          # the attack lab, live
npm run verify          # check your own record
```

The [From scratch](https://github.com/LORDS-001/Corridor/actions/workflows/from-scratch.yml) workflow
does all of this on a clean machine with new keys, then pays through a browser and cashes out.

### Host it

The [Dockerfile](Dockerfile) runs the app and the service at one address. On first start it makes
its own testnet keys and keeps them, with its records, in `/app/.corridor`: mount a volume there.

```bash
docker build --build-arg SITE_URL=https://your.domain -t corridor .
docker run -p 8787:8787 -v corridor:/app/.corridor corridor
```

Behind a proxy, set `CLIENT_IP_HEADER` to the header that carries the visitor's address
(`x-real-ip` on Railway), so each visitor gets their own rate limit. The
[Container](https://github.com/LORDS-001/Corridor/actions/workflows/container.yml) workflow builds
the image on every push, checks that no key is in it, and pays through it in a browser. Choose the
domain before anyone signs up: passkeys only work on the domain where they were made.

<p align="center"><img src="docs/images/health.png" alt="curl of the public service's health: stellar ok, anchor ok, oracles ok, and the router's address" width="760"></p>

<p align="center"><sub>The public copy runs this image on Railway.</sub></p>

Every key these create is a throwaway testnet key, kept in `.corridor/`. The demo pays from Arc,
where USDC is also the gas, and sends itself what it needs. Paying from Base or Ethereum needs
a little testnet ETH in the demo wallet.

## Layout

| Folder | What is in it |
| --- | --- |
| [contracts/](contracts) | Router, price guard, exchange adapter, cash-out policy, smart account, signature verifiers |
| [sdk/](sdk) | TypeScript client for browsers and Node |
| [service/](service) | Quotes, payouts, the cross-chain relayer and the x402 endpoint |
| [mcp/](mcp) | MCP server for AI agents |
| [telegram/](telegram) | Telegram bot |
| [web/](web) | The app |
| [cli/](cli) | Deploy, demo, attack lab and verify |
| [fuzz/](fuzz) | Fuzz target for cross-chain messages |
