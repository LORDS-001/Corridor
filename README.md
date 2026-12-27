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
| A payment from Base, settled on Stellar | [`83d93f26…`](https://stellar.expert/explorer/testnet/tx/83d93f26505f1a853c70348420697dce561e91d4a6465480fac16328f1bb6721) |
| An anchor payout under the on-chain policy | [`7ffa6316…`](https://stellar.expert/explorer/testnet/tx/7ffa6316268f3783df81cc98a3454a5e4f66b7d25114416c2f988bc21ced8feb) |
| A depegged coin, refused | [`b6cd77ce…`](https://stellar.expert/explorer/testnet/tx/b6cd77cea60864b21260aa53474973e67b8ec11712771f9855873e1829a776fe) |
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
| Request paid in USDC on Stellar | [`322b00ae…`](https://stellar.expert/explorer/testnet/tx/322b00ae1846a06cf60653af077ec6151955f04ef0eeb5b1413a2430253ab2c0) |
| Paid in another coin: price checked, swapped, change returned | [`73ef6e1e…`](https://stellar.expert/explorer/testnet/tx/73ef6e1ea15b0503b0dd0adb6c932761baa077d7cab70cfa2773e815048855a9) |
| USDC burned on Base | [`0x45071227…`](https://sepolia.basescan.org/tx/0x45071227a4dbedcc91006f93a254fdcc63dfae447d97897a718c6eede6ec8712) |
| The same payment settled on Stellar | [`83d93f26…`](https://stellar.expert/explorer/testnet/tx/83d93f26505f1a853c70348420697dce561e91d4a6465480fac16328f1bb6721) |
| USDC burned on Arc | [`0x593d9cde…`](https://explorer.testnet.arc.io/tx/0x593d9cdede8b4ced65252bed2ebbd8154e1eada1b81986633c1c455901ed5fc2) |
| The same payment settled on Stellar | [`888f028e…`](https://stellar.expert/explorer/testnet/tx/888f028e5654199f5802bf034d81ec0279e1834961609ed93f72f0d979a6b6e2) |
| USDC burned on Ethereum | [`0xb5edd588…`](https://sepolia.etherscan.io/tx/0xb5edd58847deeab4c8d3c626fb23a984566003eb073eedad0285d57cb5232724) |
| The same payment settled on Stellar | [`e27cd4c2…`](https://stellar.expert/explorer/testnet/tx/e27cd4c2824e0301149fb46c301b6b7c68ac0016cf839a4a92644c256b32e4a1) |
| Request closed while money was on its way: payer refunded | [`08e5df75…`](https://stellar.expert/explorer/testnet/tx/08e5df75ebb2050e8df5da68d99741ea3101851c736f8562c9be6320dee4ffdc) |
| USDC sent to the anchor by the payee's smart account | [`7ffa6316…`](https://stellar.expert/explorer/testnet/tx/7ffa6316268f3783df81cc98a3454a5e4f66b7d25114416c2f988bc21ced8feb) |
| Payout recorded on the request | [`593c3621…`](https://stellar.expert/explorer/testnet/tx/593c362109cafbaa752137ccebce2607a5e0ee2a1c0149b89a0a06602b50e326) |
| Rate fell below the floor: held, the payee keeps the USDC | [`d481b03e…`](https://stellar.expert/explorer/testnet/tx/d481b03e89c4b97233b6d84457b8c742554da0729462dca2d05b7f2fd4302bf9) |
| Request made with a passkey: no wallet, no XLM | [`247e8783…`](https://stellar.expert/explorer/testnet/tx/247e8783a5d5f7f679e3f402de20628249eba3751404ad46e1e5cfd2fcd875bb) |
| Its payout to the anchor | [`7904cf9a…`](https://stellar.expert/explorer/testnet/tx/7904cf9a73a00729a939eaac37d8531ea1a621318e5c49192761b9d6ae33d586) |
| Payout through the anchor's own form, signed in with SEP-10 and a memo | [`5d672404…`](https://stellar.expert/explorer/testnet/tx/5d672404a26b87e61772d1ecd0c71d573ca14bd5d04c37dbe9dfb2fd359db6f0) |
| An AI agent's USDC, sent with x402 | [`726028f4…`](https://stellar.expert/explorer/testnet/tx/726028f401f496beb77e3238303ed67161ae5e362f6140d41cf0943a434f9c65) |
| The same payment settled through the router | [`13a4e9e9…`](https://stellar.expert/explorer/testnet/tx/13a4e9e9826e8413f20c4949c99583cc6a596e67373c70d8c0b928f2184fa555) |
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
| A1 | Pay with a coin trading at $0.95 | Price guard | PegBroken #101 | [`b6cd77ce…`](https://stellar.expert/explorer/testnet/tx/b6cd77cea60864b21260aa53474973e67b8ec11712771f9855873e1829a776fe) |
| A2 | Pay while an oracle price is stale | Price guard | StaleOracle #102 | [`b0266dba…`](https://stellar.expert/explorer/testnet/tx/b0266dba0292518d994f90acbe17c58d268082ea40e098f8f095037d0748518d) |
| A3 | Pay while the oracles disagree | Price guard | QuorumFailed #103 | [`d2a5d564…`](https://stellar.expert/explorer/testnet/tx/d2a5d56417dfb6bf1ff06b3ba21545073020d5e7528d659df5a7e1744b387500) |
| A4 | Pay through a manipulated pool | Price guard | RateDeviation #104 | [`26d34074…`](https://stellar.expert/explorer/testnet/tx/26d3407482048d1407c27848c55c11b654eaa25e7d5e5adc56331cb2c9bed1df) |
| A5 | Take a swap below the payer's minimum | Router | SlippageExceeded #10 | [`ad9be54f…`](https://stellar.expert/explorer/testnet/tx/ad9be54f77c860171571c06c208e83f8a8473429167d53fa01b8c1711c21c19f) |
| A6 | Pay after the deadline | Router | RequestExpired #5 | [`2e226d8e…`](https://stellar.expert/explorer/testnet/tx/2e226d8e3349f11dc5d5a5b590535d380133524685dd615ede351c990a4c1e42) |
| A7 | Pay a request that is already paid | Router | NotOpen #7 | [`0c46baf0…`](https://stellar.expert/explorer/testnet/tx/0c46baf0dfb1548d623d997d7d09b0f98ff9371d0080013ea53b063b108b768d) |
| A8 | Underpay by the smallest possible unit | Router | InsufficientPayment #9 | [`27541c3f…`](https://stellar.expert/explorer/testnet/tx/27541c3f6fdceff10332ff54a67f5d9b443e35671782daa555d27599f7f6a803) |
| A9 | Pay with a coin that is not allowed | Router | AssetNotAllowed #8 | [`93c068c0…`](https://stellar.expert/explorer/testnet/tx/93c068c0987e8b2f78937224008122a0b7b086a4d44ba4ea14eab8c4a188cbb2) |
| A10 | Replay a CCTP payment | Router | MessageUsed #11 | [`9493613d…`](https://stellar.expert/explorer/testnet/tx/9493613d676aff30eecac58816ab215d5bc0992611b5ce22774f83d7783ad5fa) |
| A11 | Settle with CCTP money sent elsewhere | Router | WrongRecipient #12 | [`7be41f0b…`](https://stellar.expert/explorer/testnet/tx/7be41f0b25defc0431d6c0082c9e2199b6430902d50dc7d2f714c6c6206d5914) |
| A12 | Expire an open request early | Router | NotExpired #6 | [`7cb0b29b…`](https://stellar.expert/explorer/testnet/tx/7cb0b29bafcaa07dff0803bfd5ee30e30123b0782871eb0c399c11a35a188c35) |
| A13 | Pay while the router is paused | Router | Paused #1 | [`7c78d854…`](https://stellar.expert/explorer/testnet/tx/7c78d854f141f8ce83346d1363308c551e5a81f16c79f31f64ffb0c2757a4ff8) |
| A14 | Cash out to an anchor the payee did not choose | Cash-out policy | AnchorNotAllowed #201 | [`402b2fb2…`](https://stellar.expert/explorer/testnet/tx/402b2fb2ff075e38e4c40fa7fa26d5f61b43ffa27eb0c0f129deff3b5838706a) |
| A15 | Cash out more than the request paid | Cash-out policy | OverLimit #202 | [`7e24c155…`](https://stellar.expert/explorer/testnet/tx/7e24c155ad1ff89338f1a38f03f220a1003a119be8c051c7d09c880d64770842) |
| A16 | Cash out after the rate fell below the floor | Rate floor | Held, no payout | [`7679a7fe…`](https://stellar.expert/explorer/testnet/tx/7679a7febfad2f8e5c54ac5a1464dc6a3c51feaf2b5b3abd56238f747bc91c02) |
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
